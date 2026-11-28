// Modo simulación: ejecuta en el navegador la MISMA lógica que program/src/lib.rs, sobre cuentas
// guardadas en localStorage con el mismo formato de bytes que usa Anchor. Sirve para probar y grabar
// la demo sin SOL de devnet. Expone la misma interfaz que Connection para lo que usa la app.

import { PublicKey, SystemProgram } from '@solana/web3.js';
import {
  STATUS, SILO_SPACE, RECEIPT_SPACE, siloPda, receiptPda, discountsPpm, netWeight,
  decodeSilo, decodeReceipt, loadDiscriminators, _internals,
} from './codec.js';

const { Writer, Reader } = _internals;
const KEY = 'boleta.sim.v1';
const MAX_NAME = 32, MAX_PLATE = 12, MAX_HUMIDITY_BP = 4000, MAX_IMPURITY_BP = 5000, MAX_GROSS_KG = 100000n;
const FEE = 5000;

const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { accounts: {}, balances: {}, n: 0 }; } catch { return { accounts: {}, balances: {}, n: 0 }; } };
let state = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(state));
const toB64 = (u8) => btoa(String.fromCharCode(...u8));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const now = () => BigInt(Math.floor(Date.now() / 1000));

function fail(msg) {
  const e = new Error(msg);
  e.logs = [`Program log: AnchorError occurred. Error Message: ${msg}.`];
  throw e;
}

function encodeSilo(d, s) {
  return new Writer().bytes(d.Silo).pubkey(s.authority).string(s.name).u8(s.crop).u64(s.capacityKg)
    .u16(s.humidityBaseBp).u16(s.humidityToleranceBp).u16(s.impurityToleranceBp)
    .u64(s.receiptCount).u64(s.outstandingKg).u64(s.totalReceivedKg).u64(s.totalSettledKg).u64(s.createdAt).build();
}

function encodeReceipt(d, r) {
  return new Writer().bytes(d.Receipt).pubkey(r.silo).u64(r.number).pubkey(r.producer).pubkey(r.holder)
    .u8(r.crop).u8(r.status).u64(r.grossKg).u16(r.humidityBp).u16(r.impurityBp)
    .u32(Number(r.humidityDiscountPpm)).u32(Number(r.impurityDiscountPpm)).u64(r.netKg).string(r.plate)
    .u64(r.issuedAt).u64(r.paidBsCents).u64(r.paidAt).u64(r.settledAt).u16(r.transfers).build();
}

function pad(bytes, size) { const out = new Uint8Array(size); out.set(bytes); return out; }

export function createSim(programId) {
  const get = (pk) => state.accounts[new PublicKey(pk).toBase58()];
  const put = (pk, data, size) => { state.accounts[new PublicKey(pk).toBase58()] = { owner: programId.toBase58(), data: toB64(pad(data, size)) }; };
  const readSilo = async (pk) => { const a = get(pk); return a ? decodeSilo(pk, fromB64(a.data)) : null; };
  const readReceipt = async (pk) => { const a = get(pk); return a ? decodeReceipt(pk, fromB64(a.data)) : null; };
  const balance = (pk) => state.balances[new PublicKey(pk).toBase58()] || 0;
  const credit = (pk, lamports) => { const k = new PublicKey(pk).toBase58(); state.balances[k] = (state.balances[k] || 0) + lamports; };

  async function execute(ix, signers) {
    const d = await loadDiscriminators();
    const keys = ix.keys.map((k) => k.pubkey);
    const isSigner = (pk) => signers.some((s) => s.equals(pk));

    if (ix.programId.equals(SystemProgram.programId)) {
      const lamports = Number(new DataView(ix.data.buffer, ix.data.byteOffset).getBigUint64(4, true));
      credit(keys[1], lamports); // la billetera de demo de la simulación no se agota
      return;
    }

    const disc = ix.data.slice(0, 8);
    const is = (name) => d[name].every((b, i) => b === disc[i]);
    const r = new Reader(ix.data).skip(8);

    if (is('init_silo')) {
      const [silo, authority] = keys;
      if (!isSigner(authority)) fail('Falta la firma del acopio');
      if (!silo.equals(siloPda(programId, authority))) fail('Cuenta del acopio inválida');
      if (get(silo)) fail('Este acopio ya está registrado');
      const name = r.string(), crop = r.u8(), capacityKg = r.u64();
      const humidityBaseBp = r.u16(), humidityToleranceBp = r.u16(), impurityToleranceBp = r.u16();
      if (!name || new TextEncoder().encode(name).length > MAX_NAME) fail('El nombre del acopio tiene entre 1 y 32 caracteres');
      if (capacityKg <= 0n) fail('Cantidad inválida');
      if (!(humidityBaseBp < humidityToleranceBp && humidityToleranceBp <= MAX_HUMIDITY_BP)) fail('Términos del acopio inválidos');
      if (impurityToleranceBp > MAX_IMPURITY_BP) fail('Términos del acopio inválidos');
      put(silo, encodeSilo(d, {
        authority, name, crop, capacityKg, humidityBaseBp, humidityToleranceBp, impurityToleranceBp,
        receiptCount: 0n, outstandingKg: 0n, totalReceivedKg: 0n, totalSettledKg: 0n, createdAt: now(),
      }), SILO_SPACE);
      return;
    }

    if (is('issue_receipt')) {
      const [siloPk, receiptPk, authority] = keys;
      const silo = await readSilo(siloPk);
      if (!silo) fail('El acopio no existe');
      if (!isSigner(authority) || !silo.authority.equals(authority)) fail('Solo el acopio puede emitir boletas');
      if (!receiptPk.equals(receiptPda(programId, siloPk, silo.receiptCount))) fail('Número de boleta inválido');
      const producer = r.pubkey(), grossKg = r.u64(), humidityBp = r.u16(), impurityBp = r.u16(), plate = r.string();
      if (new TextEncoder().encode(plate).length > MAX_PLATE) fail('La placa tiene como máximo 12 caracteres');
      if (grossKg <= 0n || grossKg > MAX_GROSS_KG) fail('Cantidad inválida');
      if (humidityBp > MAX_HUMIDITY_BP || impurityBp > MAX_IMPURITY_BP) fail('Lectura de laboratorio fuera de rango');
      const dsc = discountsPpm(humidityBp, impurityBp, silo.humidityBaseBp, silo.humidityToleranceBp, silo.impurityToleranceBp);
      const net = netWeight(grossKg, dsc.humidity, dsc.impurity);
      if (silo.outstandingKg + net > silo.capacityKg) fail('El acopio no puede deber más grano del que le cabe');
      put(receiptPk, encodeReceipt(d, {
        silo: siloPk, number: silo.receiptCount, producer, holder: producer, crop: silo.crop, status: STATUS.ACTIVE,
        grossKg, humidityBp, impurityBp, humidityDiscountPpm: dsc.humidity, impurityDiscountPpm: dsc.impurity,
        netKg: net, plate, issuedAt: now(), paidBsCents: 0n, paidAt: 0n, settledAt: 0n, transfers: 0,
      }), RECEIPT_SPACE);
      silo.receiptCount += 1n;
      silo.outstandingKg += net;
      silo.totalReceivedKg += net;
      put(siloPk, encodeSilo(d, silo), SILO_SPACE);
      return;
    }

    if (is('transfer_receipt')) {
      const [receiptPk, holder] = keys;
      const rc = await readReceipt(receiptPk);
      if (!rc) fail('La boleta no existe');
      if (!isSigner(holder) || !rc.holder.equals(holder)) fail('Solo el tenedor puede endosar la boleta');
      if (rc.status !== STATUS.ACTIVE) fail('La boleta no está activa');
      const newHolder = r.pubkey();
      if (newHolder.equals(rc.holder)) fail('La boleta ya es de esa cuenta');
      rc.holder = newHolder;
      rc.transfers += 1;
      put(receiptPk, encodeReceipt(d, rc), RECEIPT_SPACE);
      return;
    }

    if (is('mark_paid')) {
      const [siloPk, receiptPk, authority] = keys;
      const silo = await readSilo(siloPk), rc = await readReceipt(receiptPk);
      if (!silo || !rc) fail('Cuenta inexistente');
      if (!isSigner(authority) || !silo.authority.equals(authority)) fail('Solo el acopio puede declarar un pago');
      if (!rc.silo.equals(siloPk)) fail('La boleta es de otro acopio');
      const paid = r.u64();
      if (paid <= 0n) fail('Cantidad inválida');
      if (rc.status !== STATUS.ACTIVE) fail('La boleta no está activa');
      rc.status = STATUS.PAYMENT_PENDING;
      rc.paidBsCents = paid;
      rc.paidAt = now();
      put(receiptPk, encodeReceipt(d, rc), RECEIPT_SPACE);
      return;
    }

    if (is('confirm_payment')) {
      const [siloPk, receiptPk, holder] = keys;
      const silo = await readSilo(siloPk), rc = await readReceipt(receiptPk);
      if (!silo || !rc) fail('Cuenta inexistente');
      if (!rc.silo.equals(siloPk)) fail('La boleta es de otro acopio');
      if (!isSigner(holder) || !rc.holder.equals(holder)) fail('Solo el tenedor puede confirmar el pago');
      if (rc.status !== STATUS.PAYMENT_PENDING) fail('La boleta no tiene un pago pendiente de confirmar');
      silo.outstandingKg -= rc.netKg;
      silo.totalSettledKg += rc.netKg;
      rc.status = STATUS.SETTLED;
      rc.settledAt = now();
      put(siloPk, encodeSilo(d, silo), SILO_SPACE);
      put(receiptPk, encodeReceipt(d, rc), RECEIPT_SPACE);
      return;
    }

    if (is('reject_payment')) {
      const [receiptPk, holder] = keys;
      const rc = await readReceipt(receiptPk);
      if (!rc) fail('La boleta no existe');
      if (!isSigner(holder) || !rc.holder.equals(holder)) fail('Solo el tenedor puede rechazar el pago');
      if (rc.status !== STATUS.PAYMENT_PENDING) fail('La boleta no tiene un pago pendiente de confirmar');
      rc.status = STATUS.ACTIVE;
      rc.paidBsCents = 0n;
      rc.paidAt = 0n;
      put(receiptPk, encodeReceipt(d, rc), RECEIPT_SPACE);
      return;
    }

    fail('Instrucción desconocida');
  }

  return {
    // Lo que la app usa de Connection.
    async getAccountInfo(pk) {
      const a = get(pk);
      return a ? { owner: new PublicKey(a.owner), data: fromB64(a.data) } : null;
    },
    async getProgramAccounts(_pid, { filters = [] } = {}) {
      const out = [];
      for (const [k, a] of Object.entries(state.accounts)) {
        const data = fromB64(a.data);
        const ok = filters.every((f) => {
          if (f.dataSize !== undefined) return data.length === f.dataSize;
          const want = new PublicKey(f.memcmp.bytes).toBytes();
          return want.every((b, i) => data[f.memcmp.offset + i] === b);
        });
        if (ok) out.push({ pubkey: new PublicKey(k), account: { data, owner: new PublicKey(a.owner) } });
      }
      return out;
    },
    async getBalance(pk) { return balance(pk); },
    // Firma y "envía": aplica todas las instrucciones o ninguna.
    async send(signer, ...ixs) {
      if (balance(signer.publicKey) < FEE) fail('La cuenta no tiene SOL de prueba para pagar la comisión. Usá «Recibir 0,05 SOL de prueba»');
      const snapshot = JSON.stringify(state);
      try {
        for (const ix of ixs) await execute(ix, [signer.publicKey]);
        state.balances[signer.publicKey.toBase58()] -= FEE;
        state.n += 1;
        save();
        return `sim-${state.n}`;
      } catch (e) {
        state = JSON.parse(snapshot);
        throw e;
      }
    },
    airdrop(pk, lamports) { credit(pk, lamports); save(); },
    reset() { state = { accounts: {}, balances: {}, n: 0 }; save(); },
  };
}

// Codificación a mano de las instrucciones y cuentas del programa Anchor "boleta".
// No depende del IDL: el discriminador de Anchor es sha256("global:<instrucción>")[0..8]
// para instrucciones y sha256("account:<Cuenta>")[0..8] para cuentas.

import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

export const PPM = 1_000_000n;
export const STATUS = { ACTIVE: 0, PAYMENT_PENDING: 1, SETTLED: 2 };
export const SILO_SPACE = 131;
export const RECEIPT_SPACE = 192;

const enc = new TextEncoder();
const dec = new TextDecoder();

async function sha256(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', enc.encode(text));
  return new Uint8Array(buf);
}

export async function discriminator(namespace, name) {
  return (await sha256(`${namespace}:${name}`)).slice(0, 8);
}

// ───────────── escritura borsh ─────────────
class Writer {
  constructor() { this.parts = []; }
  bytes(b) { this.parts.push(Uint8Array.from(b)); return this; }
  u8(v) { return this.bytes([v & 0xff]); }
  u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return this.bytes(b); }
  u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return this.bytes(b); }
  u64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return this.bytes(b); }
  pubkey(pk) { return this.bytes(new PublicKey(pk).toBytes()); }
  string(s) { const b = enc.encode(s); this.u32(b.length); return this.bytes(b); }
  build() {
    const len = this.parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

// ───────────── lectura borsh ─────────────
class Reader {
  constructor(data) { this.d = data; this.v = new DataView(data.buffer, data.byteOffset, data.byteLength); this.o = 0; }
  skip(n) { this.o += n; return this; }
  u8() { return this.d[this.o++]; }
  u16() { const x = this.v.getUint16(this.o, true); this.o += 2; return x; }
  u32() { const x = this.v.getUint32(this.o, true); this.o += 4; return x; }
  u64() { const x = this.v.getBigUint64(this.o, true); this.o += 8; return x; }
  i64() { const x = this.v.getBigInt64(this.o, true); this.o += 8; return x; }
  pubkey() { const pk = new PublicKey(this.d.slice(this.o, this.o + 32)); this.o += 32; return pk; }
  string() { const n = this.u32(); const s = dec.decode(this.d.slice(this.o, this.o + n)); this.o += n; return s; }
}

// ───────────── PDAs ─────────────
export function siloPda(programId, authority) {
  return PublicKey.findProgramAddressSync(
    [enc.encode('silo'), new PublicKey(authority).toBytes()],
    programId,
  )[0];
}

export function receiptPda(programId, silo, number) {
  const n = new Uint8Array(8);
  new DataView(n.buffer).setBigUint64(0, BigInt(number), true);
  return PublicKey.findProgramAddressSync(
    [enc.encode('receipt'), new PublicKey(silo).toBytes(), n],
    programId,
  )[0];
}

// ───────────── matemática (espejo exacto del programa en Rust) ─────────────
export function discountsPpm(humidityBp, impurityBp, baseBp, toleranceBp, impurityTolBp) {
  const h = BigInt(humidityBp), base = BigInt(baseBp);
  const humidity = h <= BigInt(toleranceBp) ? 0n : ((h - base) * PPM) / (10_000n - base);
  const i = BigInt(impurityBp), tol = BigInt(impurityTolBp);
  const impurity = i <= tol ? 0n : (i - tol) * 100n;
  return { humidity, impurity };
}

export function netWeight(grossKg, humidityPpm, impurityPpm) {
  let total = humidityPpm + impurityPpm;
  if (total > PPM) total = PPM;
  return (BigInt(grossKg) * (PPM - total)) / PPM;
}

// ───────────── instrucciones ─────────────
let D = null;
export async function loadDiscriminators() {
  if (D) return D;
  const names = ['init_silo', 'issue_receipt', 'transfer_receipt', 'mark_paid', 'confirm_payment', 'reject_payment'];
  D = {};
  for (const n of names) D[n] = await discriminator('global', n);
  D.Silo = await discriminator('account', 'Silo');
  D.Receipt = await discriminator('account', 'Receipt');
  return D;
}

const meta = (pubkey, isSigner, isWritable) => ({ pubkey: new PublicKey(pubkey), isSigner, isWritable });

export async function ixInitSilo(programId, authority, t) {
  const d = await loadDiscriminators();
  const data = new Writer().bytes(d.init_silo)
    .string(t.name).u8(t.crop).u64(t.capacityKg)
    .u16(t.humidityBaseBp).u16(t.humidityToleranceBp).u16(t.impurityToleranceBp).build();
  return new TransactionInstruction({
    programId,
    keys: [
      meta(siloPda(programId, authority), false, true),
      meta(authority, true, true),
      meta(SystemProgram.programId, false, false),
    ],
    data,
  });
}

export async function ixIssueReceipt(programId, authority, receiptCount, r) {
  const d = await loadDiscriminators();
  const silo = siloPda(programId, authority);
  const data = new Writer().bytes(d.issue_receipt)
    .pubkey(r.producer).u64(r.grossKg).u16(r.humidityBp).u16(r.impurityBp).string(r.plate).build();
  return new TransactionInstruction({
    programId,
    keys: [
      meta(silo, false, true),
      meta(receiptPda(programId, silo, receiptCount), false, true),
      meta(authority, true, true),
      meta(SystemProgram.programId, false, false),
    ],
    data,
  });
}

export async function ixTransferReceipt(programId, receipt, holder, newHolder) {
  const d = await loadDiscriminators();
  return new TransactionInstruction({
    programId,
    keys: [meta(receipt, false, true), meta(holder, true, false)],
    data: new Writer().bytes(d.transfer_receipt).pubkey(newHolder).build(),
  });
}

export async function ixMarkPaid(programId, authority, receipt, paidBsCents) {
  const d = await loadDiscriminators();
  return new TransactionInstruction({
    programId,
    keys: [
      meta(siloPda(programId, authority), false, false),
      meta(receipt, false, true),
      meta(authority, true, false),
    ],
    data: new Writer().bytes(d.mark_paid).u64(paidBsCents).build(),
  });
}

export async function ixConfirmPayment(programId, silo, receipt, holder) {
  const d = await loadDiscriminators();
  return new TransactionInstruction({
    programId,
    keys: [meta(silo, false, true), meta(receipt, false, true), meta(holder, true, false)],
    data: new Writer().bytes(d.confirm_payment).build(),
  });
}

export async function ixRejectPayment(programId, receipt, holder) {
  const d = await loadDiscriminators();
  return new TransactionInstruction({
    programId,
    keys: [meta(receipt, false, true), meta(holder, true, false)],
    data: new Writer().bytes(d.reject_payment).build(),
  });
}

// ───────────── decodificación de cuentas ─────────────
function sameBytes(a, b) { return a.length === b.length && a.every((x, i) => x === b[i]); }

export async function decodeSilo(address, data) {
  const d = await loadDiscriminators();
  if (!sameBytes(data.slice(0, 8), d.Silo)) return null;
  const r = new Reader(data).skip(8);
  return {
    address: new PublicKey(address),
    authority: r.pubkey(),
    name: r.string(),
    crop: r.u8(),
    capacityKg: r.u64(),
    humidityBaseBp: r.u16(),
    humidityToleranceBp: r.u16(),
    impurityToleranceBp: r.u16(),
    receiptCount: r.u64(),
    outstandingKg: r.u64(),
    totalReceivedKg: r.u64(),
    totalSettledKg: r.u64(),
    createdAt: r.i64(),
  };
}

export async function decodeReceipt(address, data) {
  const d = await loadDiscriminators();
  if (!sameBytes(data.slice(0, 8), d.Receipt)) return null;
  const r = new Reader(data).skip(8);
  return {
    address: new PublicKey(address),
    silo: r.pubkey(),
    number: r.u64(),
    producer: r.pubkey(),
    holder: r.pubkey(),
    crop: r.u8(),
    status: r.u8(),
    grossKg: r.u64(),
    humidityBp: r.u16(),
    impurityBp: r.u16(),
    humidityDiscountPpm: r.u32(),
    impurityDiscountPpm: r.u32(),
    netKg: r.u64(),
    plate: r.string(),
    issuedAt: r.i64(),
    paidBsCents: r.u64(),
    paidAt: r.i64(),
    settledAt: r.i64(),
    transfers: r.u16(),
  };
}

// Encoders expuestos para las pruebas.
export const _internals = { Writer, Reader };

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';
import {
  discountsPpm, netWeight, discriminator, ixInitSilo, ixIssueReceipt,
  decodeSilo, decodeReceipt, siloPda, receiptPda, SILO_SPACE, RECEIPT_SPACE, _internals,
} from '../src/codec.js';

// Términos INSA para soya: base 13,0 %, sin descuento hasta 13,5 %.
const INSA = [1300, 1350];

test('la humedad reproduce la tabla del INSA (Anexo 6, soya)', () => {
  const cases = [
    [1350, 0],        // 13,5 % → nada
    [1360, 6896],     // 13,6 % → 0,69 %
    [1400, 11494],    // 14 %   → 1,15 %
    [1800, 57471],    // 18 %   → 5,75 %
    [2500, 137931],   // 25 %   → 13,79 %
  ];
  for (const [h, ppm] of cases) {
    const { humidity } = discountsPpm(h, 0, ...INSA, 100);
    assert.equal(Number(humidity), ppm, `humedad ${h / 100} %`);
  }
});

test('13,5 → 13,6 % descuenta 207 kg en un camión de 30 t', () => {
  const a = netWeight(30_000, discountsPpm(1350, 0, ...INSA, 100).humidity, 0n);
  const b = netWeight(30_000, discountsPpm(1360, 0, ...INSA, 100).humidity, 0n);
  assert.equal(a - b, 207n); // 30.000 − 29.793 (el neto se redondea para abajo)
});

test('impurezas: 1 a 1 por encima de la tolerancia', () => {
  assert.equal(discountsPpm(1300, 100, ...INSA, 100).impurity, 0n);
  assert.equal(discountsPpm(1300, 250, ...INSA, 100).impurity, 15000n); // 2,5 − 1 = 1,5 %
});

test('el neto nunca baja de cero', () => {
  assert.equal(netWeight(1000, 900_000n, 900_000n), 0n);
});

test('discriminadores = sha256 de Anchor', async () => {
  const expected = createHash('sha256').update('global:issue_receipt').digest().subarray(0, 8);
  assert.deepEqual(Buffer.from(await discriminator('global', 'issue_receipt')), expected);
});

test('los tamaños coinciden con Silo::SPACE y Receipt::SPACE del programa', () => {
  assert.equal(SILO_SPACE, 8 + 32 + 4 + 32 + 1 + 8 + 2 + 2 + 2 + 8 + 8 + 8 + 8 + 8);
  assert.equal(RECEIPT_SPACE, 8 + 32 + 8 + 32 + 32 + 1 + 1 + 8 + 2 + 2 + 4 + 4 + 8 + 4 + 12 + 8 + 8 + 8 + 8 + 2);
});

test('instrucción init_silo: cuentas y datos', async () => {
  const pid = Keypair.generate().publicKey;
  const auth = Keypair.generate().publicKey;
  const ix = await ixInitSilo(pid, auth, {
    name: 'Acopio Demo', crop: 0, capacityKg: 500_000,
    humidityBaseBp: 1300, humidityToleranceBp: 1350, impurityToleranceBp: 100,
  });
  assert.equal(ix.keys.length, 3);
  assert.ok(ix.keys[0].pubkey.equals(siloPda(pid, auth)));
  assert.ok(ix.keys[1].isSigner);
  // 8 disc + (4 + 11) nombre + 1 + 8 + 2 + 2 + 2
  assert.equal(ix.data.length, 8 + 15 + 1 + 8 + 6);
});

test('instrucción issue_receipt usa el PDA del número actual', async () => {
  const pid = Keypair.generate().publicKey;
  const auth = Keypair.generate().publicKey;
  const producer = Keypair.generate().publicKey;
  const ix = await ixIssueReceipt(pid, auth, 7n, { producer, grossKg: 30000, humidityBp: 1400, impurityBp: 150, plate: '2345-ABC' });
  assert.ok(ix.keys[1].pubkey.equals(receiptPda(pid, siloPda(pid, auth), 7n)));
  assert.equal(ix.data.length, 8 + 32 + 8 + 2 + 2 + 4 + 8);
});

test('decodifica una cuenta Silo y una Receipt escritas como lo haría Anchor', async () => {
  const { Writer } = _internals;
  const auth = Keypair.generate().publicKey;
  const siloData = new Writer().bytes(await discriminator('account', 'Silo'))
    .pubkey(auth).string('Acopio Demo').u8(0).u64(500000n).u16(1300).u16(1350).u16(100)
    .u64(3n).u64(80000n).u64(90000n).u64(10000n).u64(1764300000n).build();
  const silo = await decodeSilo(auth, siloData);
  assert.equal(silo.name, 'Acopio Demo');
  assert.equal(silo.outstandingKg, 80000n);
  assert.equal(silo.createdAt, 1764300000n);

  const p = Keypair.generate().publicKey;
  const rData = new Writer().bytes(await discriminator('account', 'Receipt'))
    .pubkey(auth).u64(2n).pubkey(p).pubkey(p).u8(0).u8(1).u64(30000n).u16(1400).u16(150)
    .u32(11494).u32(5000).u64(29505n).string('2345-ABC').u64(1n).u64(13277000n).u64(2n).u64(0n).u16(0).build();
  const r = await decodeReceipt(p, rData);
  assert.equal(r.plate, '2345-ABC');
  assert.equal(r.status, 1);
  assert.equal(r.netKg, 29505n);
  assert.ok(r.holder.equals(p));
  assert.ok(r.silo instanceof PublicKey);
});

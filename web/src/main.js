import { Buffer } from 'buffer';
globalThis.Buffer = Buffer;

import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction,
} from '@solana/web3.js';
import QRCode from 'qrcode';
import {
  STATUS, SILO_SPACE, RECEIPT_SPACE, siloPda, discountsPpm, netWeight,
  ixInitSilo, ixIssueReceipt, ixTransferReceipt, ixMarkPaid, ixConfirmPayment, ixRejectPayment,
  decodeSilo, decodeReceipt, loadDiscriminators,
} from './codec.js';
import { DEFAULT_PROGRAM_ID, RPC_URL, CLUSTER, PRICE_BS_PER_TON, INSA_SOY, CROPS } from './config.js';
import { DEMO_FAUCET_SECRET } from './demo-faucet.js';

// El faucet público de devnet por RPC está cerrado: las billeteras de demo se cargan desde esta.
const demoFaucet = Keypair.fromSecretKey(Uint8Array.from(DEMO_FAUCET_SECRET));
import { createSim } from './sim.js';

// ───────────── estado ─────────────
const params = new URLSearchParams(location.search);
const RAW_PROGRAM_ID = new PublicKey(params.get('program') || localStorage.getItem('boleta.program') || DEFAULT_PROGRAM_ID);
const NOT_DEPLOYED = RAW_PROGRAM_ID.equals(SystemProgram.programId);
// En simulación sin despliegue, una dirección propia: la por defecto coincide con el System Program.
const PROGRAM_ID = NOT_DEPLOYED ? new PublicKey(new Uint8Array(32).fill(7)) : RAW_PROGRAM_ID;
if (params.get('program')) localStorage.setItem('boleta.program', params.get('program'));
// Sin programa desplegado (o con ?sim), la app corre la misma lógica del programa dentro del navegador.
const SIM = params.has('sim') || NOT_DEPLOYED;
const sim = SIM ? createSim(PROGRAM_ID) : null;
const conn = SIM ? sim : new Connection(RPC_URL, 'confirmed');
const ROLES = ['acopio', 'productor', 'banco'];
const wallets = {};
for (const role of ROLES) {
  const key = `boleta.wallet.${role}`;
  const saved = localStorage.getItem(key);
  wallets[role] = saved ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved))) : Keypair.generate();
  if (!saved) localStorage.setItem(key, JSON.stringify(Array.from(wallets[role].secretKey)));
}
const ROLE_LABEL = { acopio: 'Acopio', productor: 'Productor', banco: 'Banco' };
let currentTab = params.get('r') ? 'verificar' : 'acopio';

// ───────────── utilidades ─────────────
const $ = (sel, root = document) => root.querySelector(sel);
const fmt = (n, d = 0) => Number(n).toLocaleString('es-BO', { minimumFractionDigits: d, maximumFractionDigits: d });
const kg = (n) => `${fmt(n)} kg`;
const tons = (n) => `${fmt(Number(n) / 1000, 1)} t`;
const bs = (kgNet) => `Bs ${fmt((Number(kgNet) / 1000) * PRICE_BS_PER_TON, 0)}`;
const pct = (ppm) => `${fmt(Number(ppm) / 10_000, 2)} %`;
const short = (pk) => { const s = pk.toBase58(); return `${s.slice(0, 4)}…${s.slice(-4)}`; };
const date = (ts) => (ts ? new Date(Number(ts) * 1000).toLocaleString('es-BO', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const explorer = (kind, id) => (SIM ? '#' : `https://explorer.solana.com/${kind}/${id}?cluster=${CLUSTER}`);
const explorerLink = (kind, id, text) => (SIM ? '' : `<a class="note" href="${explorer(kind, id)}" target="_blank" rel="noopener">${text}</a>`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const roleOf = (pk) => ROLES.find((r) => wallets[r].publicKey.equals(pk));
const who = (pk) => (roleOf(pk) ? `${ROLE_LABEL[roleOf(pk)]} (demo) · ${short(pk)}` : short(pk));
const programReady = () => SIM || !NOT_DEPLOYED;

function toast(html, err = false, ms = 6000) {
  const t = $('#toast');
  t.innerHTML = html;
  t.className = `toast${err ? ' err' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

function anchorMessage(e) {
  const logs = e?.logs || e?.transactionLogs || [];
  const line = logs.find((l) => l.includes('Error Message:'));
  if (line) return line.split('Error Message:')[1].trim();
  const msg = String(e?.message || e);
  if (msg.includes('insufficient') || msg.includes('debit an account') || msg.includes('no record of a prior credit')) {
    return 'La cuenta no tiene SOL de devnet para pagar la comisión. Usá «Pedir SOL».';
  }
  return msg.slice(0, 220);
}

async function send(signer, ...ixs) {
  if (SIM) return sim.send(signer, ...ixs);
  const tx = new Transaction().add(...ixs);
  tx.feePayer = signer.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(signer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  return sig;
}

async function act(button, label, fn) {
  if (button) button.disabled = true;
  try {
    const sig = await fn();
    toast(SIM
      ? `✅ ${label} · <span style="opacity:.75">simulación</span>`
      : `✅ ${label} · <a href="${explorer('tx', sig)}" target="_blank" rel="noopener">ver en Solana Explorer</a>`);
    await render();
  } catch (e) {
    console.error(e);
    toast(`❌ ${esc(anchorMessage(e))}`, true, 9000);
  } finally {
    if (button) button.disabled = false;
  }
}

// ───────────── lecturas ─────────────
async function fetchSilo(authority) {
  const addr = siloPda(PROGRAM_ID, authority);
  const info = await conn.getAccountInfo(addr);
  return info ? decodeSilo(addr, info.data) : null;
}

async function fetchSiloAt(address) {
  const info = await conn.getAccountInfo(new PublicKey(address));
  return info && info.owner.equals(PROGRAM_ID) ? decodeSilo(address, info.data) : null;
}

async function fetchAllSilos() {
  const accs = await conn.getProgramAccounts(PROGRAM_ID, { filters: [{ dataSize: SILO_SPACE }] });
  const out = await Promise.all(accs.map((a) => decodeSilo(a.pubkey, a.account.data)));
  return out.filter(Boolean);
}

async function fetchReceipts(offset, pk) {
  const accs = await conn.getProgramAccounts(PROGRAM_ID, {
    filters: [{ dataSize: RECEIPT_SPACE }, { memcmp: { offset, bytes: pk.toBase58() } }],
  });
  const out = (await Promise.all(accs.map((a) => decodeReceipt(a.pubkey, a.account.data)))).filter(Boolean);
  return out.sort((a, b) => Number(b.issuedAt - a.issuedAt));
}
// Offsets dentro de Receipt (después del discriminador de 8 bytes).
const OFF_SILO = 8, OFF_PRODUCER = 8 + 32 + 8, OFF_HOLDER = OFF_PRODUCER + 32;

async function fetchReceiptsFor(pk) {
  const [asProducer, asHolder] = await Promise.all([fetchReceipts(OFF_PRODUCER, pk), fetchReceipts(OFF_HOLDER, pk)]);
  const map = new Map();
  for (const r of [...asHolder, ...asProducer]) map.set(r.address.toBase58(), r);
  return [...map.values()].sort((a, b) => Number(b.issuedAt - a.issuedAt));
}

// ───────────── piezas de interfaz ─────────────
async function walletBar(role, extra = '') {
  const kp = wallets[role];
  let bal = '…';
  try { bal = fmt((await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL, 3); } catch { bal = '?'; }
  return `
    <div class="wallet">
      <div>👛 <b>${ROLE_LABEL[role]}</b> (billetera de demo en este navegador) · <span class="mono">${short(kp.publicKey)}</span> · <b>${bal}</b> SOL ${SIM ? 'simulados' : 'devnet'}</div>
      <div class="actions">
        <button class="secondary" data-fund="${role}">Recibir 0,05 SOL de prueba</button>
        ${SIM ? '' : '<a class="note" href="https://faucet.solana.com" target="_blank" rel="noopener">¿se acabó? faucet.solana.com</a>'}
        ${extra}
      </div>
    </div>`;
}

function statusPill(r) {
  if (r.status === STATUS.SETTLED) return '<span class="pill settled">Pagada y confirmada</span>';
  if (r.status === STATUS.PAYMENT_PENDING) return '<span class="pill pending">Pago declarado · falta que el tenedor confirme</span>';
  return '<span class="pill active">Activa · el acopio debe este grano</span>';
}

function verifyUrl(address) {
  const u = new URL(location.href);
  u.search = '';
  u.searchParams.set('r', address.toBase58());
  if (!PROGRAM_ID.equals(new PublicKey(DEFAULT_PROGRAM_ID))) u.searchParams.set('program', PROGRAM_ID.toBase58());
  return u.toString();
}

function receiptCard(r, actionsHtml = '') {
  const endorsed = !r.holder.equals(r.producer);
  return `
    <div class="receipt" data-receipt="${r.address.toBase58()}">
      <div>
        <div class="head">
          <span class="num">Boleta N.º ${fmt(Number(r.number) + 1)}</span>
          ${statusPill(r)}
          ${endorsed ? '<span class="pill endorsed">Endosada</span>' : ''}
        </div>
        <dl>
          <dt>Cultivo · placa</dt><dd>${CROPS[r.crop] || '—'} · ${esc(r.plate || '—')}</dd>
          <dt>Bruto</dt><dd>${kg(r.grossKg)}</dd>
          <dt>Humedad</dt><dd>${fmt(r.humidityBp / 100, 2)} % → descuento ${pct(r.humidityDiscountPpm)}</dd>
          <dt>Impurezas</dt><dd>${fmt(r.impurityBp / 100, 2)} % → descuento ${pct(r.impurityDiscountPpm)}</dd>
          <dt><b>Neto</b></dt><dd><b>${kg(r.netKg)}</b> · ≈ ${bs(r.netKg)}</dd>
          <dt>Productor</dt><dd class="mono">${who(r.producer)}</dd>
          <dt>Tenedor</dt><dd class="mono">${who(r.holder)}</dd>
          <dt>Emitida</dt><dd>${date(r.issuedAt)}</dd>
          ${r.paidBsCents > 0n ? `<dt>Pago declarado</dt><dd>Bs ${fmt(Number(r.paidBsCents) / 100, 2)} · ${date(r.paidAt)}</dd>` : ''}
          ${r.settledAt > 0n ? `<dt>Confirmado</dt><dd>${date(r.settledAt)}</dd>` : ''}
        </dl>
        <div class="actions">
          ${actionsHtml}
          ${explorerLink('address', r.address.toBase58(), 'Ver en Solana Explorer ↗')}
          <a class="note" href="${verifyUrl(r.address)}" target="_blank" rel="noopener">Enlace de verificación ↗</a>
        </div>
      </div>
      <canvas data-qr="${verifyUrl(r.address)}" title="Escaneá para verificar esta boleta"></canvas>
    </div>`;
}

function siloCard(s, title = s.name) {
  const used = s.capacityKg > 0n ? Number((s.outstandingKg * 10000n) / s.capacityKg) / 100 : 0;
  const cls = used >= 90 ? 'full' : used >= 70 ? 'warn' : '';
  return `
    <div class="card">
      <h2>🏭 ${esc(title)}</h2>
      <div class="note">Términos publicados (no se pueden cambiar): ${CROPS[s.crop] || '—'} · humedad base ${fmt(s.humidityBaseBp / 100, 1)} %, sin descuento hasta ${fmt(s.humidityToleranceBp / 100, 1)} % (tabla INSA) · impurezas toleradas ${fmt(s.impurityToleranceBp / 100, 1)} %</div>
      <h3>Lo que debe ahora</h3>
      <div><b>${tons(s.outstandingKg)}</b> de <b>${tons(s.capacityKg)}</b> de capacidad (${fmt(used, 1)} %)</div>
      <div class="bar ${cls}"><div style="width:${Math.min(used, 100)}%"></div></div>
      <div class="stats">
        <div class="stat"><b>${fmt(s.receiptCount)}</b><span>boletas emitidas</span></div>
        <div class="stat"><b>${tons(s.totalReceivedKg)}</b><span>recibido (neto)</span></div>
        <div class="stat"><b>${tons(s.totalSettledKg)}</b><span>pagado y confirmado</span></div>
      </div>
      <div class="note">El programa no deja emitir una boleta si la deuda pasaría la capacidad: un acopio no puede «deber» grano que no le cabe.</div>
    </div>`;
}

async function drawQrs(root) {
  for (const c of root.querySelectorAll('canvas[data-qr]')) {
    await QRCode.toCanvas(c, c.dataset.qr, { width: 104, margin: 1 });
  }
}

// ───────────── pestañas ─────────────
async function renderAcopio(el) {
  const me = wallets.acopio;
  const silo = await fetchSilo(me.publicKey);
  let html = await walletBar('acopio');
  if (!silo) {
    html += `
      <div class="card">
        <h2>Registrar el acopio</h2>
        <p class="note">Los términos quedan publicados en Solana y no se pueden cambiar después. Por defecto, la tabla de humedad del INSA para soya.</p>
        <label>Nombre</label><input id="s-name" maxlength="32" value="Acopio San Julián (demo)" />
        <div class="row">
          <div><label>Cultivo</label><select id="s-crop">${CROPS.map((c, i) => `<option value="${i}">${c}</option>`).join('')}</select></div>
          <div><label>Capacidad (t)</label><input id="s-cap" type="number" min="1" value="500" /></div>
        </div>
        <div class="row3">
          <div><label>Humedad base (%)</label><input id="s-hb" type="number" step="0.1" value="${INSA_SOY.humidityBaseBp / 100}" /></div>
          <div><label>Sin descuento hasta (%)</label><input id="s-ht" type="number" step="0.1" value="${INSA_SOY.humidityToleranceBp / 100}" /></div>
          <div><label>Impurezas toleradas (%)</label><input id="s-it" type="number" step="0.1" value="1" /></div>
        </div>
        <button class="primary" id="s-create">Registrar acopio${SIM ? " (simulación)" : " en Solana"}</button>
      </div>`;
    el.innerHTML = html;
    $('#s-create', el).onclick = (ev) => act(ev.target, 'Acopio registrado', async () => {
      const t = {
        name: $('#s-name', el).value.trim(),
        crop: Number($('#s-crop', el).value),
        capacityKg: Math.round(Number($('#s-cap', el).value) * 1000),
        humidityBaseBp: Math.round(Number($('#s-hb', el).value) * 100),
        humidityToleranceBp: Math.round(Number($('#s-ht', el).value) * 100),
        impurityToleranceBp: Math.round(Number($('#s-it', el).value) * 100),
      };
      return send(me, await ixInitSilo(PROGRAM_ID, me.publicKey, t));
    });
    return;
  }

  const receipts = await fetchReceipts(OFF_SILO, silo.address);
  html += `
    <div class="grid">
      ${siloCard(silo)}
      <div class="card">
        <h2>⚖️ Romaneo: nuevo camión</h2>
        <label>Productor</label>
        <select id="r-prod">
          <option value="${wallets.productor.publicKey.toBase58()}">Productor (demo) · ${short(wallets.productor.publicKey)}</option>
          <option value="otro">Otra dirección de Solana…</option>
        </select>
        <input id="r-prod-other" class="hidden" placeholder="Dirección del productor" />
        <div class="row">
          <div><label>Placa</label><input id="r-plate" maxlength="12" value="2345-KTR" /></div>
          <div><label>Peso bruto (kg)</label><input id="r-gross" type="number" min="1" max="100000" value="30000" /></div>
        </div>
        <div class="row">
          <div><label>Humedad (%)</label><input id="r-hum" type="number" step="0.1" min="0" max="40" value="14.0" /></div>
          <div><label>Impurezas (%)</label><input id="r-imp" type="number" step="0.1" min="0" max="50" value="1.5" /></div>
        </div>
        <div class="preview" id="r-preview"></div>
        <button class="primary" id="r-issue">Emitir boleta${SIM ? " (simulación)" : " en Solana"}</button>
      </div>
    </div>
    <div class="card" style="margin-top:14px">
      <h2>Boletas de este acopio</h2>
      ${receipts.length ? receipts.map((r) => receiptCard(r, r.status === STATUS.ACTIVE
        ? `<button class="secondary" data-markpaid="${r.address.toBase58()}" data-net="${r.netKg}">Declarar pago (≈ ${bs(r.netKg)})</button>`
        : '')).join('') : '<p class="empty">Todavía no hay boletas. Cargá el primer camión arriba.</p>'}
    </div>`;
  el.innerHTML = html;

  const preview = () => {
    const gross = Math.max(0, Math.round(Number($('#r-gross', el).value) || 0));
    const h = Math.round(Number($('#r-hum', el).value) * 100);
    const i = Math.round(Number($('#r-imp', el).value) * 100);
    const d = discountsPpm(h, i, silo.humidityBaseBp, silo.humidityToleranceBp, silo.impurityToleranceBp);
    const net = netWeight(gross, d.humidity, d.impurity);
    const over = silo.outstandingKg + net > silo.capacityKg;
    $('#r-preview', el).innerHTML = `
      <div class="line"><span>Descuento por humedad (INSA)</span><b>${pct(d.humidity)} · −${kg(BigInt(gross) - netWeight(gross, d.humidity, 0n))}</b></div>
      <div class="line"><span>Descuento por impurezas</span><b>${pct(d.impurity)}</b></div>
      <div class="line"><span>Neto a acreditar</span><span class="big">${kg(net)}</span></div>
      <div class="line"><span>Valor de referencia (Bs ${fmt(PRICE_BS_PER_TON)}/t)</span><b>≈ ${bs(net)}</b></div>
      ${over ? '<div class="bad">⚠️ Pasa la capacidad: el programa va a rechazar esta boleta.</div>' : ''}
      <div class="note">Lo calcula el programa con la misma fórmula: el operador no puede inventar el descuento.</div>`;
  };
  ['#r-gross', '#r-hum', '#r-imp'].forEach((s) => $(s, el).addEventListener('input', preview));
  preview();
  $('#r-prod', el).onchange = (e) => $('#r-prod-other', el).classList.toggle('hidden', e.target.value !== 'otro');

  $('#r-issue', el).onclick = (ev) => act(ev.target, 'Boleta emitida', async () => {
    const sel = $('#r-prod', el).value;
    const producer = new PublicKey(sel === 'otro' ? $('#r-prod-other', el).value.trim() : sel);
    const fresh = await fetchSilo(me.publicKey);
    return send(me, await ixIssueReceipt(PROGRAM_ID, me.publicKey, fresh.receiptCount, {
      producer,
      grossKg: Math.round(Number($('#r-gross', el).value)),
      humidityBp: Math.round(Number($('#r-hum', el).value) * 100),
      impurityBp: Math.round(Number($('#r-imp', el).value) * 100),
      plate: $('#r-plate', el).value.trim().toUpperCase(),
    }));
  });

  el.querySelectorAll('[data-markpaid]').forEach((b) => {
    b.onclick = () => {
      const suggested = Math.round((Number(b.dataset.net) / 1000) * PRICE_BS_PER_TON);
      const v = prompt('¿Cuántos bolivianos pagó el acopio por esta boleta?', String(suggested));
      if (!v) return;
      act(b, 'Pago declarado: ahora falta que el tenedor lo confirme', async () =>
        send(me, await ixMarkPaid(PROGRAM_ID, me.publicKey, new PublicKey(b.dataset.markpaid), BigInt(Math.round(Number(v) * 100)))));
    };
  });
  await drawQrs(el);
}

function holderActions(r, role) {
  const me = wallets[role].publicKey;
  if (!r.holder.equals(me)) {
    return r.producer.equals(me) && r.status !== STATUS.SETTLED
      ? '<span class="note">La endosaste: la cobra el tenedor actual.</span>' : '';
  }
  if (r.status === STATUS.ACTIVE) {
    const target = role === 'productor' ? wallets.banco.publicKey : wallets.productor.publicKey;
    const label = role === 'productor' ? 'Endosar al banco (garantía de un préstamo)' : 'Devolver al productor (préstamo pagado)';
    return `<button class="secondary" data-transfer="${r.address.toBase58()}" data-to="${target.toBase58()}">${label}</button>`;
  }
  if (r.status === STATUS.PAYMENT_PENDING) {
    return `<button class="primary" data-confirm="${r.address.toBase58()}" data-silo="${r.silo.toBase58()}">✅ Sí, me pagaron</button>
            <button class="danger" data-reject="${r.address.toBase58()}">❌ No me pagaron eso</button>`;
  }
  return '';
}

async function renderHolder(el, role) {
  const me = wallets[role];
  const receipts = await fetchReceiptsFor(me.publicKey);
  const held = receipts.filter((r) => r.holder.equals(me.publicKey) && r.status !== STATUS.SETTLED);
  const heldKg = held.reduce((n, r) => n + r.netKg, 0n);
  const intro = role === 'productor'
    ? `<p class="note">Tus boletas viven en Solana, no en un papel del acopio. Si el acopio dice que te pagó, la deuda recién se borra cuando vos confirmás. Podés endosar una boleta a un banco como garantía para no vender la cosecha al peor precio.</p>`
    : `<p class="note">Un banco o una cooperativa de ahorro puede prestar contra una boleta endosada: ve en vivo que el grano existe, cuánto pesa neto y si el acopio que la emitió está debiendo más de lo que le cabe.</p>`;
  let html = await walletBar(role);
  html += `
    <div class="card">
      <h2>${role === 'productor' ? '🧑‍🌾 Mis boletas' : '🏦 Boletas en garantía'}</h2>
      ${intro}
      <div class="stats">
        <div class="stat"><b>${fmt(held.length)}</b><span>boletas en tu poder sin cobrar</span></div>
        <div class="stat"><b>${tons(heldKg)}</b><span>grano neto respaldado</span></div>
        <div class="stat"><b>${bs(heldKg)}</b><span>valor de referencia</span></div>
      </div>
      ${receipts.length ? receipts.map((r) => receiptCard(r, holderActions(r, role))).join('') : '<p class="empty">Todavía no hay boletas a tu nombre.</p>'}
    </div>`;
  el.innerHTML = html;

  el.querySelectorAll('[data-transfer]').forEach((b) => {
    b.onclick = () => act(b, 'Boleta endosada', async () =>
      send(me, await ixTransferReceipt(PROGRAM_ID, new PublicKey(b.dataset.transfer), me.publicKey, new PublicKey(b.dataset.to))));
  });
  el.querySelectorAll('[data-confirm]').forEach((b) => {
    b.onclick = () => act(b, 'Pago confirmado: la deuda del acopio bajó', async () =>
      send(me, await ixConfirmPayment(PROGRAM_ID, new PublicKey(b.dataset.silo), new PublicKey(b.dataset.confirm), me.publicKey)));
  });
  el.querySelectorAll('[data-reject]').forEach((b) => {
    b.onclick = () => act(b, 'Pago rechazado: la deuda sigue a la vista', async () =>
      send(me, await ixRejectPayment(PROGRAM_ID, new PublicKey(b.dataset.reject), me.publicKey)));
  });
  await drawQrs(el);
}

async function renderVerificar(el) {
  const r0 = params.get('r') || '';
  el.innerHTML = `
    <div class="card big-verify">
      <h2>🔎 Verificar una boleta</h2>
      <p class="note">Cualquiera puede comprobar una boleta sin cuenta y sin pedirle nada al acopio: el productor, un banco, el juez.</p>
      <div class="row"><input id="v-addr" placeholder="Dirección de la boleta (o escaneá su QR)" value="${esc(r0)}" /><button class="primary" id="v-go" style="margin-top:0">Verificar</button></div>
      <div id="v-out"></div>
    </div>
    <div class="card" style="margin-top:14px">
      <h2>📊 Transparencia: todos los acopios</h2>
      <div id="v-silos"><p class="empty">Cargando…</p></div>
    </div>`;

  const verify = async () => {
    const out = $('#v-out', el);
    const addr = $('#v-addr', el).value.trim();
    if (!addr) { out.innerHTML = ''; return; }
    out.innerHTML = '<p class="empty">Buscando en Solana…</p>';
    try {
      const info = await conn.getAccountInfo(new PublicKey(addr));
      const r = info && info.owner.equals(PROGRAM_ID) ? await decodeReceipt(addr, info.data) : null;
      if (!r) { out.innerHTML = '<p class="bad">❌ Esa dirección no es una boleta de este programa.</p>'; return; }
      const s = await fetchSiloAt(r.silo);
      const used = s ? Number((s.outstandingKg * 10000n) / s.capacityKg) / 100 : 0;
      out.innerHTML = `
        <p class="good">✅ ${SIM ? "Boleta válida según la lógica del programa (modo simulación)." : "Boleta auténtica, emitida por el programa Boleta en Solana."}</p>
        ${receiptCard(r)}
        ${s ? `<div class="solvency ${used >= 90 ? 'warn' : 'ok'}">El acopio <b>${esc(s.name)}</b> debe hoy <b>${tons(s.outstandingKg)}</b> de grano a sus productores, con <b>${tons(s.capacityKg)}</b> de capacidad (${fmt(used, 1)} %). Pagó y le confirmaron <b>${tons(s.totalSettledKg)}</b>.</div>` : ''}`;
      await drawQrs(out);
    } catch (e) {
      out.innerHTML = `<p class="bad">❌ ${esc(anchorMessage(e))}</p>`;
    }
  };
  $('#v-go', el).onclick = verify;
  if (r0) verify();

  try {
    const silos = await fetchAllSilos();
    $('#v-silos', el).innerHTML = silos.length
      ? `<div class="grid">${silos.map((s) => siloCard(s)).join('')}</div>`
      : '<p class="empty">Todavía no hay acopios registrados.</p>';
  } catch (e) {
    $('#v-silos', el).innerHTML = `<p class="bad">No se pudo leer devnet: ${esc(anchorMessage(e))}</p>`;
  }
}

// ───────────── ciclo principal ─────────────
async function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === currentTab));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${currentTab}`));
  const el = $(`#tab-${currentTab}`);
  if (!programReady()) {
    el.innerHTML = `<div class="card"><h2>Falta la dirección del programa</h2><p>Desplegá <span class="mono">program/src/lib.rs</span> en Solana Playground (devnet) y abrí esta página con <span class="mono">?program=&lt;dirección&gt;</span>, o pegala en <span class="mono">src/config.js</span>.</p></div>`;
    return;
  }
  if (!el.innerHTML) el.innerHTML = '<p class="empty">Leyendo Solana devnet…</p>';
  try {
    if (currentTab === 'acopio') await renderAcopio(el);
    else if (currentTab === 'verificar') await renderVerificar(el);
    else await renderHolder(el, currentTab);
    bindWalletButtons(el);
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="card"><p class="bad">No se pudo leer Solana devnet: ${esc(anchorMessage(e))}</p><button class="secondary" onclick="location.reload()">Reintentar</button></div>`;
  }
}

function bindWalletButtons(el) {
  el.querySelectorAll('[data-fund]').forEach((b) => {
    b.onclick = () => act(b, `0,05 SOL de prueba enviados a ${ROLE_LABEL[b.dataset.fund]}`, async () =>
      send(demoFaucet, SystemProgram.transfer({
        fromPubkey: demoFaucet.publicKey,
        toPubkey: wallets[b.dataset.fund].publicKey,
        lamports: 0.05 * LAMPORTS_PER_SOL,
      })));
  });
}

document.querySelectorAll('#tabs button').forEach((b) => {
  b.onclick = () => { currentTab = b.dataset.tab; $(`#tab-${currentTab}`).innerHTML = ''; render(); };
});

if (SIM) {
  sim.airdrop(demoFaucet.publicKey, 10 * LAMPORTS_PER_SOL);
  $('#net').textContent = 'Modo simulación';
  $('#net').style.background = '#fef3c7';
  $('#net').style.color = '#92400e';
  const banner = document.createElement('div');
  banner.className = 'hero';
  banner.style.borderLeftColor = '#b45309';
  banner.innerHTML = `<p>🧪 <b>Modo simulación.</b> Esta página ejecuta en tu navegador la misma lógica del programa Anchor (<span class="mono">program/src/lib.rs</span>), con cuentas en el mismo formato de bytes. Todavía no está desplegado en Solana devnet. <button class="ghost" id="sim-reset">Reiniciar simulación</button></p>`;
  $('#hero').after(banner);
  $('#sim-reset').onclick = () => { sim.reset(); sim.airdrop(demoFaucet.publicKey, 10 * LAMPORTS_PER_SOL); render(); };
}

$('#program-line').innerHTML = SIM
  ? 'Programa: modo simulación (sin desplegar)'
  : `Programa: <a class="mono" href="${explorer('address', PROGRAM_ID.toBase58())}" target="_blank" rel="noopener">${short(PROGRAM_ID)}</a>`;

await loadDiscriminators();
render();

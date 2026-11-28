// Graba la demo de Boleta de punta a punta con subtítulos en pantalla y la convierte en MP4 (< 3 min).
// Uso: node grabar.mjs <url-de-la-app con ?program=...>
// Requiere: el programa desplegado en devnet y la billetera de demo con SOL.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const APP = process.argv[2];
if (!APP) { console.error('Falta la URL de la app'); process.exit(1); }
const OUT = join(import.meta.dirname, 'out');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const W = 1280, H = 720;
const browser = await chromium.launch({ channel: 'msedge' }); // usa el Edge de Windows, sin descargar Chromium
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } }, locale: 'es-BO' });
const page = await ctx.newPage();
page.on('dialog', (d) => d.accept(d.defaultValue()));
const wait = (ms) => page.waitForTimeout(ms);

async function caption(text, ms = 3500) {
  await page.evaluate((t) => {
    let el = document.getElementById('__cap');
    if (!el) {
      el = document.createElement('div');
      el.id = '__cap';
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '28px', transform: 'translateX(-50%)', zIndex: 99999,
        background: 'rgba(17,17,17,.88)', color: '#fff', padding: '14px 22px', borderRadius: '12px',
        font: '600 22px/1.35 system-ui, Segoe UI, sans-serif', maxWidth: '1100px', textAlign: 'center',
        boxShadow: '0 8px 30px rgba(0,0,0,.35)',
      });
      document.body.appendChild(el);
    }
    el.textContent = t;
    el.style.display = t ? 'block' : 'none';
  }, text);
  if (ms) await wait(ms);
}

async function tab(name) {
  await page.click(`#tabs button[data-tab="${name}"]`);
  await page.waitForFunction((n) => {
    const el = document.querySelector(`#tab-${n}`);
    return el && !el.textContent.includes('Leyendo Solana') && !el.textContent.includes('Cargando');
  }, name, { timeout: 30000 });
  await wait(600);
}

async function clickAndConfirm(selector, timeout = 60000) {
  await page.click(selector);
  await page.waitForSelector('#toast:not(.hidden)', { timeout });
  const t = await page.textContent('#toast');
  if (t.includes('❌')) throw new Error(`Falló ${selector}: ${t}`);
  await wait(1500);
}

async function slowType(selector, value) {
  await page.fill(selector, '');
  await page.type(selector, String(value), { delay: 90 });
}

// ── 0:00 · el problema
await page.goto(APP, { waitUntil: 'networkidle' });
await caption('Oct. 2026, Santa Cruz: más de 100 productores entregaron más de 6.000 t de soya a un acopio y nunca cobraron.', 5000);
await caption('Más de Bs 50 millones. Su única prueba: un papel del propio acopio. Esto es Boleta.', 4500);
const SIM = APP.includes('sim') || (await page.textContent('#net')).includes('simulación');
if (SIM) await caption('Esta demo corre en modo simulación: la misma lógica del programa Anchor, ejecutada en el navegador.', 4500);

// ── preparar el acopio (si hace falta)
await tab('acopio');
{ // siempre: 0,05 SOL alcanzan para toda la demo
  await clickAndConfirm('[data-fund="acopio"]');
  await tab('acopio');
}
if (await page.$('#s-create')) {
  await caption('El acopio publica sus términos una sola vez: capacidad y la tabla de humedad del INSA.', 3500);
  await clickAndConfirm('#s-create');
  await tab('acopio');
}
await caption('Los términos quedan fijos: el acopio no puede cambiar la tabla en plena cosecha.', 4000);

// ── el romaneo
await page.locator('#r-gross').scrollIntoViewIfNeeded();
await caption('Llega un camión de 30 t. Mirá qué pasa al subir la humedad de 13,5 % a 13,6 %.', 2500);
await slowType('#r-gross', 30000);
await slowType('#r-hum', '13.5');
await slowType('#r-imp', '1');
await wait(1500);
await slowType('#r-hum', '13.6');
await caption('207 kg menos. Hoy ese número lo anota el acopio a mano. Acá lo calcula el programa con la tabla pública.', 5000);
await caption(SIM ? 'Emitimos la boleta.' : 'Emitimos la boleta en Solana.', 1500);
await clickAndConfirm('#r-issue');
await tab('acopio');

// ── el productor
await tab('productor');
const prodWallet = await page.textContent('.wallet');
if (true) { await clickAndConfirm('[data-fund="productor"]'); await tab('productor'); }
await caption('El productor tiene su boleta con QR. Si necesita plata y no quiere vender barato, la endosa a un banco como garantía.', 4500);
await clickAndConfirm('[data-transfer]');
await tab('productor');
await caption('Endosada: ahora el tenedor es el banco.', 2500);

// ── el pago en dos pasos
await tab('acopio');
await caption('El acopio declara que pagó…', 1500);
await clickAndConfirm('[data-markpaid]');
await tab('banco');
const bankWallet = await page.textContent('.wallet');
if (true) { await clickAndConfirm('[data-fund="banco"]'); await tab('banco'); }
await caption('…pero la deuda no se borra hasta que el tenedor confirma. Si no le pagaron, la rechaza.', 3000);
await clickAndConfirm('[data-reject]');
await tab('banco');
await caption('La deuda sigue a la vista de todos. Ahora el acopio paga de verdad y el banco confirma.', 3000);
await tab('acopio');
await clickAndConfirm('[data-markpaid]');
await tab('banco');
await clickAndConfirm('[data-confirm]');
await tab('banco');

// ── verificar
const receipt = await page.getAttribute('[data-receipt]', 'data-receipt');
await tab('verificar');
await page.fill('#v-addr', receipt);
await page.click('#v-go');
await page.waitForSelector('#v-out .good', { timeout: 30000 });
await caption('Cualquiera la verifica sin cuenta: el productor, un banco, un juez. Y ve cuánto debe ese acopio frente a su capacidad.', 5500);
await page.mouse.wheel(0, 500);
await caption('El programa no deja que un acopio deba más grano del que le cabe.', 3500);

// ── cierre
await caption(SIM ? 'Programa propio en Anchor: compila en Solana Playground; el despliegue en devnet es el paso siguiente. Después: un acopio mediano de Santa Cruz y una cooperativa que preste contra boletas.' : 'Programa propio en Anchor, desplegado en Solana devnet. Siguiente paso: un acopio mediano de Santa Cruz y una cooperativa que preste contra boletas.', 6000);
await caption('Boleta · Dev3pack Global Hackathon 2026 · Santa Cruz, Bolivia', 3500);

await ctx.close();
await browser.close();

const webm = readdirSync(OUT).find((f) => f.endsWith('.webm'));
renameSync(join(OUT, webm), join(OUT, 'demo.webm'));
const mp4 = join(OUT, 'boleta-demo.mp4');
execFileSync('ffmpeg', ['-y', '-i', join(OUT, 'demo.webm'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'veryfast', mp4], { stdio: 'inherit' });
const dur = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString().trim();
console.log(`LISTO ${mp4} · ${Number(dur).toFixed(1)} s`);

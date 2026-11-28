// Genera el logo (1:1), el banner (3:1) y las capturas livianas (< 1 MB) para el formulario.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(import.meta.dirname, '..', 'web', 'public', 'submission');
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge' });

const logo = `<html><body style="margin:0;width:512px;height:512px;display:grid;place-items:center;background:#166534;font-family:Segoe UI,system-ui,sans-serif">
  <div style="text-align:center;color:#fff">
    <div style="font-size:300px;font-weight:800;line-height:1">B</div>
    <div style="font-size:44px;font-weight:700;letter-spacing:6px;margin-top:-10px">BOLETA</div>
  </div></body></html>`;

const banner = `<html><body style="margin:0;width:1500px;height:500px;background:linear-gradient(120deg,#14532d,#166534 55%,#a16207);font-family:Segoe UI,system-ui,sans-serif;color:#fff;display:flex;align-items:center;padding:0 90px;box-sizing:border-box">
  <div style="width:170px;height:170px;border-radius:34px;background:#fff;color:#166534;display:grid;place-items:center;font-size:120px;font-weight:800;flex:none">B</div>
  <div style="margin-left:60px">
    <div style="font-size:92px;font-weight:800;line-height:1">Boleta</div>
    <div style="font-size:40px;font-weight:600;margin-top:14px">Grain receipts nobody can erase</div>
    <div style="font-size:26px;opacity:.85;margin-top:18px">Santa Cruz, Bolivia · Solana · Dev3pack Global Hackathon 2026</div>
  </div></body></html>`;

for (const [name, html, w, h] of [['logo.png', logo, 512, 512], ['banner.png', banner, 1500, 500]]) {
  const p = await browser.newPage({ viewport: { width: w, height: h } });
  await p.setContent(html);
  await p.screenshot({ path: join(OUT, name) });
  await p.close();
}
await browser.close();

const CAP = join(import.meta.dirname, 'out', 'capturas');
for (const n of ['1-romaneo', '2-boleta-productor', '4-verificar']) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(CAP, `${n}.png`), '-vf', 'scale=1600:-1', '-q:v', '4', join(OUT, `${n}.jpg`)]);
}
console.log('listo', OUT);

// Saca las capturas para el formulario de entrega (1280x720) recorriendo el flujo en modo simulación.
// Uso: node capturas.mjs <url-de-la-app>
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const APP = process.argv[2];
const OUT = join(import.meta.dirname, 'out', 'capturas');
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge' });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })).newPage();
page.on('dialog', (d) => d.accept(d.defaultValue()));
const wait = (ms) => page.waitForTimeout(ms);
const tab = async (n) => { await page.click(`#tabs button[data-tab="${n}"]`); await wait(900); };
const ok = async (sel) => { await page.click(sel); await page.waitForSelector('#toast:not(.hidden)'); await wait(700); await page.evaluate(() => document.querySelector('#toast').classList.add('hidden')); };
const shot = async (name, y = 0) => { await page.evaluate((v) => window.scrollTo(0, v), y); await wait(300); await page.screenshot({ path: join(OUT, name) }); };

await page.goto(APP, { waitUntil: 'networkidle' });
await tab('acopio');
await ok('[data-fund="acopio"]');
await ok('#s-create');
await tab('acopio');
await page.fill('#r-hum', '13.6');
await page.fill('#r-imp', '1');
await page.dispatchEvent('#r-hum', 'input');
await shot('1-romaneo.png', 250);
await ok('#r-issue');
await page.fill('#r-hum', '14.5'); await page.dispatchEvent('#r-hum', 'input'); await page.fill('#r-plate', '1987-XRS');
await ok('#r-issue');
await tab('productor');
await ok('[data-fund="productor"]');
await shot('2-boleta-productor.png', 330);
await ok('[data-transfer]');
await tab('acopio');
await ok('[data-markpaid]');
await tab('banco');
await shot('3-pago-por-confirmar.png', 330);
const receipt = await page.getAttribute('[data-receipt]', 'data-receipt');
await tab('verificar');
await page.fill('#v-addr', receipt);
await page.click('#v-go');
await page.waitForSelector('#v-out .good');
await wait(500);
await shot('4-verificar.png', 280);
await browser.close();
console.log('capturas en', OUT);

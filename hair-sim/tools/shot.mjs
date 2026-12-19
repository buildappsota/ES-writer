// Dev tool: screenshot a page of the running dev server with headless Chromium (software GL).
// usage: [PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs] [BASE=http://localhost:8000/] node tools/shot.mjs "<path?query>" out.png [width] [height]
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const BASE = process.env.BASE || 'http://localhost:8000/';
const [url, out, w = '1280', h = '800'] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: +w, height: +h } });
const logs = [];
page.on('console', (m) => { if (!/GL Driver Message|GPU stall/.test(m.text())) logs.push(m.type() + ': ' + m.text()); });
page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message));
await page.goto(BASE + url);
try { await page.waitForFunction('window.__done===true', null, { timeout: 150000 }); } catch (e) { logs.push('TIMEOUT waiting for __done'); }
await page.screenshot({ path: out, fullPage: true });
console.log('ms', await page.evaluate('window.__ms'));
console.log(logs.slice(0, 20).join('\n'));
await browser.close();

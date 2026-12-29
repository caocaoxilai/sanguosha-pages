// v2 修复专项测试：连点只占一座 / 第二位客人正常加入 / 刷新重连回原座 / broker 探活切换
// 运行：node test/fix-test.mjs（fake-rtc + 本地 mini broker，VM 内真 WebRTC 受限）
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg' };
const relay = new Map();
function makeServer() {
  return createServer(async (req, res) => {
    if (req.url.startsWith('/relay/')) {
      const id = req.url.slice(7);
      if (req.method === 'POST') {
        let body = ''; req.on('data', c => body += c);
        req.on('end', () => { (relay.get(id) || relay.set(id, []).get(id)).push(body); res.end('ok'); });
      } else {
        const msgs = relay.get(id) || []; relay.set(id, []);
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(msgs));
      }
      return;
    }
    try {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/, '')));
      res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404); res.end('nf'); }
  });
}
const { attachMiniBroker } = await import('./mini-broker.mjs');
const server = makeServer(); attachMiniBroker(server);
const emptyBroker = makeServer(); attachMiniBroker(emptyBroker); // 无房主的 broker，测探活切换
await new Promise(r => server.listen(0, '127.0.0.1', r));
await new Promise(r => emptyBroker.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const brokerUrl = 'ws://127.0.0.1:' + server.address().port + '/mqtt';
const emptyUrl = 'ws://127.0.0.1:' + emptyBroker.address().port + '/mqtt';
console.log('static', base, 'broker', brokerUrl, 'emptyBroker', emptyUrl);

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const mk = async (brokers) => {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.addInitScript((bs) => { window.__AI_DELAY_MS = 120; window.__SG_BROKERS = bs; window.__SG_ICE = []; }, brokers);
  await page.addInitScript({ path: join(ROOT, 'test', 'fake-rtc.js') });
  await page.goto(base);
  return page;
};
const assert = (c, msg) => { if (!c) throw new Error('ASSERT: ' + msg); console.log('ok -', msg); };

// 房主开 5 人间
const host = await mk([brokerUrl]);
await host.fill('#name', '房主');
await host.click('.sizebtn[data-size="5"]');
await host.click('#create');
await host.waitForFunction(() => window.S && S.code, null, { timeout: 20000 });
const code = await host.evaluate(() => S.code);
assert(/^\d{6}$/.test(code), '房主建房 ' + code);
const hostBroker = await host.evaluate(() => SgTransport.broker);
assert(hostBroker === brokerUrl, '房主 broker 已声明 ' + hostBroker);

// 客人1：连点加入 10 次，只占一座
const guest = await mk([brokerUrl]);
await guest.fill('#name', '朋友');
await guest.fill('#joincode', code);
await guest.evaluate(() => { for (let i = 0; i < 10; i++) document.querySelector('#join').click(); });
await guest.waitForFunction(() => window.S && S.code, null, { timeout: 30000 });
assert(await guest.evaluate(() => S.you) === 1, '客人1 座位 1');
await host.waitForTimeout(3000); // 给重复 join 机会暴露
assert(await host.evaluate(() => S.seats.length) === 2, '连点10次房主仍只有2座（不占多座）');
assert(await guest.evaluate(() => !!localStorage.getItem('sg_cid')), '客人持久 cid 已存');

// 客人2：broker 列表首选是空 broker，应探活后切到房主 broker 加入
const guest2 = await mk([emptyUrl, brokerUrl]);
await guest2.fill('#name', '朋友2');
await guest2.fill('#joincode', code);
await guest2.click('#join');
await guest2.waitForFunction(() => window.S && S.code, null, { timeout: 30000 });
assert(await guest2.evaluate(() => S.you) === 2, '客人2 经 broker 切换加入，座位 2');
assert(await guest2.evaluate(() => SgTransport.broker) === brokerUrl, '客人2 已对齐房主 broker');
await host.waitForFunction(() => S.seats.length === 3, null, { timeout: 10000 });
assert(true, '房主共 3 座');

// 客人1 刷新页面：凭持久 cid/token 重连回原座，不新增座位
await guest.reload();
await guest.waitForFunction(() => window.S && S.code, null, { timeout: 30000 });
assert(await guest.evaluate(() => S.you) === 1, '客人1 刷新后回原座 1');
await host.waitForTimeout(2000);
assert(await host.evaluate(() => S.seats.length) === 3, '重连后房主仍 3 座');

// 错房间号：明确报错且按钮恢复可重试
const guest3 = await mk([brokerUrl]);
await guest3.fill('#name', '路人');
await guest3.fill('#joincode', code === '000000' ? '111111' : '000000');
await guest3.click('#join');
await guest3.waitForFunction(() => {
  const b = document.querySelector('#join');
  return !b.disabled && b.textContent.includes('加入房间') &&
    document.querySelector('#toast').textContent.length > 0;
}, null, { timeout: 30000 });
const toast3 = await guest3.evaluate(() => document.querySelector('#toast').textContent);
console.log('wrong-code toast:', toast3);
assert(/找不到|房主/.test(toast3), '错房间号有明确提示且按钮恢复');

await browser.close();
server.close(); emptyBroker.close();
console.log('FIX TEST PASS');

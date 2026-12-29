// v4 中继兜底测试：客人 DataChannel 永不打开（模拟移动网络 NAT），
// 应自动切 MQTT 中继加入、开局、选将推进、连点不占多座。输出建连耗时。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg' };
const relay = new Map();
const server = createServer(async (req, res) => {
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
const { attachMiniBroker } = await import('./mini-broker.mjs');
attachMiniBroker(server);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const brokerUrl = 'ws://127.0.0.1:' + server.address().port + '/mqtt';
console.log('static', base, 'broker', brokerUrl);

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const mk = async (noDc) => {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.addInitScript((o) => {
    window.__AI_DELAY_MS = 120; window.__SG_BROKERS = o.brokers; window.__SG_ICE = [];
    window.__SG_NO_DC = o.noDc; window.__SG_RELAY_MS = 1500; // 测试加速切中继（生产 7000）
  }, { brokers: [brokerUrl], noDc });
  await page.addInitScript({ path: join(ROOT, 'test', 'fake-rtc.js') });
  await page.goto(base);
  return page;
};
const assert = (c, msg) => { if (!c) throw new Error('ASSERT: ' + msg); console.log('ok -', msg); };

const t0 = Date.now();
const host = await mk(false);
await host.fill('#name', '房主');
await host.click('.sizebtn[data-size="5"]');
await host.click('#create');
await host.waitForFunction(() => window.S && S.code, null, { timeout: 20000 });
const code = await host.evaluate(() => S.code);
console.log('host create ms:', Date.now() - t0, 'code', code);

// 客人：DataChannel 永不打开，连点加入
const guest = await mk(true);
await guest.fill('#name', '朋友');
await guest.fill('#joincode', code);
const t1 = Date.now();
await guest.evaluate(() => { for (let i = 0; i < 10; i++) document.querySelector('#join').click(); });
await guest.waitForFunction(() => window.S && S.code, null, { timeout: 30000 });
console.log('guest relay join ms:', Date.now() - t1);
assert(await guest.evaluate(() => S.you) === 1, '中继客人座位 1');
assert(await guest.evaluate(() => SgTransport._guest.relayMode) === true, '客人已切中继模式');
assert(await guest.evaluate(() => !document.querySelector('#relaybadge').classList.contains('hidden')), '中继模式徽章显示');
await host.waitForTimeout(2500);
assert(await host.evaluate(() => S.seats.length) === 2, '连点10次房主仍只有2座');
assert(await host.evaluate(() => S.seats[1].connected) === true, '房主侧中继客人在线');

// 房主开局，AI 补位；客人经中继收到状态并推进选将
await host.click('#start');
await host.waitForFunction(() => S.started && S.seats.length === 5, null, { timeout: 10000 });
await guest.waitForFunction(() => S.started && S.game, null, { timeout: 15000 });
assert(true, '中继客人收到开局状态');
// 客人发聊天（经中继上行），房主应收到
await guest.evaluate(() => send({ type: 'chat', text: '中继测试' }));
await host.waitForFunction(() => document.body.textContent.includes('中继测试'), null, { timeout: 10000 });
assert(true, '中继上行消息房主收到');
// 对局推进到出牌阶段（选将超时/AI 托管），客人手牌可见、他人隐藏
await guest.waitForFunction(() => S.game && (S.game.phase === 'playing' || S.game.phase === 'over'), null, { timeout: 60000 });
const handOk = await guest.evaluate(() =>
  S.game.players[S.you].hand.length > 0 &&
  S.game.players.every((p, i) => i === S.you || !p.hand || p.hand.every(c => c.hidden || !c.name)));
assert(handOk, '中继模式手牌视图过滤正常');
const logLen = await guest.evaluate(() => (S.game.log || []).length);
console.log('guest log length:', logLen);
assert(logLen > 0, '中继客人日志同步');

await browser.close();
server.close();
console.log('RELAY TEST PASS');

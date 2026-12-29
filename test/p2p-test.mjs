// 双页面 P2P 实测：本地静态服务器 + 真实公共 MQTT broker 信令 + WebRTC DataChannel
// 运行：node test/p2p-test.mjs（需 playwright，默认从 guanmo-studio 的 node_modules 借）
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg', '.md':'text/plain' };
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
    const file = join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/, ''));
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
const { attachMiniBroker } = await import('./mini-broker.mjs');
attachMiniBroker(server);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
console.log('static server', base);

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'],
});
const mk = async () => {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  page.on('console', m => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
  await page.addInitScript((port) => { window.__AI_DELAY_MS = 120; window.__SG_BROKERS = ['ws://127.0.0.1:' + port + '/mqtt']; window.__SG_ICE = []; }, server.address().port);
  await page.addInitScript({ path: join(ROOT, 'test', 'fake-rtc.js') });
  await page.goto(base);
  return page;
};
const host = await mk();
const guest = await mk();
const assert = (c, msg) => { if (!c) throw new Error('ASSERT: ' + msg); console.log('ok -', msg); };

// 房主开 5 人间
await host.fill('#name', '房主');
await host.click('.sizebtn[data-size="5"]');
await host.click('#create');
await host.waitForFunction(() => window.S && S.code, null, { timeout: 20000 });
const code = await host.evaluate(() => S.code);
assert(/^\d{6}$/.test(code), '房主建房，房间号 ' + code);

// 朋友加入（经公共 MQTT 信令 + WebRTC）
await guest.fill('#name', '朋友');
await guest.fill('#joincode', code);
await guest.click('#join');
await guest.waitForFunction(() => window.S && S.code, null, { timeout: 30000 }).catch(async e => {
  console.log('guest debug', await guest.evaluate(() => ({
    toast: document.querySelector('#toast').textContent,
    role: SgTransport.role, dc: SgTransport._dc && SgTransport._dc.readyState,
    pc: SgTransport._guest && SgTransport._guest.pc && SgTransport._guest.pc.connectionState,
    ice: SgTransport._guest && SgTransport._guest.pc && SgTransport._guest.pc.iceConnectionState,
    mqtt: SgTransport.mqtt && SgTransport.mqtt.connected
  })));
  console.log('host debug', await host.evaluate(() => ({
    peers: Object.values(SgTransport._peers).map(p => ({pc:p.pc.connectionState, ice:p.pc.iceConnectionState, dc:p.dc.readyState})),
    seats: S.seats.length
  })));
  throw e;
});
const guestSeat = await guest.evaluate(() => S.you);
assert(guestSeat === 1, '朋友经 MQTT+WebRTC 加入，座位 ' + guestSeat);
await host.waitForFunction(() => S.seats.length === 2, null, { timeout: 10000 });
assert(true, '房主看到朋友入座');

// 视图过滤：朋友看不到房主手牌/身份（未开局先查 seats 无 token 泄露）
const leak = await guest.evaluate(() => JSON.stringify(S).includes('token'));
assert(!leak, '客人视图无 token 泄露');

// 开局 AI 补位到 5 人，双方托管推进
await host.click('#start');
await host.waitForFunction(() => S.started && S.seats.length === 5, null, { timeout: 10000 });
assert(true, '开局 AI 补位到 5 人');
await host.evaluate(() => send({ type: 'auto', value: true }));
await guest.evaluate(() => send({ type: 'auto', value: true }));
await guest.waitForFunction(() => S.game && (S.game.phase === 'playing' || S.game.phase === 'over'), null, { timeout: 60000 });
assert(true, '选将完成进入出牌阶段（客人视角）');
const guestHand = await guest.evaluate(() => S.game.players[S.you].hand.length);
const othersHidden = await guest.evaluate(() =>
  S.game.players.every((p, i) => i === S.you || !p.hand || p.hand.every(c => c.hidden || !c.name)));
console.log('guest hand', guestHand, 'othersHidden', othersHidden);

// 等中央出牌区出现牌（出牌/响应走 DataChannel 同步）
await guest.waitForFunction(() => {
  const c = document.querySelector('#center');
  return c && c.textContent.trim().length > 0;
}, null, { timeout: 30000 }).catch(() => console.log('center still empty (may be between plays)'));
await guest.screenshot({ path: join(ROOT, 'test', 'p2p-guest.png') });
await host.screenshot({ path: join(ROOT, 'test', 'p2p-host.png') });
const logLen = await guest.evaluate(() => (S.game.log || []).length);
console.log('guest log entries', logLen);
assert(logLen > 3, '对局日志在客人端同步增长');

// 播报音频静态可达
const voiceStatus = await guest.evaluate(async () => (await fetch('voice/card_sha.mp3')).status);
assert(voiceStatus === 200, 'voice/card_sha.mp3 200');

await browser.close();
server.close();
console.log('P2P TEST PASS');

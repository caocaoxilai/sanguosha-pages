// AI 速度三档测试：默认慢档 1200ms、正常 900ms、快 650ms；
// 选将与出牌步进都按档位，播报积压节流叠加有上限，大厅切换并记住选择。
// 运行：node test/ai-speed-test.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); console.log('ok -', m); };

// --- Node 侧：Room 调度间隔 ---
const { Room, AI_SPEED_MS } = await import(join(ROOT, 'js/room.js'));
assert(AI_SPEED_MS.slow === 1200 && AI_SPEED_MS.normal === 900 && AI_SPEED_MS.fast === 650,
  '三档间隔 慢1200/正常900/快650');
const room = new Room('123456', 5, '房主');
room.state.started = true;
const realSetTimeout = globalThis.setTimeout;
function measure(win, game) {
  globalThis.window = win;
  room.state.game = game;
  let ms = null;
  globalThis.setTimeout = (fn, t) => { ms = t; return { unref() {} }; };
  room.timer = null; room.schedule();
  globalThis.setTimeout = realSetTimeout;
  return ms;
}
const playGame = () => ({ phase: 'playing', pending: null, stage: 'draw', turnSeat: 0, players: [] });
const dDefault = measure({}, playGame());
assert(dDefault >= 1150 && dDefault <= 1250, '默认慢档 AI 间隔≈1200ms: ' + dDefault);
for (const [speed, want] of [['slow', 1200], ['normal', 900], ['fast', 650]]) {
  const d = measure({ __SG_AI_SPEED: speed, __SG_PACE_EXTRA_MS: 0 }, playGame());
  assert(Math.abs(d - want) <= 50, speed + ' 档 AI 间隔≈' + want + 'ms: ' + d);
}
const dStored = measure({ localStorage: { getItem: () => 'normal' } }, playGame());
assert(Math.abs(dStored - 900) <= 50, '无 window 档位时读 localStorage 记住的选择: ' + dStored);
const dBacklog = measure({ __SG_AI_SPEED: 'slow', __SG_PACE_EXTRA_MS: 99999 }, playGame());
assert(dBacklog <= 1200 + 1800 + 50, '慢档+积压节流总上限≈3000ms: ' + dBacklog);
// AI 选将同样按档位
room.state.seats.push({ name: 'AI', token: null, isAI: true, connected: true, auto: true, voice: false });
const selectGame = { phase: 'select', select: { picked: [null, null], options: [[], ['caocao']], deadline: Date.now() + 60000 } };
const dSelect = measure({ __SG_AI_SPEED: 'slow', __SG_PACE_EXTRA_MS: 0 }, selectGame);
assert(Math.abs(dSelect - 1200) <= 50, 'AI 选将慢档间隔≈1200ms: ' + dSelect);
delete globalThis.window;

// --- 浏览器侧：大厅三档按钮默认慢、切换记住 ---
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mp3': 'audio/mpeg', '.webp': 'image/webp' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/, '')));
    res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args: ['--no-sandbox'],
});
const page = await (await browser.newContext({ viewport: { width: 844, height: 390 } })).newPage();
page.on('pageerror', e => console.log('[pageerror]', e.message));
await page.goto(base);
assert(await page.evaluate(() => window.SG_VERSION) === '2027-01-02.26', '版本 2027-01-02.26');
const sel = () => page.evaluate(() => ({
  speed: window.__SG_AI_SPEED,
  stored: localStorage.getItem('sg_ai_speed'),
  lobbySel: document.querySelector('#lobby .speedbtn.sel')?.dataset.speed,
  roomSel: document.querySelector('#room .speedbtn.sel')?.dataset.speed,
}));
let st = await sel();
assert(st.speed === 'slow' && st.lobbySel === 'slow' && st.roomSel === 'slow', '默认慢档且大厅/等待房间同步: ' + JSON.stringify(st));
await page.click('#lobby .speedbtn[data-speed="normal"]');
st = await sel();
assert(st.speed === 'normal' && st.stored === 'normal' && st.lobbySel === 'normal' && st.roomSel === 'normal',
  '切正常档并记住: ' + JSON.stringify(st));
await page.reload();
st = await sel();
assert(st.speed === 'normal' && st.lobbySel === 'normal', '刷新后记住正常档: ' + JSON.stringify(st));
await page.click('#lobby .speedbtn[data-speed="fast"]');
st = await sel();
assert(st.speed === 'fast' && st.stored === 'fast', '切快档: ' + JSON.stringify(st));
await browser.close();
server.close();
console.log('ai-speed-test PASS');

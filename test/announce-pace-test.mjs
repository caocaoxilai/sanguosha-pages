// 播报同步测试：出牌即播报与中央展示同刻（慢速档不滞后）、顺序一致、
// 积压只跳非关键牌（杀/无懈/桃/乐不思蜀不丢）、AI 间隔随积压放慢、关播报恢复原速。
// 运行：node test/announce-pace-test.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); console.log('ok -', m); };

// --- Node 侧：Room AI 间隔随积压放慢 ---
const { Room } = await import(join(ROOT, 'js/room.js'));
const room = new Room('123456', 5, '房主');
room.state.started = true;
room.state.game = { phase:'playing', pending:null, stage:'draw', turnSeat:0, players:[] };
const realSetTimeout = globalThis.setTimeout;
function measureDelay(extra) {
  globalThis.window = { __SG_PACE_EXTRA_MS: extra, __SG_PACE_FORCE: 1 };
  let ms = null;
  globalThis.setTimeout = (fn, t) => { ms = t; return { unref(){} }; };
  room.timer = null; room.schedule();
  globalThis.setTimeout = realSetTimeout;
  return ms;
}
const d0 = measureDelay(0), d1 = measureDelay(900), d2 = measureDelay(99999);
assert(d0 >= 1150 && d0 <= 1250, '无积压默认慢档 AI 间隔≈1200ms: ' + d0);
assert(d1 >= d0 + 850, '积压 900 时 AI 间隔放慢: ' + d0 + ' -> ' + d1);
assert(d2 <= 1200 + 1800 + 50, 'AI 间隔放慢有上限 1800（总≈3000）: ' + d2);
delete globalThis.window;

// --- 浏览器侧：播报队列与中央展示队列对齐 ---
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg' };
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

// 桩 Audio：记录播放顺序，手动触发 onended 推进
const result = await page.evaluate(async () => {
  window.__played = [];
  window.__audios = [];
  window.Audio = class {
    constructor(src) { this.src = src; this.playbackRate = 1; window.__audios.push(this); }
    play() { window.__played.push(this.src); return Promise.resolve(); }
    pause() {}
  };
  ANN.on = true; ANN.queue = []; ANN.speaking = false; ANN.cache = {}; ANN.lastSeq = 0; ANN.prevStarted = true;
  STAGE.queue = []; STAGE.items = []; STAGE.seeded = true; STAGE.lastSeq = 0; STAGE.holdUntil = 0;
  // AI 连出：杀 无懈 南蛮 桃 过河拆桥 乐不思蜀（播报事件 seq 紧挨 show 事件之前，与引擎一致）
  const cards = ['sha', 'wuxie', 'nanman', 'tao', 'chai', 'lebusishu'];
  const events = [];
  cards.forEach((c, i) => {
    events.push({ seq: i * 2 + 1, kind: 'card', seat: 1, card: c });
    events.push({ seq: i * 2 + 2, kind: 'show', seat: 1, action: 'play', cards: [{ type: c, suit: 'spade', num: 7 }], targets: [0], targetNames: ['我'] });
  });
  S = { started: true, you: 0, game: { events, eventSeq: 12 } };
  const t0 = Date.now();
  ingestStageEvents(S.game);
  pumpStageQueue();
  const stageImmediate = STAGE.items.map(e => e.cards[0].type);
  processAnnounce();
  const firstDelay = ANN.lastStartAt - t0;
  const playedBeforeStage = window.__played.slice();
  const paceDuring = window.__SG_PACE_EXTRA_MS;
  const queuedAfterTrim = ANN.queue.map(q => q.card);
  // 逐张升牌 + 播完推进，记录展示顺序与播报顺序
  const stageOrder = [];
  for (let step = 0; step < 12; step++) {
    STAGE.holdUntil = 0;
    const before = STAGE.items.length;
    pumpStageQueue();
    if (STAGE.items.length > before) stageOrder.push(STAGE.items[STAGE.items.length - 1].cards[0].type);
    const a = ANN.audio;
    if (a && a.onended) a.onended();
    if (!STAGE.queue.length && !ANN.queue.length && !ANN.speaking) break;
  }
  const paceAfter = window.__SG_PACE_EXTRA_MS;
  ANN.on = false; updatePace();
  const paceOff = window.__SG_PACE_EXTRA_MS;
  return { playedBeforeStage, paceDuring, queuedAfterTrim, stageOrder, stageImmediate, firstDelay,
           played: window.__played, paceAfter, paceOff,
           rates: window.__audios.map(a => a.playbackRate) };
});
assert(result.playedBeforeStage.length === 1, '出牌即播报：第一张当刻开口 ' + result.playedBeforeStage);
assert(result.firstDelay < 300, '慢速档出牌到播报开始延迟<300ms: ' + result.firstDelay);
assert(JSON.stringify(result.stageImmediate) === JSON.stringify(['sha','wuxie','nanman','tao','chai','lebusishu']),
  '中央展示即时升牌不排队滞后: ' + result.stageImmediate.join(','));
assert(result.paceDuring > 0, '积压时 AI 节流 extra>0: ' + result.paceDuring);
for (const k of ['sha', 'wuxie', 'tao', 'lebusishu'])
  assert(result.queuedAfterTrim.includes(k)||result.playedBeforeStage.join().includes(k), '积压不丢关键牌 ' + k + ' 队列=' + result.queuedAfterTrim.join(','));
assert(!result.queuedAfterTrim.includes('nanman') && !result.queuedAfterTrim.includes('chai'),
  '积压只跳非关键牌（南蛮/过河拆桥）');
assert(result.stageOrder.length === 0, '展示队列无残留积压');
const playedCards = result.played.map(s => s.replace('voice/card_', '').replace('.mp3', ''));
assert(JSON.stringify(playedCards) === JSON.stringify(['sha','wuxie','tao','lebusishu']),
  '播报顺序与展示一致且关键牌全播: ' + playedCards.join(','));
assert(result.paceAfter === 0, '队列排空后节流归零: ' + result.paceAfter);
assert(result.paceOff === 0, '关播报 AI 恢复所选档位速度 extra=0');
await browser.close();
server.close();
console.log('announce-pace-test PASS');

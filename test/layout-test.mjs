// 牌桌间距验收：5/6/7/8 人 × 800x360 / 640x288 横屏，座位/自己卡无重叠、手牌不贴边、牌堆计数可见
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg', '.webp':'image/webp', '.png':'image/png' };
const server = createServer(async (req, res) => {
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
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'],
});
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); console.log('ok -', m); };
for (const vp of [{ width: 800, height: 360 }, { width: 640, height: 288 }]) {
  for (const size of [5, 6, 7, 8]) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    page.on('pageerror', e => console.log('[pageerror]', e.message));
    await page.addInitScript((port) => { window.__AI_DELAY_MS = 120; window.__SG_BROKERS = ['ws://127.0.0.1:' + port + '/mqtt']; window.__SG_ICE = []; }, server.address().port);
    await page.addInitScript({ path: join(ROOT, 'test', 'fake-rtc.js') });
    await page.goto(base);
    await page.fill('#name', '房主');
    await page.click('.sizebtn[data-size="' + size + '"]');
    await page.click('#create');
    await page.waitForFunction(() => window.S && S.code, null, { timeout: 20000 });
    await page.click('#start');
    await page.waitForFunction(() => S.started, null, { timeout: 10000 });
    await page.evaluate(() => send({ type: 'auto', value: true }));
    await page.waitForFunction(() => S.game && S.game.phase === 'playing', null, { timeout: 60000 });
    await page.waitForTimeout(2500);
    const info = await page.evaluate(() => {
      const rect = el => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const seats = [...document.querySelectorAll('.pl')].map(el => ({ seat: el.dataset.seat, self: el.classList.contains('selfseat'), ...rect(el) }));
      const overlaps = [];
      for (let i = 0; i < seats.length; i++) for (let j = i + 1; j < seats.length; j++) {
        const a = seats[i], b = seats[j];
        const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l), oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        if (ox > 2 && oy > 2) overlaps.push(a.seat + 'x' + b.seat + ':' + Math.round(ox) + 'x' + Math.round(oy));
      }
      const handCards = [...document.querySelectorAll('#hand .pcard')].map(rect);
      const piles = document.querySelector('#piles');
      const pr = rect(piles);
      return {
        seats: seats.length, overlaps,
        selfInBottom: !!document.querySelector('#selfslot .selfseat'),
        handBottomGap: handCards.length ? Math.round(innerHeight - Math.max(...handCards.map(c => c.b))) : null,
        handTopGap: handCards.length ? Math.round(Math.min(...handCards.map(c => c.t)) - rect(document.querySelector('#bottombar')).t) : null,
        pilesText: piles.textContent, pilesVisible: getComputedStyle(piles).display !== 'none' && pr.w > 0,
        poolOpen: !document.querySelector('#poolwrap').classList.contains('hidden'),
        pilesInTable: pr.t >= rect(document.querySelector('#table')).t && pr.b <= rect(document.querySelector('#table')).b + 1,
      };
    });
    console.log(vp.width + 'x' + vp.height, size + '人', JSON.stringify(info));
    assert(info.seats === size, size + '人座位齐');
    assert(info.overlaps.length === 0, size + '人座位/自己卡无重叠 ' + info.overlaps.join(','));
    assert(info.selfInBottom, '自己卡在底栏');
    if (info.handBottomGap != null) assert(info.handBottomGap >= 4, '手牌底部留边 ' + info.handBottomGap + 'px');
    assert((info.poolOpen || (info.pilesVisible && info.pilesInTable)) && info.pilesText.includes('牌堆'), '牌堆计数完整可见(五谷时让位牌池)');
    await page.screenshot({ path: join(ROOT, 'test', 'layout-' + size + 'p-' + vp.width + '.png') });
    await ctx.close();
  }
}
await browser.close(); server.close();
console.log('LAYOUT TEST PASS');

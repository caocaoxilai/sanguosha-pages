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
        wr: (() => { const w=document.querySelector('#warreport'); if(!w||w.classList.contains('hidden'))return null;
          const r=rect(w), tb=rect(document.querySelector('#table'));
          const before=w.classList.contains('open'); w.click(); const opened=w.classList.contains('open'); w.click();
          return {l:Math.round(r.l-tb.l),t:Math.round(r.t-tb.t),opened,toggledBack:w.classList.contains('open')===before}; })(),
        pilesBelowWr: (() => { const w=document.querySelector('#warreport'); if(!w||w.classList.contains('hidden'))return null;
          return Math.round(pr.t-rect(w).b); })(),
        avatarOverlaps: (() => { const avs=[...document.querySelectorAll('.pl:not(.selfseat) .genavatar')].map(rect); const o=[];
          for(let i=0;i<avs.length;i++)for(let j=i+1;j<avs.length;j++){const a=avs[i],b=avs[j];
            const ox=Math.min(a.r,b.r)-Math.max(a.l,b.l),oy=Math.min(a.b,b.b)-Math.max(a.t,b.t);
            if(ox>2&&oy>2)o.push(i+'x'+j+':'+Math.round(ox)+'x'+Math.round(oy));} return o; })(),
        hpVertical: (() => { const seats=[...document.querySelectorAll('.pl')]; let ok=0,total=0;const bad=[];
          for(const el of seats){const dots=[...el.querySelectorAll('.hpdot')]; if(dots.length<2)continue; total++;
            const rs=dots.map(rect); const vert=rs.every((r,i)=>i===0||r.t>=rs[i-1].b-3);
            const av=el.querySelector('.genavatar'), hb=el.querySelector('.hpbox');
            const left=av&&hb&&rect(hb).r<=rect(av).l+2;
            if(vert&&left)ok++;else bad.push(el.dataset.seat+':v'+vert+' hb'+Math.round(rect(hb).r)+' av'+Math.round(rect(av).l));} return {ok,total,bad}; })(),
        selClip: (() => { const c=document.querySelector('#hand .pcard'); if(!c)return null;
          c.classList.add('sel'); const r=rect(c), hb=rect(document.querySelector('#bottombar'));
          const v=Math.round(r.t-hb.t); c.classList.remove('sel'); return v; })(),
        pilesInTable: pr.t >= rect(document.querySelector('#table')).t && pr.b <= rect(document.querySelector('#table')).b + 1,
      };
    });
    console.log(vp.width + 'x' + vp.height, size + '人', JSON.stringify(info));
    assert(info.seats === size, size + '人座位齐');
    assert(info.overlaps.length === 0, size + '人座位/自己卡无重叠 ' + info.overlaps.join(','));
    assert(info.selfInBottom, '自己卡在底栏');
    if (info.handBottomGap != null) assert(info.handBottomGap >= 4, '手牌底部留边 ' + info.handBottomGap + 'px');
    assert((info.poolOpen || (info.pilesVisible && info.pilesInTable)) && info.pilesText.includes('牌堆'), '牌堆计数完整可见(五谷时让位牌池)');
    if (info.wr) assert(info.wr.l<=12 && info.wr.t<=12 && info.wr.opened && info.wr.toggledBack, '战报左上角可点开收起 '+JSON.stringify(info.wr));
    if (info.pilesBelowWr!=null && !info.poolOpen) assert(info.pilesBelowWr>=-2 && info.pilesBelowWr<=14, '牌堆在战报正下方 gap='+info.pilesBelowWr);
    assert(info.avatarOverlaps.length===0, size+'人武将图无重叠 '+info.avatarOverlaps.join(','));
    assert(info.hpVertical.total>0 && info.hpVertical.ok===info.hpVertical.total, size+'人竖排体力点在图左侧 '+JSON.stringify(info.hpVertical));
    if (info.selClip!=null) assert(info.selClip>=-1, '选中手牌顶部不被裁切 offset='+info.selClip);
    await page.screenshot({ path: join(ROOT, 'test', 'layout-' + size + 'p-' + vp.width + '.png') });
    await ctx.close();
  }
}
await browser.close(); server.close();
console.log('LAYOUT TEST PASS');

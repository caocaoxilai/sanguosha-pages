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
const assert=(c,m)=>{if(!c)throw new Error('ASSERT: '+m);console.log('ok -',m)};
for(const size of [5,8]){
  const page=await mk();
  await page.fill('#name','房主');
  await page.click('.sizebtn[data-size="'+size+'"]');
  await page.click('#create');
  await page.waitForFunction(()=>window.S&&S.code,null,{timeout:20000});
  await page.click('#start');
  await page.waitForFunction(()=>S.started,null,{timeout:10000});
  await page.evaluate(()=>send({type:'auto',value:true}));
  await page.waitForFunction(()=>S.game&&S.game.phase==='playing',null,{timeout:60000});
  await page.waitForTimeout(3500);
  const info=await page.evaluate(()=>({
    seats:document.querySelectorAll('.pl').length,
    genImgs:document.querySelectorAll('.pl .genavatar img').length,
    handImgs:document.querySelectorAll('#hand .cardimg').length,
    hand:document.querySelectorAll('#hand .pcard').length,
    piles:document.querySelector('#piles').textContent,
    war:document.querySelector('#warreport').textContent.slice(0,40),
    warVisible:!document.querySelector('#warreport').classList.contains('hidden'),
    roleq:document.querySelectorAll('.roleq').length,
    broken:[...document.images].filter(i=>i.complete&&i.naturalWidth===0).map(i=>i.src),
  }));
  console.log(size+'人',JSON.stringify(info));
  assert(info.seats===size,size+'人座位齐');
  assert(info.genImgs>=size-2,size+'人武将立绘图 '+info.genImgs);
  assert(info.piles.includes('牌堆')&&info.piles.includes('弃牌'),'牌堆弃牌堆显示');
  assert(info.warVisible,'战报小窗可见');
  assert(info.roleq===size,'身份标记齐');
  assert(info.broken.length===0,'无破图 '+info.broken.join(','));
  await page.screenshot({path:join(ROOT,'test','ui-'+size+'p.png')});
  await page.close();
}
await browser.close();server.close();
console.log('UI TEST PASS');

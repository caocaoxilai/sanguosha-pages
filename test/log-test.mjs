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
const page=await mk();
await page.fill('#name','房主');
await page.click('.sizebtn[data-size="5"]');
await page.click('#create');
await page.waitForFunction(()=>window.S&&S.code,null,{timeout:20000});
await page.click('#start');
await page.waitForFunction(()=>S.started,null,{timeout:10000});
assert(await page.evaluate(()=>window.SG_VERSION)==='2027-01-02.25','版本 2027-01-02.25');
await page.click('#logbtn');
assert(await page.evaluate(()=>!document.querySelector('#logwrap').classList.contains('hidden')),'日志打开');
const box=await page.evaluate(()=>{const r=document.querySelector('#logclose').getBoundingClientRect();const w=document.querySelector('#logwrap').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,wx:w.x,wy:w.y}});
console.log('logclose box',JSON.stringify(box));
assert(box.w>=40&&box.h>=40,'× 大点击区');
assert(box.x-box.wx<20&&box.y-box.wy<20,'× 在左上角');
await page.click('#logclose');
assert(await page.evaluate(()=>document.querySelector('#logwrap').classList.contains('hidden')),'点×关闭日志');
assert(await page.evaluate(()=>!!(window.S&&S.code&&S.started)),'关日志不退房');
await page.click('#logbtn');
assert(await page.evaluate(()=>!document.querySelector('#logwrap').classList.contains('hidden')),'日志再打开');
await page.mouse.click(820,200);
await page.waitForTimeout(300);
assert(await page.evaluate(()=>document.querySelector('#logwrap').classList.contains('hidden')),'点抽屉外关闭');
assert(await page.evaluate(()=>!!(window.S&&S.code&&S.started)),'点外关闭不退房');
assert(await page.evaluate(()=>!!document.querySelector('#leave')),'离开房间按钮保留');
await browser.close();server.close();
console.log('LOG TEST PASS');

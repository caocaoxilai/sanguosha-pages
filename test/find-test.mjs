// v5 找房测试：房主挂所有 broker、客人探测顺序不利+死 broker、错号才报没有房间、旧版本提示刷新
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg' };
const relay = new Map();
const mkServer = () => createServer(async (req, res) => {
  if (req.url.startsWith('/relay/')) {
    const id = req.url.slice(7);
    if (req.method === 'POST') { let b=''; req.on('data',c=>b+=c); req.on('end',()=>{ (relay.get(id)||relay.set(id,[]).get(id)).push(b); res.end('ok'); }); }
    else { const m = relay.get(id)||[]; relay.set(id,[]); res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify(m)); }
    return;
  }
  try { let p = decodeURIComponent(new URL(req.url,'http://x').pathname); if (p==='/') p='/index.html';
    const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/,'')));
    res.writeHead(200,{'content-type':MIME[extname(p)]||'application/octet-stream'}); res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
const { attachMiniBroker } = await import('./mini-broker.mjs');
const serverA = mkServer(); attachMiniBroker(serverA);
const serverB = mkServer(); attachMiniBroker(serverB);
await new Promise(r=>serverA.listen(0,'127.0.0.1',r));
await new Promise(r=>serverB.listen(0,'127.0.0.1',r));
const base = `http://127.0.0.1:${serverA.address().port}/`;
const brokerA = 'ws://127.0.0.1:'+serverA.address().port+'/mqtt';
const brokerB = 'ws://127.0.0.1:'+serverB.address().port+'/mqtt';
const dead = 'ws://127.0.0.1:9/mqtt';
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || (process.env.HOME+'/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), args:['--no-sandbox'] });
const mk = async (brokers, presenceMs) => {
  const ctx = await browser.newContext({ viewport:{width:844,height:390} });
  const page = await ctx.newPage();
  page.on('pageerror', e=>console.log('[pageerror]',e.message));
  await page.addInitScript((o)=>{ window.__AI_DELAY_MS=120; window.__SG_BROKERS=o.brokers; window.__SG_ICE=[]; window.__SG_PRESENCE_MS=o.presenceMs; }, {brokers, presenceMs});
  await page.addInitScript({ path: join(ROOT,'test','fake-rtc.js') });
  await page.goto(base);
  return page;
};
const assert=(c,m)=>{ if(!c) throw new Error('ASSERT: '+m); console.log('ok -',m); };

const host = await mk([brokerA, brokerB], 15000);
await host.fill('#name','房主');
await host.click('.sizebtn[data-size="5"]');
await host.click('#create');
await host.waitForFunction(()=>window.S && S.code, null, {timeout:20000});
const code = await host.evaluate(()=>S.code);
assert(await host.evaluate(()=>SgTransport._mqtts.length)===2, '房主挂上两个 broker');

// 客人：死 broker 打头 + 顺序反转，仍应找到房
const guest = await mk([dead, brokerB, brokerA], 15000);
await guest.fill('#name','朋友');
await guest.fill('#joincode', code);
await guest.click('#join');
await guest.waitForFunction(()=>window.S && S.code, null, {timeout:30000});
assert(await guest.evaluate(()=>S.you)===1, '客人不利顺序仍加入座位1');

// 错房间号：等满找房窗口才报没有这个房间（测试窗口 4 秒）
const guest2 = await mk([brokerA], 4000);
await guest2.fill('#name','路人');
await guest2.fill('#joincode','000000');
const t0 = Date.now();
await guest2.click('#join');
await guest2.waitForFunction(()=>document.body.innerText.includes('没有这个房间'), null, {timeout:20000});
assert(Date.now()-t0 >= 3500, '错号等满窗口才报没有房间 ('+(Date.now()-t0)+'ms)');

// 旧版本 presence：提示刷新
await guest2.evaluate(async (b)=>{
  const c = new SgMqtt(); await c.connect(b,{clientId:'oldver1'});
  c.publish('sgs1/111111/presence', JSON.stringify({online:true, v:'2026-12-29.4'}), true);
}, brokerA);
await guest2.fill('#joincode','111111');
await guest2.click('#join');
await guest2.waitForFunction(()=>document.body.innerText.includes('版本不一致'), null, {timeout:20000});
assert(true, '旧版本 presence 提示刷新');

await browser.close(); serverA.close(); serverB.close();
console.log('FIND TEST PASS');

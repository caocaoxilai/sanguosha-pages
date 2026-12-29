// v3 测试：语音 ontrack 绑定+音量0.8+静音同步 / 铁索连环锁链连线出现与消失
// 运行：node test/v3-test.mjs（fake-rtc + 本地 mini broker）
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
    if (req.method === 'POST') { let b=''; req.on('data',c=>b+=c); req.on('end',()=>{ (relay.get(id)||relay.set(id,[]).get(id)).push(b); res.end('ok'); }); }
    else { const m = relay.get(id)||[]; relay.set(id,[]); res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify(m)); }
    return;
  }
  try {
    let p = decodeURIComponent(new URL(req.url,'http://x').pathname); if (p==='/') p='/index.html';
    const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/,'')));
    res.writeHead(200,{'content-type':MIME[extname(p)]||'application/octet-stream'}); res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
const { attachMiniBroker } = await import('./mini-broker.mjs');
attachMiniBroker(server);
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base = `http://127.0.0.1:${server.address().port}/`;
const brokerUrl = 'ws://127.0.0.1:'+server.address().port+'/mqtt';
let chromium;
try { ({chromium} = await import('playwright')); }
catch { ({chromium} = await import(process.env.HOME+'/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME+'/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required'],
});
const mk = async () => {
  const ctx = await browser.newContext({ viewport:{width:844,height:390} });
  const page = await ctx.newPage();
  page.on('pageerror', e=>console.log('[pageerror]',e.message));
  await page.addInitScript((b)=>{ window.__AI_DELAY_MS=60000; window.__SG_BROKERS=[b]; window.__SG_ICE=[]; }, brokerUrl);
  await page.addInitScript({ path: join(ROOT,'test','fake-rtc.js') });
  await page.goto(base); return page;
};
const assert=(c,m)=>{ if(!c) throw new Error('ASSERT: '+m); console.log('ok -',m); };
const host = await mk(), guest = await mk();
await host.fill('#name','房主'); await host.click('.sizebtn[data-size="5"]'); await host.click('#create');
await host.waitForFunction(()=>window.S&&S.code,null,{timeout:20000});
const code = await host.evaluate(()=>S.code);
await guest.fill('#name','朋友'); await guest.fill('#joincode',code); await guest.click('#join');
await guest.waitForFunction(()=>window.S&&S.code,null,{timeout:30000});
assert(true,'双人进房 '+code);
assert(await host.evaluate(()=>window.SG_VERSION)==='2026-12-30.18','版本 2026-12-30.18');

// 语音：房主先开麦（fake mic），客人后加入只听；断言双方 ontrack 音频绑定+音量0.8
await host.evaluate(()=>{ document.querySelector('#voicebar').classList.remove('hidden'); });
await host.click('#micbtn');
await host.waitForFunction(()=>V.joined&&V.micOn,null,{timeout:10000});
await guest.evaluate(()=>{ document.querySelector('#voicebar').classList.remove('hidden'); });
await guest.click('#listenbtn');
await guest.waitForFunction(()=>V.joined,null,{timeout:10000});
await host.waitForFunction(()=>V.peers[1]&&V.peers[1].audio,null,{timeout:15000});
assert(true,'房主侧客人音轨已绑定 audio（ontrack）');
await guest.waitForFunction(()=>V.peers[0]&&V.peers[0].audio,null,{timeout:15000});
assert(true,'客人侧房主音轨已绑定 audio');
assert(await host.evaluate(()=>V.peers[1].audio.volume)===0.8,'房主远端音量 0.8（降20%）');
assert(await guest.evaluate(()=>V.peers[0].audio.volume)===0.8,'客人远端音量 0.8');
// 全部静音同步 + 取消静音重试播放
await host.click('#muteallbtn');
assert(await host.evaluate(()=>V.peers[1].audio.muted)===true,'全部静音同步到远端 audio');
await host.click('#muteallbtn');
assert(await host.evaluate(()=>V.peers[1].audio.muted)===false,'取消全部静音同步');
// 手势解锁入口存在
assert(await host.evaluate(()=>typeof voiceArmUnlock==='function'&&typeof voicePlayAll==='function'),'手势重试解锁函数就绪');

// 开局后铁索连环锁链连线：注入 chained 状态渲染断言（引擎 chained 字段已有）
await host.click('#start');
await host.waitForFunction(()=>S.started&&S.game,null,{timeout:10000});
await host.evaluate(()=>{ S.game.players[1].chained=true; S.game.players[2].chained=true; render(); });
await host.waitForFunction(()=>document.querySelectorAll('#chainlayer .chainline').length===1,null,{timeout:5000});
assert(true,'两人横置出现 1 条锁链连线');
assert(await host.evaluate(()=>document.querySelector('#chainlayer').textContent.includes('⛓')),'连线带锁链图标');
assert(await host.evaluate(()=>getComputedStyle(document.querySelector('#chainlayer')).pointerEvents)==='none','锁链层不挡操作');
await host.screenshot({ path: join(ROOT,'test','v3-chain.png') });
// 三人横置 -> 3 条（闭环）
await host.evaluate(()=>{ S.game.players[3].chained=true; render(); });
await host.waitForFunction(()=>document.querySelectorAll('#chainlayer .chainline').length===3,null,{timeout:5000});
assert(true,'三人横置 3 条锁链连线');
// 解除连环 -> 连线消失
await host.evaluate(()=>{ S.game.players.forEach(p=>p.chained=false); render(); });
await host.waitForFunction(()=>document.querySelectorAll('#chainlayer .chainline').length===0,null,{timeout:5000});
assert(true,'解除连环后连线消失');
// resize 重算不报错
await host.setViewportSize({width:915,height:412});
await host.evaluate(()=>{ S.game.players[0].chained=true; S.game.players[4].chained=true; render(); });
await host.waitForFunction(()=>document.querySelectorAll('#chainlayer .chainline').length===1,null,{timeout:5000});
assert(true,'resize 后连线重算正常（含自己座位）');

await browser.close(); server.close();
console.log('V3 TEST PASS');

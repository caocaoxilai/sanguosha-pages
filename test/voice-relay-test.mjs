// v6 语音测试：本地流不回放 / 静音所有人只影响自己 / 房主先开麦客人后加入互听绑定 / 客人间 mesh
// 运行：node test/voice-test.mjs（fake-rtc + 本地 mini broker，真机麦克风/NAT 测不了）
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
const host = await mk(), g1 = await mk(), g2 = await mk();
await host.fill('#name','房主'); await host.click('.sizebtn[data-size="5"]'); await host.click('#create');
await host.waitForFunction(()=>window.S&&S.code,null,{timeout:20000});
const code = await host.evaluate(()=>S.code);
for (const [p,n] of [[g1,'朋友1'],[g2,'朋友2']]) {
  await p.fill('#name',n); await p.fill('#joincode',code); await p.click('#join');
  await p.waitForFunction(()=>window.S&&S.code,null,{timeout:30000});
}
assert(true,'三人进房 '+code);
assert(await host.evaluate(()=>window.SG_VERSION)==='2027-01-02.27','版本 2027-01-02.27');

// 房主先开麦，客人后开麦加入
for (const p of [host,g1,g2]) {
  await p.evaluate(()=>{ document.querySelector('#voicebar').classList.remove('hidden'); });
  await p.click('#micbtn');
  await p.waitForFunction(()=>V.joined&&V.micOn,null,{timeout:10000});
}
// mesh 全互联：每人都有另外两人的 peer + audio 绑定
for (const [p,seats,label] of [[host,[1,2],'房主'],[g1,[0,2],'朋友1'],[g2,[0,1],'朋友2']]) {
  await p.waitForFunction((ss)=>ss.every(s=>V.peers[s]&&V.peers[s].audio&&V.peers[s].audio.srcObject),seats,{timeout:20000});
  assert(true,label+' 已绑定另外两人远端音频（mesh 互听）');
}
// 本地流不回放：任何 audio 元素的 srcObject 都不是自己的麦克风流
for (const [p,label] of [[host,'房主'],[g1,'朋友1'],[g2,'朋友2']]) {
  const echo = await p.evaluate(()=>Object.values(V.peers).some(peer=>peer.audio&&peer.audio.srcObject===V.stream));
  assert(!echo,label+' 本地麦克风流未被回放（无耳返）');
  const guard = await p.evaluate(()=>voiceIsLocalStream(V.stream,V.stream.getAudioTracks()[0]));
  assert(guard,label+' 本地流守卫识别自己的流');
}
// 房主静音所有人：只 mute 房主本地播放，不关任何人麦、不影响客人互听
await host.click('#muteallbtn');
assert(await host.evaluate(()=>Object.values(V.peers).every(peer=>peer.audio.muted)),'房主本地远端音频已静音');
assert(await g1.evaluate(()=>V.stream.getAudioTracks().every(t=>t.enabled)),'朋友1 麦克风未被房主关掉');
assert(await g2.evaluate(()=>V.stream.getAudioTracks().every(t=>t.enabled)),'朋友2 麦克风未被房主关掉');
assert(await g1.evaluate(()=>Object.values(V.peers).every(peer=>!peer.audio.muted)),'朋友1 播放未被房主静音（互听不受影响）');
assert(await host.evaluate(()=>V.stream.getAudioTracks().every(t=>t.enabled)),'房主自己的麦仍开着（说话别人能听见）');
await host.click('#muteallbtn');
assert(await host.evaluate(()=>Object.values(V.peers).every(peer=>!peer.audio.muted)),'房主恢复听所有人');
// 音量 0.8
assert(await host.evaluate(()=>Object.values(V.peers).every(peer=>peer.audio.volume===0.8)),'远端音量 0.8');
// 闭麦只关自己 track，播放不受影响
await g1.click('#micbtn');
assert(await g1.evaluate(()=>!V.micOn&&V.stream.getAudioTracks().every(t=>!t.enabled)),'朋友1 闭麦只关自己');
assert(await g1.evaluate(()=>Object.values(V.peers).every(peer=>!peer.audio.muted)),'朋友1 闭麦后仍能听别人');


// 中继语音兜底：强制开启后音频帧经 MQTT broker 到达其他人，收帧计数增长
for (const p of [host,g1,g2]) { await p.bringToFront(); await p.evaluate(()=>{
  // 用振荡器模拟说话声（假麦克风静音时 Chrome 会停掉音频回调）
  const dest=V.ctx.createMediaStreamDestination();
  const osc=V.ctx.createOscillator();osc.frequency.value=440;
  const g=V.ctx.createGain();g.gain.value=0.3;osc.connect(g);g.connect(dest);osc.start();window._osc=osc;window._dest=dest;
  V.stream=dest.stream;V.micOn=true;
  voiceRelayMaybe(true);V.relayHang=Date.now()+60000;}); await p.waitForFunction(()=>V.relayTx>3,null,{timeout:15000}); }
await host.waitForFunction(()=>V.relayRx>0,null,{timeout:15000});
await g1.waitForFunction(()=>V.relayRx>0,null,{timeout:15000});
assert(true,'中继语音帧经 broker 到达房主与客人');
console.log('host relay state',await host.evaluate(()=>({on:V.relayOn,tx:V.relayTx,rx:V.relayRx,mic:V.micOn,joined:V.joined,node:!!V.relayNode,ctx:V.ctx&&V.ctx.state,hang:V.relayHang-Date.now(),cb:V._relayCb,err:V._relayErr})));
await host.waitForFunction(()=>V.relayTx>5&&V.relayRx>5,null,{timeout:15000});
const tx=await host.evaluate(()=>V.relayTx);
assert(tx>0,'房主中继发帧 '+tx);
// 自己不听自己：房主收到的帧来自客人（seq 去重后仍增长即可），本地流不回放已在上面断言
// 诊断面板：展开后有每位连接状态
await host.evaluate(()=>{document.querySelector('#voicediag').open=true});
await host.waitForFunction(()=>document.querySelector('#voicediagbody').textContent.includes('座位1'),null,{timeout:10000});
assert(true,'语音诊断面板显示连接状态');
const diag=await host.evaluate(()=>document.querySelector('#voicediagbody').textContent);
console.log(diag);
await browser.close(); server.close();
console.log('VOICE RELAY TEST PASS');

// 竖版验收：5/6/7/8人 × 390x844 / 360x740 竖屏，座位不重叠、自己右下、手牌左下、无横屏提示
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg', '.webp':'image/webp', '.png':'image/png' };
const server = createServer(async (req, res) => {
  try { let p = decodeURIComponent(new URL(req.url,'http://x').pathname); if(p==='/')p='/index.html';
    const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/,'')));
    res.writeHead(200,{'content-type':MIME[extname(p)]||'application/octet-stream'}); res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
const { attachMiniBroker } = await import('./mini-broker.mjs'); attachMiniBroker(server);
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}/`;
let chromium; try{({chromium}=await import('playwright'));}
catch{({chromium}=await import(process.env.HOME+'/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs'));}
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||(process.env.HOME+'/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
 args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--no-sandbox','--disable-features=WebRtcHideLocalIpsWithMdns','--allow-loopback-in-peer-connection']});
const assert=(c,m)=>{if(!c)throw new Error('ASSERT: '+m);console.log('ok -',m);};
for(const vp of [{width:390,height:844},{width:360,height:740}]){
 for(const size of [5,6,7,8]){
  const ctx=await browser.newContext({viewport:vp,isMobile:true,hasTouch:true});
  const page=await ctx.newPage(); page.on('pageerror',e=>console.log('[pageerror]',e.message));
  await page.addInitScript(port=>{window.__AI_DELAY_MS=120;window.__SG_BROKERS=['ws://127.0.0.1:'+port+'/mqtt'];window.__SG_ICE=[];},server.address().port);
  await page.addInitScript({path:join(ROOT,'test','fake-rtc.js')});
  await page.goto(base); await page.fill('#name','房主');
  await page.click('.sizebtn[data-size="'+size+'"]'); await page.click('#create');
  await page.waitForFunction(()=>window.S&&S.code,null,{timeout:20000});
  await page.click('#start'); await page.waitForFunction(()=>S.started,null,{timeout:10000});
  await page.evaluate(()=>send({type:'auto',value:true}));
  await page.waitForFunction(()=>S.game&&S.game.phase==='playing',null,{timeout:60000});
  await page.waitForTimeout(2500);
  await page.waitForFunction(()=>!document.querySelector('#stage').classList.contains('hidden')&&document.querySelector('#stagemain').getBoundingClientRect().width>0,null,{timeout:15000}).catch(()=>{});
  const pre=await page.evaluate(()=>{
    const r=el=>{const x=el.getBoundingClientRect();return{l:x.left,t:x.top,r:x.right,b:x.bottom};};
    const tb=document.querySelector('#turnbanner'),cap=document.querySelector('#stagecap'),table=document.querySelector('#table');
    return{tb:r(tb),cap:r(cap),table:r(table),tbHidden:tb.classList.contains('hidden'),tbText:tb.textContent};
  });
  console.log(vp.width+'x'+vp.height,size+'人回合条',JSON.stringify(pre));
  assert(pre.tbHidden||pre.tb.b<=pre.table.b+1,'回合条完整落在桌内不被挡 '+JSON.stringify(pre.tb)+' tableB='+pre.table.b);
  assert(pre.cap.b<=pre.table.b+1,'说明条完整落在桌内');
  const info=await page.evaluate(()=>{
    const me=S.game.players[S.you];me.equip={weapon:{type:'fangtian',suit:'diamond',num:12},armor:{type:'bagua',suit:'spade',num:2},plus:{type:'dilu',suit:'club',num:5}};render();
    const rect=el=>{const r=el.getBoundingClientRect();return{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};};
    const seats=[...document.querySelectorAll('.pl')].map(el=>({seat:el.dataset.seat,self:el.classList.contains('selfseat'),...rect(el)}));
    const ov=[];for(let i=0;i<seats.length;i++)for(let j=i+1;j<seats.length;j++){const a=seats[i],b=seats[j];
      const ox=Math.min(a.r,b.r)-Math.max(a.l,b.l),oy=Math.min(a.b,b.b)-Math.max(a.t,b.t);
      if(ox>2&&oy>2)ov.push(a.seat+'x'+b.seat+':'+Math.round(ox)+'x'+Math.round(oy));}
    const self=seats.find(s=>s.self), hand=[...document.querySelectorAll('#hand .pcard')].map(rect);
    const stage=rect(document.querySelector('#stage'));
    const center=rect(document.querySelector('#center'));
    const handBox=rect(document.querySelector('#hand'));
    const overlap=(a,b)=>Math.min(a.r,b.r)-Math.max(a.l,b.l)>4&&Math.min(a.b,b.b)-Math.max(a.t,b.t)>4;
    const fly=(()=>{const main=document.querySelector('#stagemain');const av=document.querySelector('.pl:not(.selfseat) .genavatar');
      if(!main||!av||typeof seatFlyVars!=='function')return null;main.classList.remove('flyin');main.removeAttribute('style');void main.offsetWidth;
      const vars=seatFlyVars(+av.closest('.pl').dataset.seat,S.game,main);
      const m=/--dx:(-?\d+)px;--dy:(-?\d+)px/.exec(vars);const mr=main.getBoundingClientRect(),ar=av.getBoundingClientRect();
      return m?{dx:+m[1],dy:+m[2],wantDx:Math.round((ar.left+ar.width/2)-(mr.left+mr.width/2)),wantDy:Math.round((ar.top+ar.height/2)-(mr.top+mr.height/2))}:null;})();
    const stageOv=seats.filter(s=>!s.self).filter(s=>Math.min(s.r,stage.r)-Math.max(s.l,stage.l)>4&&Math.min(s.b,stage.b)-Math.max(s.t,stage.t)>4).map(s=>s.seat);
    return{seats:seats.length,ov,stageOv,center,fly,
      centerSeatOv:seats.filter(s=>overlap(s,center)).map(s=>s.seat),
      centerHandOv:overlap(handBox,center),
      centerXY:[(center.l+center.r)/2/innerWidth,(center.t+center.b)/2/innerHeight],
      mainXY:(()=>{const m=rect(document.querySelector('#stagemain'));return[(m.l+m.r)/2/innerWidth,(m.t+m.b)/2/innerHeight];})(),
      recentXY:(()=>{const e=document.querySelector('#stagerecent');if(!e||!e.children.length)return null;const m=rect(e);return[(m.l+m.r)/2/innerWidth,(m.t+m.b)/2/innerHeight];})(),
      mainSeatOv:seats.filter(s=>overlap(s,rect(document.querySelector('#stagemain')))).map(s=>s.seat),
      bannerDisp:getComputedStyle(document.querySelector('#banner')).display,
      topOverflow:document.querySelector('#topbar').scrollWidth>document.querySelector('#topbar').clientWidth+1,
      autoRect:rect(document.querySelector('#autobtn')),autoText:document.querySelector('#autobtn').textContent,
      seq:(()=>{const e=document.querySelector('#selfequip');const m=rect(e);
        return{xy:[(m.l+m.r)/2/innerWidth,(m.t+m.b)/2/innerHeight],text:e.textContent,
          items:e.querySelectorAll('.seqitem').length,lp:[...e.querySelectorAll('.seqitem')].map(x=>x.dataset.lp),
          ovSeat:seats.filter(s=>overlap(s,m)).map(s=>s.seat),ovHand:overlap(handBox,m),
          ovCap:overlap(rect(document.querySelector('#stagecapwrap')),m)};})(),
      rotate:getComputedStyle(document.querySelector('#rotateTip')).display,
      selfRight:!!self&&self.l>innerWidth*0.55,selfBottom:!!self&&self.b>innerHeight-30,
      handLeft:hand.length?rect(document.querySelector('#hand')).r<=(self?self.l+2:innerWidth):null,
      handN:hand.length,ver:window.SG_VERSION,
      dims:[innerWidth,innerHeight,Math.round(document.querySelector('#table').getBoundingClientRect().height),Math.round(document.querySelector('#bottombar').getBoundingClientRect().height),self&&Math.round(self.l)],out:seats.filter(s=>s.l<-4||s.r>innerWidth+4||s.t<30).map(s=>s.seat)};
  });
  console.log(vp.width+'x'+vp.height,size+'人',JSON.stringify(info));
  assert(info.seats===size,size+'人座位齐');
  assert(info.ov.length===0,size+'人竖版座位无重叠 '+info.ov.join(','));
  assert(info.rotate==='none','竖版无横屏提示');
  assert(info.selfRight&&info.selfBottom,'自己右下大卡');
  assert(info.handLeft!==false,'手牌在自己卡左侧');
  assert(info.out.length===0,'座位不出屏 '+info.out.join(','));
  assert(Math.abs(info.mainXY[0]-0.53)<0.04&&Math.abs(info.mainXY[1]-0.45)<0.04,'当前牌在屏幕中心 '+info.mainXY.map(v=>v.toFixed(2)).join(','));
  assert(info.mainSeatOv.length===0,'当前牌不遮座位 '+info.mainSeatOv.join(','));
  if(info.recentXY)assert(info.recentXY[0]>0.6&&info.recentXY[1]>0.52&&info.recentXY[1]<0.78,'近期小牌仍在右下 '+info.recentXY.map(v=>v.toFixed(2)).join(','));
  assert(info.centerSeatOv.length===0,'小牌区不遮座位 '+info.centerSeatOv.join(','));
  assert(!info.centerHandOv,'小牌区不遮手牌');
  assert(info.center.r<=vp.width+2&&info.center.l>=0,'小牌区不出屏');
  assert(info.fly&&Math.abs(info.fly.dx-info.fly.wantDx)<=1&&Math.abs(info.fly.dy-info.fly.wantDy)<=1,'飞牌从头像飞向屏幕中心 '+JSON.stringify(info.fly));
  assert(info.bannerDisp==='none','竖版顶栏无等待文字');
  assert(!info.topOverflow&&info.autoRect.r<=vp.width&&info.autoRect.l>=0&&info.autoText.includes('托管'),'托管显示全顶栏不溢出 '+JSON.stringify(info.autoRect));
  assert(info.seq.items===3&&info.seq.text.includes('方天画戟')&&info.seq.text.includes('八卦阵')&&info.seq.text.includes('的卢'),'自己装备图标+全名 '+info.seq.text);
  assert(info.seq.lp.every(x=>x.startsWith('card:')),'装备长按看用途 '+info.seq.lp.join(','));
  assert(info.seq.xy[0]>0.62&&info.seq.xy[1]>0.62&&info.seq.xy[1]<0.79,'装备栏在自己大卡上方 '+info.seq.xy.map(v=>v.toFixed(2)).join(','));
  assert(info.seq.ovSeat.length===0&&!info.seq.ovHand&&!info.seq.ovCap,'装备栏不遮座位手牌说明 '+info.seq.ovSeat.join(','));
  const poolInfo=await page.evaluate(()=>{
    document.body.classList.add('poolopen');
    document.querySelector('#stage').classList.add('hidden');
    const pw=document.querySelector('#poolwrap');pw.classList.remove('hidden');
    document.querySelector('#poollabel').textContent='五谷丰登：等待 曹操·AI 选牌';
    document.querySelector('#pool').innerHTML=Array.from({length:5},()=>renderCardFace({type:'sha',suit:'spade',num:9},'pool','')).join('');
    const r=el=>{const x=el.getBoundingClientRect();return{l:x.left,t:x.top,r:x.right,b:x.bottom};};
    const pool=r(document.querySelector('#pool')),table=r(document.querySelector('#table'));
    const seats=[...document.querySelectorAll('.pl:not(.selfseat)')].map(r);
    const ov=(a,b)=>Math.min(a.r,b.r)-Math.max(a.l,b.l)>4&&Math.min(a.b,b.b)-Math.max(a.t,b.t)>4;
    const out={pool,tableB:table.b,warDisp:getComputedStyle(document.querySelector('#warreport')).display,
      pilesDisp:getComputedStyle(document.querySelector('#piles')).display,
      seatOv:seats.filter(s=>ov(s,pool)).length};
    return out;
  });
  console.log(vp.width+'x'+vp.height,size+'人五谷池',JSON.stringify(poolInfo));
  assert(poolInfo.pool.b<=poolInfo.tableB-20,'五谷选牌池上移离开桌底 '+JSON.stringify(poolInfo.pool));
  assert(poolInfo.warDisp==='none'&&poolInfo.pilesDisp==='none','选牌时战报牌堆让位不遮池');
  assert(poolInfo.seatOv===0,'五谷池不遮座位');
  if(size===8&&vp.width===390)await page.screenshot({path:join(ROOT,'test','portrait-pool-8p.png')});
  await page.evaluate(()=>{render();});
  await page.waitForTimeout(300);
  await page.screenshot({path:join(ROOT,'test','portrait-'+size+'p-'+vp.width+'.png')});
  await ctx.close();
 }
}
await browser.close();server.close();console.log('PORTRAIT TEST PASS');

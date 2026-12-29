// 出牌选择测试：杀/铁索连环选牌计数、点目标、确认出牌；桃无目标不受影响
// 运行：node test/play-select-test.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mp3':'audio/mpeg' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url,'http://x').pathname); if (p==='/') p='/index.html';
    const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/ ,'')));
    res.writeHead(200,{'content-type':MIME[extname(p)]||'application/octet-stream'}); res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base = `http://127.0.0.1:${server.address().port}/`;
let chromium;
try { ({chromium} = await import('playwright')); }
catch { ({chromium} = await import(process.env.HOME+'/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME+'/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args:['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport:{width:844,height:390} });
const page = await ctx.newPage();
page.on('pageerror', e=>console.log('[pageerror]',e.message));
await page.goto(base);
const assert=(c,m)=>{ if(!c) throw new Error('ASSERT: '+m); console.log('ok -',m); };
assert(await page.evaluate(()=>window.SG_VERSION)==='2026-12-29.10','版本 2026-12-29.10');

// 注入确定性对局状态：自己回合，手牌 杀/铁索连环/桃
await page.evaluate(() => {
  window.__sent = [];
  SgTransport.send = (o) => window.__sent.push(o);
  const mkP = (seat,name,extra={}) => Object.assign({
    seat, name, generalName:'测试将'+seat, kingdom:'shu', hp:4, maxHp:4, alive:true,
    handCount:3, equip:{}, judge:[], skills:[], chained:false, isAI:seat>1,
  }, extra);
  S = { started:true, size:5, code:'123456', you:0, host:0,
    seats:[0,1,2,3,4].map(i=>({seat:i,name:'玩家'+i,connected:true,auto:false})),
    game:{ phase:'playing', turnSeat:0, pending:null, round:1, deckCount:130, log:[], mySkills:[], events:[], eventSeq:0,
      players:[ mkP(0,'我',{hand:[
        {id:1,type:'sha',suit:'diamond',num:9},
        {id:2,type:'tiesuo',suit:'spade',num:11},
        {id:3,type:'tao',suit:'heart',num:3},
      ], roleName:'反贼'}),
        mkP(1,'朋友'), mkP(2,'AI甲'), mkP(3,'AI乙'), mkP(4,'AI丙') ] } };
  render();
});
const btnText = () => page.evaluate(() => [...document.querySelectorAll('#actions button')].map(b=>({t:b.textContent,d:b.disabled})));
const clickBtn = async (sub) => page.evaluate((s) => {
  const b=[...document.querySelectorAll('#actions button')].find(x=>x.textContent.includes(s));
  if(!b) throw new Error('no button '+s); b.click();
}, sub);

// --- 杀：选牌 -> 使用 -> 计数 1/1 -> 点目标 -> 1/1 可确认 -> 出牌 ---
await page.click('[data-card="1"]');
await clickBtn('使用【杀】');
let bs = await btnText();
assert(bs.some(b=>b.t.includes('牌 1/1')&&b.t.includes('目标 0/1')&&b.d), '杀确认显示 牌1/1 目标0/1 且未选目标时禁用: '+JSON.stringify(bs));
await page.click('.pl[data-seat="1"]');
bs = await btnText();
assert(bs.some(b=>b.t.includes('牌 1/1')&&b.t.includes('目标 1/1')&&!b.d), '点目标后 目标1/1 确认可点');
assert(await page.evaluate(()=>document.querySelector('.pl[data-seat="1"]').classList.contains('targetsel')), '目标座位高亮 targetsel');
await clickBtn('确认');
let sent = await page.evaluate(()=>window.__sent);
assert(sent.length===1 && sent[0].action.type==='play' && sent[0].action.as==='sha' && sent[0].action.target===1, '杀成功发出 play 动作 target=1');

// --- 铁索连环：选两目标确认 ---
await page.evaluate(()=>{ window.__sent=[]; render(); });
await page.click('[data-card="2"]');
await clickBtn('使用【铁索连环】');
bs = await btnText();
assert(bs.some(b=>b.t.includes('牌 1/1')&&b.t.includes('目标 0/0-2')&&!b.d), '铁索 0 目标可确认（重铸）: '+JSON.stringify(bs));
await page.click('.pl[data-seat="1"]');
await page.click('.pl[data-seat="2"]');
bs = await btnText();
assert(bs.some(b=>b.t.includes('目标 2/0-2')&&!b.d), '铁索选两目标 2/0-2 可确认');
await clickBtn('确认');
sent = await page.evaluate(()=>window.__sent);
assert(sent.length===1 && sent[0].action.as==='tiesuo' && JSON.stringify(sent[0].action.targets)==='[1,2]', '铁索成功发出 targets=[1,2]');

// --- 桃：无目标直接使用不受影响 ---
await page.evaluate(()=>{ window.__sent=[]; render(); });
await page.click('[data-card="3"]');
await clickBtn('使用【桃】');
sent = await page.evaluate(()=>window.__sent);
assert(sent.length===1 && sent[0].action.as==='tao', '桃直接使用正常');

await browser.close(); server.close();
console.log('PLAY SELECT TEST PASS');

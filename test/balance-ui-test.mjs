// 平衡/隐藏身份/UI 专项：AI 不读未公开身份、目标分散、标题 v1.2、手牌/倒计时环 CSS
import { createGame, aiAction, pumpAll } from '../js/engine.js';
import { readFileSync } from 'node:fs';
const assert=(c,m)=>{if(!c)throw new Error('ASSERT: '+m);console.log('ok -',m)};
let cid=5000;const card=(type,suit='spade',num=7)=>({id:++cid,type,suit,num});
function mk(roles){
  const st=createGame(roles.map((_,i)=>({name:'P'+i,isAI:true})));
  st.phase='playing';st.select=null;st.stage='play';st.pending=null;st.stack=[];st.events=[];st.log=[];st.winner=null;
  st.shaCount=0;st.jiuUsed=false;st.jiuBoost=0;
  st.turnFlags={skipPlay:false,skipDraw:false,skipJudge:false,skipDiscard:false,drawMod:0,luoyi:false};
  st.players.forEach((p,i)=>{p.role=roles[i];p.general='caoren';p.kingdom='wei';p.hp=p.maxHp=4;
    p.hand=[];p.judge=[];p.alive=true;p.equip={weapon:null,armor:null,plus:null,minus:null};
    p.revealed=roles[i]==='lord';p.used={};p.flags={};p.huashen=[];p.huashenSkill=null;
    p.gainedSkills=[];p.chained=false;p.flipped=false;});
  st.turnSeat=0;return st;
}
// 1. 隐藏身份不可见：交换两名未公开玩家的真实身份（无公开行为差异），忠臣 AI 决策不变
{
  const mkAct=roles=>{
    const st=mk(roles);
    st.events.push({kind:'show',seat:2,action:'play',cards:[card('sha')],targets:[0]}); // P2 打过主公（公开行为）
    st.turnSeat=1;st.players[1].hand=[card('sha')];st.players[1].equip.weapon=card('fangtian');
    const a=aiAction(st,1);return a.type+':'+a.target;
  };
  const a1=mkAct(['lord','loyal','rebel','rebel','spy','rebel']);
  const a2=mkAct(['lord','loyal','spy','loyal','rebel','rebel']); // P2 真实身份换成内奸，公开行为相同
  assert(a1===a2,'交换未公开真实身份不改变AI决策（只看公开行为）: '+a1+' vs '+a2);
  assert(a1.endsWith(':2'),'忠臣按公开行为打打过主公者');
}
// 2. 源码审计：AI 段不直接读他人 role（只许 aiPublicRole/自己 role）
{
  const src=readFileSync(new URL('../js/engine.js',import.meta.url),'utf8');
  const ai=src.slice(src.indexOf('function aiPublicRole'));
  const bad=ai.split('\n').filter(l=>/\bt\.role\b|\.players\[[^\]]+\]\.role|P\(st,[^)]+\)\.role/.test(l)
    &&!/aiPublicRole|阵亡已亮明/.test(l));
  assert(bad.length===0,'AI代码无他人隐藏role直读: '+bad.join(' | '));
}
// 3. 全AI批量能打完（平衡冒烟）
for(const n of [5,6,7,8]){
  let done=0;
  for(let g=0;g<12;g++){
    const st=createGame(Array.from({length:n},(_,i)=>({name:'P'+i,isAI:true})));
    pumpAll(st,()=>true,30000);
    if(st.phase==='over')done++;
  }
  assert(done>=11,`${n}人全AI ${done}/12 打完`);
}
// 4. UI：标题 v1.2、大手牌、选中上移、倒计时环、紧凑图标
{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert(html.includes('<title>三国对决·联机版（阿来自制）v1.2</title>'),'页面标题带 v1.2');
  assert(html.includes('<h1>三国对决·联机版（阿来自制）v1.2</h1>'),'大厅标题带 v1.2');
  assert(/#hand \.pcard\{width:76px;height:100px/.test(html),'手牌加大');
  assert(/#hand \.pcard\.sel\{transform:translateY\(-26px\)/.test(html),'选中牌上移明显');
  assert(html.includes('cdring-fg')&&html.includes('data-cd-ring'),'响应倒计时环贴自己头像');
  assert(html.includes("cardName(c.type).slice(0,kind==='judge'?2:1)"),'装备/判定紧凑图标');
  assert(/#actiondock\{bottom:4px\}/.test(html),'确认按钮贴近手牌上方');
}
console.log('balance-ui-test PASS');

// 豪华版三国杀引擎：标准25+风火林山32将（57将）+ 标准108+军争52=160张牌
// 服务端权威、状态全 JSON 可序列化（Durable Object 休眠后可恢复）。
// 粉丝复刻：技能/牌面说明为自述转述，不用官方原文/原画/Logo。不含神将。
import { GENERALS, CARD_NAME, CARD_DESC, WEAPON_RANGE, ARMORS, PLUS_HORSES, MINUS_HORSES, TRICKS, DELAYED, DECK_LIST, generalPower } from './data.js';
export { GENERALS, CARD_NAME, CARD_DESC, WEAPON_RANGE, TRICKS };
export const ROLE_DIST = { 5:[1,1,2,1], 6:[1,1,3,1], 7:[1,2,3,1], 8:[1,2,4,1] };
export const ROLE_NAME = { lord:'主公', loyal:'忠臣', rebel:'反贼', spy:'内奸' };
export const KINGDOM_NAME = { wei:'魏', shu:'蜀', wu:'吴', qun:'群' };
const FEMALE = new Set(['zhenji','huangyueying','daqiao','sunshangxiang','diaochan','xiaoqiao','zhurong','caiwenji']);
const BASIC = ['sha','huosha','leisha','shan','tao','jiu'];
const isShaType = t => t==='sha'||t==='huosha'||t==='leisha';
export const isRed = c => c.suit==='heart'||c.suit==='diamond';
const isBlack = c => !isRed(c);
function shuffle(a,rng=Math.random){for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
export function buildDeck(rng=Math.random){
  return shuffle(DECK_LIST.map((c,i)=>({id:i+1,type:c.type,suit:c.suit,num:c.num})),rng);
}
export const genById = id => GENERALS.find(g=>g.id===id);
export const genOf = p => genById(p.general) || {name:'未选将',skills:[],hp:4,kingdom:'qun'};
export const genName = p => genOf(p).name;
const P=(st,seat)=>st.players[seat];
const aliveSeats=st=>st.players.filter(p=>p.alive).map(p=>p.seat);
const err=e=>({ok:false,error:e});
function log(st,s){st.log.push(s);if(st.log.length>400)st.log.splice(0,st.log.length-400)}
function emit(st,kind,seat,card,text){
  const p=seat!=null?st.players[seat]:null;
  st.events.push({seq:++st.eventSeq,kind,seat:seat??null,name:p?p.name:null,
    general:p?genName(p):null,card:card||null,text:text||null});
  if(st.events.length>1200)st.events.splice(0,st.events.length-1200);
}
// 中央出牌区展示事件：只含公开信息。暗牌（被顺/拆/反馈拿走的手牌、仁德交出的牌等）
// 以 {hidden:true} 占位，不带牌名/花色/点数/id，任何客户端都拿不到暗信息。
function pubCard(c,asType){return c?{id:c.id,type:asType||c.type,suit:c.suit,num:c.num}:null}
function showCards(st,seat,cards,opts={}){
  const p=seat!=null?st.players[seat]:null;
  const targets=opts.targets||[];
  st.events.push({seq:++st.eventSeq,kind:'show',seat:seat??null,
    name:p?p.name:null,general:p?genName(p):null,
    action:opts.action||'play',label:opts.label||null,
    cards:(cards||[]).filter(Boolean).map(c=>opts.hidden?{hidden:true}:pubCard(c,opts.asType)),
    targets,targetNames:targets.map(t=>st.players[t]?st.players[t].name:''),
    text:opts.text||null});
  if(st.events.length>1200)st.events.splice(0,st.events.length-1200);
}
// 伤害/回血飘字事件：amount 负=伤害，正=回复
function fxEvent(st,seat,amount,nature){
  if(!amount)return;
  st.events.push({seq:++st.eventSeq,kind:'fx',seat,amount,nature:nature||'normal'});
  if(st.events.length>1200)st.events.splice(0,st.events.length-1200);
}
export function announceText(ev){
  if(!ev)return '';
  if(ev.kind==='card')return CARD_NAME[ev.card]||ev.card;
  if(ev.kind==='dying')return '濒死求桃';
  if(ev.kind==='death')return '阵亡';
  if(ev.kind==='win')return ev.text||'';
  return '';
}
// 技能持有：本将技能 + 化身所选技能 + 觉醒获得技能；断肠后失去全部技能
export function hasSkill(st,seat,skillId){
  const p=P(st,seat); if(!p||p.flags.duanchang)return false;
  if(genOf(p).skills.some(s=>s.id===skillId))return true;
  if(p.huashenSkill===skillId)return true;
  if((p.gainedSkills||[]).includes(skillId))return true;
  return false;
}
function lordSeat(st){return st.players.findIndex(p=>p.role==='lord')}
function lordSkillActive(st,seat,skillId){ // 主公技：本人是主公且有此技能
  return P(st,seat).role==='lord' && hasSkill(st,seat,skillId);
}

// ---------- 建局 / 选将 ----------
export function createGame(players,rng=Math.random,opts={}){
  const n=players.length;
  const [nl,nlo,nr,ns]=ROLE_DIST[n];
  const roles=shuffle([...Array(nl).fill('lord'),...Array(nlo).fill('loyal'),
    ...Array(nr).fill('rebel'),...Array(ns).fill('spy')],rng);
  const deck=buildDeck(rng);
  const ps=players.map((p,i)=>({
    seat:i,name:p.name,isAI:!!p.isAI,role:roles[i],general:null,kingdom:null,
    hp:4,maxHp:4,hand:[],equip:{weapon:null,armor:null,plus:null,minus:null},
    judge:[],alive:true,revealed:roles[i]==='lord',chained:false,flipped:false,
    huashen:[],huashenSkill:null,buqu:[],tian:[],gainedSkills:[],used:{},flags:{},stats:{dmg:0,kills:0,heal:0},
  }));
  const st={size:n,players:ps,deck,discard:[],log:[],events:[],eventSeq:0,
    phase:'select',turnSeat:roles.indexOf('lord'),stage:'select',pending:null,stack:[],
    winner:null,round:1,turnCount:0,shaCount:0,jiuBoost:0,jiuUsed:false,
    extraTurns:[],select:null,rngSeed:null,aiLevel:['easy','normal','hard'].includes(opts.aiLevel)?opts.aiLevel:'normal'};
  // 选将：主公先选（候选含随机5将），其余在主公选定后各5选1（不重复）
  const pool=shuffle(GENERALS.map(g=>g.id),rng);
  st.select={pool,options:{},picked:{},lordDone:false,deadline:Date.now()+45000};
  const lord=st.turnSeat;
  st.select.options[lord]=pool.splice(0,5);
  log(st,`游戏开始，${n} 人局。主公是 ${ps[lord].name}，请主公先选将。`);
  return st;
}
function assignGeneral(st,seat,gid){
  const p=P(st,seat),g=genById(gid);
  p.general=gid;p.kingdom=g.kingdom;
  p.maxHp=g.hp+(p.role==='lord'?1:0);p.hp=p.maxHp;
  st.select.picked[seat]=gid;
  if(p.role==='lord'){p.revealed=true;log(st,`主公选将【${g.name}】。`)}
}
function finishSelectIfReady(st){
  const sel=st.select;
  if(!sel.lordDone)return false;
  if(Object.keys(sel.picked).length<st.size)return false;
  // 左慈化身：从未登场武将中抽2张
  for(const p of st.players){
    if(p.general==='zuoci'){
      const rest=shuffle(GENERALS.map(g=>g.id).filter(id=>!st.players.some(x=>x.general===id)));
      p.huashen=rest.splice(0,2);
      const skills=p.huashen.flatMap(id=>genById(id).skills.map(s=>s.id));
      p.huashenSkill=skills[0]||null;
      log(st,`${p.name}（左慈）获得化身【${p.huashen.map(id=>genById(id).name).join('、')}】。`);
    }
    drawCards(st,p.seat,4);
  }
  st.phase='playing';st.stage='begin';st.select=null;
  log(st,'选将完成，对局开始。');
  beginTurn(st,st.turnSeat);
  return true;
}
function doSelect(st,seat,gid){
  const sel=st.select;if(!sel)return err('不在选将阶段');
  if(sel.picked[seat])return err('已选将');
  const opts=sel.options[seat];
  if(!opts||!opts.length)return err('还没轮到你选将');
  if(gid&&!opts.includes(gid))return err('不在候选武将中');
  assignGeneral(st,seat,gid||opts[0]);
  if(seat===st.turnSeat&&!sel.lordDone){
    sel.lordDone=true;sel.deadline=Date.now()+45000;
    for(const p of st.players){
      if(p.seat===seat)continue;
      sel.options[p.seat]=sel.pool.splice(0,5);
    }
    log(st,'其余玩家选将。');
  }
  finishSelectIfReady(st);
  return {ok:true};
}

// ---------- 基础工具 ----------
function drawCards(st,seat,n){
  const p=P(st,seat);let got=0;
  for(let i=0;i<n;i++){
    if(!st.deck.length){st.deck=shuffle(st.discard.splice(0));log(st,'牌堆洗牌。')}
    if(st.deck.length){p.hand.push(st.deck.pop());got++}
  }
  return got;
}
function removeHandCard(st,seat,cardId){
  const p=P(st,seat),i=p.hand.findIndex(c=>c.id===cardId);
  if(i<0)return null;
  const [c]=p.hand.splice(i,1);
  onLoseHand(st,seat);
  return c;
}
function onLoseHand(st,seat){ // 连营 / 枭姬（失去装备时另行触发）/ 屯田（失去牌时判定）
  const p=P(st,seat);
  if(p.alive&&hasSkill(st,seat,'lianying')&&p.hand.length===0){
    drawCards(st,seat,1);log(st,`${p.name}（陆逊）连营摸一张牌。`);
  }
}
function allCardsOf(p){
  return [...p.hand,...Object.values(p.equip).filter(Boolean),...p.judge];
}
function equipSlot(type){
  if(WEAPON_RANGE[type])return 'weapon';
  if(ARMORS.includes(type))return 'armor';
  if(PLUS_HORSES.includes(type))return 'plus';
  if(MINUS_HORSES.includes(type))return 'minus';
  return null;
}
function loseEquip(st,seat,slot){ // 失去装备：枭姬摸2
  const p=P(st,seat),c=p.equip[slot];
  if(!c)return null;
  p.equip[slot]=null;
  if(p.alive&&hasSkill(st,seat,'xiaoji')){drawCards(st,seat,2);log(st,`${p.name}（孙尚香）枭姬摸两张牌。`)}
  return c;
}
function distance(st,from,to){
  if(from===to)return 0;
  const alive=aliveSeats(st);
  const i=alive.indexOf(from),j=alive.indexOf(to),n=alive.length;
  let d=Math.min((j-i+n)%n,(i-j+n)%n);
  const a=P(st,from),b=P(st,to);
  if(a.equip.minus)d-=1;
  if(b.equip.plus)d+=1;
  if(hasSkill(st,from,'mashu'))d-=1;
  if(hasSkill(st,to,'feiying'))d+=1;
  return Math.max(1,d);
}
function attackRange(st,seat){
  const w=P(st,seat).equip.weapon;
  return w?WEAPON_RANGE[w.type]:1;
}
function shaLimit(st,seat){
  const p=P(st,seat);
  if(hasSkill(st,seat,'paoxiao'))return 99;
  if(p.equip.weapon&&p.equip.weapon.type==='zhuge')return 99;
  if(p.flags.tianyiWin)return 99;
  return 1;
}
function handLimit(st,seat){
  const p=P(st,seat);
  let lim=p.hp;
  if(lordSkillActive(st,seat,'xueyi'))
    lim+=2*st.players.filter(x=>x.alive&&x.kingdom==='qun'&&x.seat!==seat).length;
  return Math.max(0,lim);
}
// 牌的转化（技能当牌用）
function canUseAs(st,seat,card,as){
  const p=P(st,seat);
  if(card.type===as)return true;
  if(as==='sha'&&isShaType(card.type))return true;
  if(isShaType(as)&&card.type==='sha'&&as==='sha')return true;
  if(as==='sha'&&hasSkill(st,seat,'wusheng')&&isRed(card))return true;
  if(as==='sha'&&hasSkill(st,seat,'longdan')&&card.type==='shan')return true;
  if(as==='shan'&&hasSkill(st,seat,'longdan')&&isShaType(card.type))return true;
  if(as==='shan'&&hasSkill(st,seat,'qingguo')&&isBlack(card))return true;
  if(as==='chai'&&hasSkill(st,seat,'qixi')&&isBlack(card))return true;
  if(as==='lebusishu'&&hasSkill(st,seat,'guose')&&card.suit==='diamond')return true;
  if(as==='bingliang'&&hasSkill(st,seat,'duanliang')&&isBlack(card)&&(BASIC.includes(card.type)||equipSlot(card.type)))return true;
  if(as==='tiesuo'&&hasSkill(st,seat,'lianhuan')&&card.suit==='club')return true;
  if(as==='huogong'&&hasSkill(st,seat,'huoji')&&isRed(card))return true;
  if(as==='wuxie'&&hasSkill(st,seat,'kanpo')&&isBlack(card))return true;
  if(as==='jiu'&&hasSkill(st,seat,'jiuchi')&&card.suit==='spade')return true;
  if(as==='tao'&&hasSkill(st,seat,'jijiu')&&isRed(card))return true;
  if(as==='shun'&&hasSkill(st,seat,'jixi')&&p.tian.some(c=>c.id===card.id))return true;
  if(as==='juedou'&&p.flags.shuangxiongColor&&
     ((p.flags.shuangxiongColor==='red')!==isRed(card)))return true;
  return false;
}
function findUsable(p,st,seat,as){return p.hand.find(c=>canUseAs(st,seat,c,as))}
function orderFrom(st,seat){ // 从 seat 起顺时针存活座位
  const alive=aliveSeats(st),i=alive.indexOf(seat);
  if(i<0)return alive;
  return alive.map((_,k)=>alive[(i+k)%alive.length]);
}

// ---------- 通用选择提示 ----------
function ask(st,actor,prompt,options,resume,opts={}){
  st.pending={kind:'choose',actor,prompt,options,
    needCards:opts.needCards||null,needTargets:opts.needTargets||null,
    targetSeats:opts.targetSeats||null,pool:opts.pool||null,need:opts.need||null,
    resume,deadline:Date.now()+(opts.timeout||25000)};
}
function askYesNo(st,actor,prompt,resume,opts={}){
  ask(st,actor,prompt,[{id:'yes',label:'发动'},{id:'no',label:'不发动'}],resume,opts);
}
function process(st){
  let guard=0;
  while(st.phase==='playing'&&!st.pending&&guard++<800){
    if(st.stack.length){
      const fr=st.stack[st.stack.length-1];
      if(stepFrame(st,fr)==='done'){
        const i=st.stack.indexOf(fr);
        if(i>=0)st.stack.splice(i,1); // 帧结算中可能压入新帧，不能直接 pop 栈顶
      }
      continue;
    }
    if(!stepStage(st))break;
  }
  if(guard>=800)log(st,'（结算步数过多，已暂停）');
}
function stepFrame(st,fr){
  switch(fr.f){
    case 'judge': return stepJudge(st,fr);
    case 'damage': return stepDamage(st,fr);
    case 'sha': return stepSha(st,fr);
    case 'trick': return stepTrick(st,fr);
    case 'dying': return stepDying(st,fr);
    case 'pindian': return stepPindian(st,fr);
    case 'delayed': return stepDelayed(st,fr);
    default: return 'done';
  }
}

// ---------- 判定 ----------
function pushJudge(st,seat,reason,then){
  st.stack.push({f:'judge',seat,reason,then,card:null,stage:'flip',gaipanDone:{}});
}
function stepJudge(st,fr){
  const p=P(st,fr.seat);
  if(fr.stage==='flip'){
    if(!st.deck.length)st.deck=shuffle(st.discard.splice(0));
    fr.card=st.deck.pop();
    log(st,`${p.name} 判定：${suitSym(fr.card)}${numSym(fr.card)}【${CARD_NAME[fr.card.type]}】。`);
    showCards(st,fr.seat,[fr.card],{action:'judge',label:'判定'});
    fr.stage='gaipan';
    return 'wait';
  }
  if(fr.stage==='gaipan'){
    // 鬼才（司马懿手牌）/ 鬼道（张角黑色牌）改判，依次询问
    const askers=aliveSeats(st).filter(s=>
      (hasSkill(st,s,'guicai')&&P(st,s).hand.length>0)||
      (hasSkill(st,s,'guidao')&&(P(st,s).hand.some(isBlack)||Object.values(P(st,s).equip).some(c=>c&&isBlack(c)))));
    const next=askers.find(s=>!fr.gaipanDone[s]);
    if(next!=null){
      fr.gaipanDone[next]=true;
      const isGuidao=hasSkill(st,next,'guidao')&&!hasSkill(st,next,'guicai');
      askYesNo(st,next,`【${isGuidao?'鬼道':'鬼才'}】是否改判？选一张牌打出代替判定牌`,
        {t:'gaipan',judge:fr},{needCards:[1,1]});
      return 'wait';
    }
    fr.stage='finish';return 'wait';
  }
  // finish
  const card=fr.card;
  const thenT=fr.then&&fr.then.t;
  if(thenT==='shuangxiong'&&p.alive){p.hand.push(card)}
  else if(thenT==='luoshen'&&isBlack(card)&&p.alive){p.hand.push(card)}
  else if(thenT==='tuntian'&&isBlack(card)&&p.alive){p.tian.push(card)}
  else if(hasSkill(st,fr.seat,'tiandu')&&p.alive){
    p.hand.push(card);log(st,`${p.name}（郭嘉）天妒获得判定牌。`);
  }else st.discard.push(card);
  // 颂威：魏势力判定黑色，主公曹丕摸一张
  const lord=lordSeat(st);
  if(isBlack(card)&&p.kingdom==='wei'&&lordSkillActive(st,lord,'songwei')&&P(st,lord).alive){
    drawCards(st,lord,1);log(st,`${P(st,lord).name}（曹丕）颂威摸一张牌。`);
  }
  judgeResult(st,fr,card);
  return 'done';
}
function suitSym(c){return {spade:'♠',heart:'♥',club:'♣',diamond:'♦'}[c.suit]}
function numSym(c){return c.num===1?'A':c.num===11?'J':c.num===12?'Q':c.num===13?'K':String(c.num)}

// ---------- 伤害 ----------
function pushDamage(st,src,tgt,amount,nature='normal',card=null,opts={}){
  // opts.loseHp：失去体力而非伤害（苦肉/强袭/蛊惑质疑为真等），不触发卖血/天香/狂骨/连环
  st.stack.push({f:'damage',src,tgt,amount,nature,card,stage:'pre',
    fromChain:!!opts.fromChain,noChain:!!opts.noChain||!!opts.loseHp,
    loseHp:!!opts.loseHp,afterQueue:null});
}
function stepDamage(st,fr){
  const t=P(st,fr.tgt);
  if(!t.alive)return 'done';
  if(fr.stage==='pre'){
    // 天香：小乔弃红桃手牌转移伤害
    if(!fr.loseHp&&hasSkill(st,fr.tgt,'tianxiang')&&t.hand.some(c=>c.suit==='heart')&&
       aliveSeats(st).some(s=>s!==fr.tgt)&&!fr.tianxiangAsked){
      fr.tianxiangAsked=true;
      askYesNo(st,fr.tgt,'【天香】弃一张红桃手牌，将伤害转移给一名其他角色？',
        {t:'tianxiang',dmg:fr},{needCards:[1,1],needTargets:[1,1],
         targetSeats:aliveSeats(st).filter(s=>s!==fr.tgt)});
      return 'wait';
    }
    // 藤甲火伤+1 / 白银狮子至多1点
    if(t.equip.armor&&t.equip.armor.type==='tengjia'&&fr.nature==='fire')fr.amount+=1;
    if(t.equip.armor&&t.equip.armor.type==='baiyin'&&fr.amount>1)fr.amount=1;
    fr.stage='apply';return 'wait';
  }
  if(fr.stage==='apply'){
    t.hp-=fr.amount;
    if(!fr.loseHp&&fr.src!=null&&fr.src!==fr.tgt&&P(st,fr.src).stats)P(st,fr.src).stats.dmg+=fr.amount;
    fxEvent(st,fr.tgt,-fr.amount,fr.nature);
    log(st,`${t.name} 受到 ${fr.amount} 点${fr.nature==='fire'?'火焰':fr.nature==='thunder'?'雷电':''}伤害，体力 ${Math.max(t.hp,0)}/${t.maxHp}。`);
    if(!fr.loseHp&&fr.src!=null&&P(st,fr.src).alive&&hasSkill(st,fr.src,'kuanggu')&&distance(st,fr.src,fr.tgt)<=1){
      const s=P(st,fr.src);
      if(s.hp<s.maxHp){s.hp++;fxEvent(st,fr.src,1);log(st,`${s.name}（魏延）狂骨回复1点体力。`)}
      else{drawCards(st,fr.src,1);log(st,`${s.name}（魏延）狂骨摸一张牌。`)}
    }
    // 卖血技能队列（按点数）
    fr.afterQueue=[];
    if(fr.loseHp){fr.stage='dying';return 'wait'}
    for(let i=0;i<fr.amount;i++){
      if(hasSkill(st,fr.tgt,'jianxiong')&&fr.card)fr.afterQueue.push('jianxiong');
      if(hasSkill(st,fr.tgt,'fankui')&&fr.src!=null&&fr.src!==fr.tgt&&allCardsOf(P(st,fr.src)).length)fr.afterQueue.push('fankui');
      if(hasSkill(st,fr.tgt,'ganglie')&&fr.src!=null)fr.afterQueue.push('ganglie');
      if(hasSkill(st,fr.tgt,'yiji'))fr.afterQueue.push('yiji');
      if(hasSkill(st,fr.tgt,'fangzhu'))fr.afterQueue.push('fangzhu');
      if(hasSkill(st,fr.tgt,'jieming'))fr.afterQueue.push('jieming');
      if(hasSkill(st,fr.tgt,'xinsheng'))fr.afterQueue.push('xinsheng');
    }
    const cai=st.players.find(p=>p.alive&&hasSkill(st,p.seat,'beige')&&p.hand.length>0);
    if(cai)for(let i=0;i<fr.amount;i++)fr.afterQueue.push('beige:'+cai.seat);
    fr.stage='after';return 'wait';
  }
  if(fr.stage==='after'){
    if(!t.alive)return 'done';
    const skill=fr.afterQueue&&fr.afterQueue.shift();
    if(skill){askAfterDamageSkill(st,fr,skill);return 'wait'}
    fr.stage='dying';return 'wait';
  }
  if(fr.stage==='dying'){
    if(t.hp<=0&&t.alive){
      // 不屈：周泰判定牌不重复点数则不死
      if(hasSkill(st,fr.tgt,'buqu')&&!fr.buquTried){
        fr.buquTried=true;
        if(!st.deck.length)st.deck=shuffle(st.discard.splice(0));
        const c=st.deck.pop();t.buqu.push(c);
        log(st,`${t.name}（周泰）不屈，判定牌 ${suitSym(c)}${numSym(c)}。`);
        showCards(st,fr.tgt,[c],{action:'judge',label:'不屈判定'});
        const nums=t.buqu.map(x=>x.num);
        if(new Set(nums).size===nums.length){
          t.hp=1;log(st,`${t.name} 不屈牌点数不同，存活。`);
          fr.stage='chain';return 'wait';
        }
        log(st,`${t.name} 不屈牌点数重复。`);
      }
      // 涅槃：庞统限定技
      if(hasSkill(st,fr.tgt,'niepan')&&!t.flags.niepanUsed&&!fr.niepanAsked){
        fr.niepanAsked=true;
        askYesNo(st,fr.tgt,'【涅槃】弃置所有牌，体力回复至3并摸三张？（限定技）',
          {t:'niepan',dmg:fr});
        return 'wait';
      }
      st.stack.push({f:'dying',tgt:fr.tgt,src:fr.src,order:null,idx:0});
      fr.stage='chain';return 'wait';
    }
    fr.stage='chain';return 'wait';
  }
  if(fr.stage==='chain'){
    // 属性伤害铁索传导
    if(fr.nature!=='normal'&&!fr.fromChain&&!fr.noChain&&t.chained){
      const others=st.players.filter(p=>p.alive&&p.chained&&p.seat!==fr.tgt);
      for(const p of st.players)p.chained=false;
      log(st,'铁索连环传导，横置重置。');
      for(const o of others)pushDamage(st,fr.src,o.seat,fr.amount,fr.nature,null,{fromChain:true});
    }
    return 'done';
  }
  return 'done';
}
function askAfterDamageSkill(st,fr,skill){
  const tgt=fr.tgt,t=P(st,tgt);
  const [name,extra]=skill.split(':');
  const R={t:'afterDmg',skill:name,dmg:fr};
  switch(name){
    case 'jianxiong': askYesNo(st,tgt,'【奸雄】获得造成伤害的牌？',R);break;
    case 'fankui': askYesNo(st,tgt,'【反馈】获得伤害来源的一张牌？',R);break;
    case 'ganglie': askYesNo(st,tgt,'【刚烈】判定：非红桃则来源弃2张牌或受1点伤害？',R);break;
    case 'yiji': askYesNo(st,tgt,'【遗计】摸两张牌（可分配给任意角色）？',R,
      {needTargets:[0,1],targetSeats:aliveSeats(st)});break;
    case 'fangzhu': askYesNo(st,tgt,'【放逐】令一名其他角色翻面并摸等同你已损失体力的牌？',R,
      {needTargets:[1,1],targetSeats:aliveSeats(st).filter(s=>s!==tgt)});break;
    case 'jieming': askYesNo(st,tgt,'【节命】令一名角色摸牌至手牌数等于其体力上限（至多5）？',R,
      {needTargets:[1,1],targetSeats:aliveSeats(st)});break;
    case 'xinsheng': askYesNo(st,tgt,'【新生】获得一张新的化身牌？',R);break;
    case 'beige': {
      const cai=+extra;
      askYesNo(st,cai,`【悲歌】弃一张牌，令 ${t.name} 判定并按花色结算？`,
        {t:'afterDmg',skill:'beige',dmg:fr,cai},{needCards:[1,1]});
      break;
    }
  }
}

// ---------- 濒死 / 死亡 / 胜负 ----------
function stepDying(st,fr){
  const t=P(st,fr.tgt);
  if(!t.alive||t.hp>0)return 'done';
  if(!fr.order){
    // 完杀：只有濒死者与伤害来源能救
    if(fr.src!=null&&hasSkill(st,fr.src,'wansha'))
      fr.order=[fr.tgt,fr.src].filter((s,i,a)=>a.indexOf(s)===i&&P(st,s).alive);
    else fr.order=orderFrom(st,fr.tgt);
    fr.idx=0;
    emit(st,'dying',fr.tgt);
  }
  if(fr.idx>=fr.order.length){killPlayer(st,fr.tgt,fr.src);return 'done'}
  const actor=fr.order[fr.idx];
  if(!P(st,actor).alive){fr.idx++;return 'wait'}
  st.pending={kind:'dying',actor,target:fr.tgt,need:1-t.hp,
    prompt:`${t.name} 濒死，是否出【桃】${actor===fr.tgt?'或【酒】':''}救援？`,
    deadline:Date.now()+25000,frame:fr};
  return 'wait';
}
function killPlayer(st,seat,killer){
  const p=P(st,seat);
  if(!p.alive)return;
  p.alive=false;p.revealed=true;p.hp=0;p.chained=false;
  const deadCards=allCardsOf(p);
  log(st,`${p.name}（${genName(p)}）阵亡，身份是【${ROLE_NAME[p.role]}】。`);
  emit(st,'death',seat);
  // 行殇：曹丕获得死者所有牌
  const caopi=st.players.find(x=>x.alive&&x.seat!==seat&&hasSkill(st,x.seat,'xingshang'));
  if(caopi&&deadCards.length){
    caopi.hand.push(...deadCards);
    log(st,`${caopi.name}（曹丕）行殇获得 ${p.name} 的所有牌。`);
  }else st.discard.push(...deadCards);
  p.hand=[];p.equip={weapon:null,armor:null,plus:null,minus:null};p.judge=[];
  // 断肠：杀死蔡文姬者失去所有技能
  if(hasSkill(st,seat,'duanchang')&&killer!=null&&killer!==seat&&P(st,killer).alive){
    P(st,killer).flags.duanchang=true;
    log(st,`${P(st,killer).name} 杀死蔡文姬，断肠失去所有技能。`);
  }
  if(killer!=null&&killer!==seat&&P(st,killer).alive){
    const k=P(st,killer); if(k.stats)k.stats.kills++;
    if(p.role==='rebel'){drawCards(st,killer,3);log(st,`${k.name} 击杀反贼，摸三张牌。`)}
    if(k.role==='lord'&&p.role==='loyal'){
      st.discard.push(...allCardsOf(k));k.hand=[];k.equip={weapon:null,armor:null,plus:null,minus:null};k.judge=[];
      log(st,'主公误杀忠臣，弃置所有牌。');
    }
  }
  checkWin(st);
}
function checkWin(st){
  if(st.winner)return;
  const alive=st.players.filter(p=>p.alive);
  const lordAlive=alive.some(p=>p.role==='lord');
  if(!lordAlive){
    st.winner=(alive.length===1&&alive[0].role==='spy')?'spy':'rebel';
  }else if(!alive.some(p=>p.role==='rebel'||p.role==='spy')){
    st.winner='lord';
  }
  if(st.winner){
    st.phase='over';st.pending=null;st.stack=[];
    for(const p of st.players)p.revealed=true;
    const txt=st.winner==='lord'?'主公与忠臣获胜':st.winner==='rebel'?'反贼获胜':'内奸获胜';
    log(st,txt+'！');emit(st,'win',null,null,txt);
  }
}

// ---------- 杀 ----------
function pushSha(st,src,tgt,card,dmg,nature,opts={}){
  st.stack.push({f:'sha',src,tgt,card,dmg,nature:nature||'normal',stage:'declare',
    needShan:opts.needShan||1,shanGot:0,cannotShan:!!opts.cannotShan,shanAskers:null,shanIdx:0});
}
function stepSha(st,fr){
  const src=P(st,fr.src),t=P(st,fr.tgt);
  if(!t.alive||st.phase!=='playing')return 'done';
  if(fr.stage==='declare'){
    if(hasSkill(st,fr.src,'jiang')&&isRed(fr.card)){drawCards(st,fr.src,1);log(st,`${src.name}（孙策）激昂摸一张牌。`)}
    // 雌雄双股剑：异性目标弃手牌或令使用者摸牌
    if(src.equip.weapon&&src.equip.weapon.type==='cixiong'&&FEMALE.has(genOf(src).id)!==FEMALE.has(genOf(t).id)&&!fr.cixiongAsked){
      fr.cixiongAsked=true;
      ask(st,fr.tgt,'【雌雄双股剑】选择一项',[{id:'discard',label:'弃置一张手牌'},{id:'draw',label:'令使用者摸一张牌'}],
        {t:'cixiong',sha:fr},{needCards:[0,1]});
      return 'wait';
    }
    // 流离：大乔弃牌转移杀
    if(hasSkill(st,fr.tgt,'liuli')&&t.hand.length&&!fr.liuliAsked){
      const others=aliveSeats(st).filter(s=>s!==fr.tgt&&distance(st,fr.tgt,s)<=attackRange(st,fr.src));
      if(others.length){
        fr.liuliAsked=true;
        askYesNo(st,fr.tgt,'【流离】弃一张牌，将此【杀】转移给攻击范围内另一名角色？',
          {t:'liuli',sha:fr},{needCards:[1,1],needTargets:[1,1],targetSeats:others});
        return 'wait';
      }
    }
    // 享乐：刘禅需弃基本牌否则杀无效
    if(hasSkill(st,fr.tgt,'xiangle')&&!fr.xiangleAsked){
      fr.xiangleAsked=true;
      if(src.hand.some(c=>BASIC.includes(c.type))){
        askYesNo(st,fr.src,'【享乐】弃置一张基本牌，否则此【杀】对刘禅无效。是否弃牌？',
          {t:'xiangle',sha:fr},{needCards:[1,1]});
        return 'wait';
      }
      log(st,`【享乐】${src.name} 无基本牌可弃，杀无效。`);return 'done';
    }
    fr.stage='armor';return 'wait';
  }
  if(fr.stage==='armor'){
    const ignoreArmor=src.equip.weapon&&src.equip.weapon.type==='qinggang';
    if(!ignoreArmor&&t.equip.armor){
      const at=t.equip.armor.type;
      if(at==='renwang'&&isBlack(fr.card)&&fr.nature==='normal'){
        log(st,`${t.name} 的仁王盾使黑色【杀】无效。`);st.discard.push(fr.card);return 'done';
      }
      if(at==='tengjia'&&fr.nature==='normal'){
        log(st,`${t.name} 的藤甲使普通【杀】无效。`);st.discard.push(fr.card);return 'done';
      }
      if(at==='bagua'&&!fr.baguaAsked){
        fr.baguaAsked=true;
        askYesNo(st,fr.tgt,'【八卦阵】判定：红色视为打出【闪】。是否发动？',{t:'bagua',sha:fr});
        return 'wait';
      }
    }
    if(!ignoreArmor&&!t.equip.armor&&hasSkill(st,fr.tgt,'bazhen')&&!fr.baguaAsked){
      fr.baguaAsked=true;
      askYesNo(st,fr.tgt,'【八阵】判定：红色视为打出【闪】。是否发动？',{t:'bagua',sha:fr});
      return 'wait';
    }
    fr.stage='shanSetup';return 'wait';
  }
  if(fr.stage==='shanSetup'){
    if(fr.cannotShan){fr.stage='hit';return 'wait'}
    // 护驾 / 黄天：主公需要闪时可请同势力提供
    const lord=lordSeat(st);
    if(fr.tgt===lord&&!fr.lordSkillAsked){
      fr.lordSkillAsked=true;
      const helpers=aliveSeats(st).filter(s=>s!==lord&&P(st,s).kingdom===t.kingdom);
      if(helpers.length&&lordSkillActive(st,lord,'hujia')){
        askYesNo(st,lord,'【护驾】请其他魏势力角色为你出【闪】？',{t:'lordShan',sha:fr,helpers});
        return 'wait';
      }
      if(helpers.length&&lordSkillActive(st,lord,'huangtian')){
        askYesNo(st,lord,'【黄天】请其他群势力角色为你出【闪】？',{t:'lordShan',sha:fr,helpers});
        return 'wait';
      }
    }
    fr.shanAskers=fr.shanAskers||[fr.tgt];
    fr.stage='shan';return 'wait';
  }
  if(fr.stage==='shan'){
    if(fr.shanGot>=fr.needShan){fr.stage='miss';return 'wait'}
    if(fr.shanIdx>=fr.shanAskers.length){fr.stage='hit';return 'wait'}
    const actor=fr.shanAskers[fr.shanIdx];
    if(!P(st,actor).alive){fr.shanIdx++;return 'wait'}
    st.pending={kind:'shan',actor,target:fr.tgt,need:fr.needShan-fr.shanGot,
      prompt:actor===fr.tgt?`${src.name} 对你使用【${CARD_NAME[fr.card.type]}】，请出【闪】`
        :`是否替 ${t.name} 出【闪】？`,
      deadline:Date.now()+25000,frame:fr};
    return 'wait';
  }
  if(fr.stage==='miss'){
    log(st,`${t.name} 闪避了【杀】。`);
    // 贯石斧：弃2牌强行命中
    if(src.equip.weapon&&src.equip.weapon.type==='guanshi'&&allCardsOf(src).length>=2&&!fr.guanshiAsked){
      fr.guanshiAsked=true;
      askYesNo(st,fr.src,'【贯石斧】弃置两张牌，令此【杀】仍造成伤害？',
        {t:'guanshi',sha:fr},{needCards:[2,2]});
      return 'wait';
    }
    // 青龙偃月刀：再出一张杀
    if(src.equip.weapon&&src.equip.weapon.type==='qinglong'&&!fr.qinglongAsked){
      fr.qinglongAsked=true;
      const shaCard=findUsable(src,st,fr.src,'sha');
      if(shaCard){
        askYesNo(st,fr.src,'【青龙偃月刀】是否再对该角色使用一张【杀】？',
          {t:'qinglong',sha:fr},{needCards:[1,1]});
        return 'wait';
      }
    }
    // 猛进：庞德弃置目标一张牌
    if(hasSkill(st,fr.src,'mengjin')&&allCardsOf(t).length){
      discardRandomCard(st,fr.tgt);
      log(st,`${src.name}（庞德）猛进，弃置 ${t.name} 一张牌。`);
    }
    st.discard.push(fr.card);
    return 'done';
  }
  if(fr.stage==='hit'){
    // 朱雀羽扇：普通杀可转火杀
    if(src.equip.weapon&&src.equip.weapon.type==='zhuque'&&fr.nature==='normal'&&!fr.zhuqueAsked){
      fr.zhuqueAsked=true;
      askYesNo(st,fr.src,'【朱雀羽扇】将此【杀】改为火属性？',{t:'zhuque',sha:fr});
      return 'wait';
    }
    // 寒冰剑：防止伤害，弃置目标两张牌
    if(src.equip.weapon&&src.equip.weapon.type==='hanbing'&&allCardsOf(t).length&&!fr.hanbingAsked){
      fr.hanbingAsked=true;
      askYesNo(st,fr.src,'【寒冰剑】防止此伤害，改为弃置目标两张牌？',{t:'hanbing',sha:fr});
      return 'wait';
    }
    // 麒麟弓：弃置目标一匹马
    if(src.equip.weapon&&src.equip.weapon.type==='qilin'&&(t.equip.plus||t.equip.minus)&&!fr.qilinAsked){
      fr.qilinAsked=true;
      askYesNo(st,fr.src,'【麒麟弓】弃置目标的一匹坐骑？',{t:'qilin',sha:fr});
      return 'wait';
    }
    let dmg=fr.dmg;
    if(src.equip.weapon&&src.equip.weapon.type==='guding'&&t.hand.length===0)dmg+=1;
    pushDamage(st,fr.src,fr.tgt,dmg,fr.nature,fr.card);
    fr.stage='afterDamage';return 'wait';
  }
  if(fr.stage==='afterDamage'){
    // 烈刃：祝融造成伤害后拼点
    if(hasSkill(st,fr.src,'lieren')&&t.alive&&src.hand.length&&t.hand.length&&!fr.lierenAsked){
      fr.lierenAsked=true;
      askYesNo(st,fr.src,'【烈刃】与该角色拼点，赢则获得其一张牌？',{t:'lieren',sha:fr});
      return 'wait';
    }
    return 'done';
  }
  return 'done';
}
function discardRandomCard(st,seat,opts={}){
  const p=P(st,seat);
  const zones=[];
  if(p.hand.length)zones.push('hand');
  for(const k of ['weapon','armor','plus','minus'])if(p.equip[k])zones.push(k);
  if(p.judge.length)zones.push('judge');
  if(!zones.length)return null;
  const z=zones[Math.floor(Math.random()*zones.length)];
  let c;
  if(z==='hand')c=p.hand.splice(Math.floor(Math.random()*p.hand.length),1)[0];
  else if(z==='judge')c=p.judge.splice(Math.floor(Math.random()*p.judge.length),1)[0];
  else c=loseEquip(st,seat,z);
  if(c)st.discard.push(c);
  if(z==='hand')onLoseHand(st,seat);
  // 中央展示：从手牌被弃的暗牌只亮牌背，装备/判定区是公开牌可亮明
  if(c&&!opts.quiet)showCards(st,seat,[c],{action:'discard',label:opts.label||'被弃置',hidden:z==='hand'});
  return c;
}
function gainRandomCard(st,from,to,opts={}){
  const p=P(st,from),q=P(st,to);
  const zones=[];
  if(p.hand.length)zones.push('hand');
  for(const k of ['weapon','armor','plus','minus'])if(p.equip[k])zones.push(k);
  if(p.judge.length)zones.push('judge');
  if(!zones.length)return null;
  const z=zones[Math.floor(Math.random()*zones.length)];
  let c;
  if(z==='hand')c=p.hand.splice(Math.floor(Math.random()*p.hand.length),1)[0];
  else if(z==='judge')c=p.judge.splice(Math.floor(Math.random()*p.judge.length),1)[0];
  else c=loseEquip(st,from,z);
  if(c)q.hand.push(c);
  if(z==='hand')onLoseHand(st,from);
  if(c&&!opts.quiet)showCards(st,to,[c],{action:'gain',label:opts.label||'获得',targets:[from],hidden:z==='hand'});
  return c;
}

// ---------- 锦囊 ----------
function pushTrick(st,trick,src,card,targets,extra={}){
  st.stack.push({f:'trick',trick,src,card,targets,idx:0,stage:'target',extra,pool:extra.pool||null});
}
function wuxieWindow(st,fr,target){
  fr.negated=false;
  fr.wuxieOrder=st.guhuoNoWuxie?[]:
    orderFrom(st,fr.src).filter(s=>findUsable(P(st,s),st,s,'wuxie'));
  fr.wuxieIdx=0;fr.wuxieTarget=target;
}
function stepWuxie(st,fr){
  // 返回 true 表示无懈窗口已结束
  if(fr.wuxieIdx>=fr.wuxieOrder.length)return true;
  const actor=fr.wuxieOrder[fr.wuxieIdx];
  if(!P(st,actor).alive||!findUsable(P(st,actor),st,actor,'wuxie')){fr.wuxieIdx++;return stepWuxie(st,fr)}
  st.pending={kind:'wuxie',actor,target:fr.wuxieTarget,
    prompt:`【${CARD_NAME[fr.trick||fr.card.type]}】对 ${P(st,fr.wuxieTarget).name}，是否使用【无懈可击】${fr.negated?'（当前将被抵消）':''}？`,
    deadline:Date.now()+20000,frame:fr};
  return false;
}
function stepTrick(st,fr){
  if(st.phase!=='playing')return 'done';
  const src=P(st,fr.src);
  if(fr.stage==='target'){
    if(fr.idx>=fr.targets.length)return 'done';
    const tgt=fr.targets[fr.idx],t=P(st,tgt);
    if(!t.alive){fr.idx++;return 'wait'}
    // 帷幕：黑色锦囊不能指定贾诩
    if(hasSkill(st,tgt,'weimu')&&fr.card&&isBlack(fr.card)&&fr.trick!=='tiesuo'){
      log(st,`${t.name}（贾诩）帷幕，黑色锦囊无效。`);fr.idx++;return 'wait';
    }
    if(fr.trick==='shun'&&hasSkill(st,tgt,'qianxun')){
      log(st,`${t.name}（陆逊）谦逊，顺手牵羊无效。`);fr.idx++;return 'wait';
    }
    if(DELAYED.includes(fr.trick)){fr.stage='apply';return 'wait'} // 置入判定区时不走无懈
    wuxieWindow(st,fr,tgt);
    fr.stage='wuxie';return 'wait';
  }
  if(fr.stage==='wuxie'){
    if(!stepWuxie(st,fr))return 'wait';
    if(fr.negated){
      log(st,`【${CARD_NAME[fr.trick]}】对 ${P(st,fr.targets[fr.idx]).name} 被无懈可击抵消。`);
      fr.idx++;fr.stage='target';return 'wait';
    }
    fr.stage='apply';return 'wait';
  }
  if(fr.stage==='apply'){
    const tgt=fr.targets[fr.idx],t=P(st,tgt);
    const next=()=>{fr.idx++;fr.stage='target';return 'wait'};
    switch(fr.trick){
      case 'wuzhong': drawCards(st,tgt,2);log(st,`${t.name} 无中生有摸两张牌。`);return next();
      case 'taoyuan':
        if(t.hp<t.maxHp){t.hp++;fxEvent(st,tgt,1);log(st,`${t.name} 桃园结义回复1点体力。`)}
        return next();
      case 'wugu': {
        if(!fr.pool||!fr.pool.length)return next();
        st.pending={kind:'wugu',actor:tgt,pool:fr.pool,prompt:'五谷丰登：选择一张牌',
          deadline:Date.now()+25000,frame:fr};
        fr.stage='wuguWait';return 'wait';
      }
      case 'nanman': {
        if(hasSkill(st,tgt,'juxiang')||hasSkill(st,tgt,'huoshou')){
          log(st,`${t.name} 南蛮入侵无效并获得此牌。`);
          if(fr.card&&!fr.cardTaken){t.hand.push(fr.card);fr.cardTaken=true}
          return next();
        }
        st.pending={kind:'shaResp',actor:tgt,target:tgt,need:hasSkill(st,fr.src,'wushuang')?2:1,
          context:'nanman',prompt:'南蛮入侵：请出【杀】，否则受1点伤害',
          deadline:Date.now()+25000,frame:fr};
        fr.stage='respWait';return 'wait';
      }
      case 'wanjian': {
        if(t.equip.armor&&t.equip.armor.type==='tengjia'){
          log(st,`${t.name} 藤甲免疫万箭齐发。`);return next();
        }
        // 八卦判定
        if(t.equip.armor&&t.equip.armor.type==='bagua'&&!fr.baguaDone){
          fr.baguaDone=true;
          askYesNo(st,tgt,'【八卦阵】判定：红色视为出【闪】。是否发动？',{t:'baguaTrick',trick:fr});
          return 'wait';
        }
        st.pending={kind:'shan',actor:tgt,target:tgt,need:1,context:'wanjian',
          prompt:'万箭齐发：请出【闪】，否则受1点伤害',deadline:Date.now()+25000,frame:fr};
        fr.stage='respWait';return 'wait';
      }
      case 'juedou': {
        fr.duel={turn:tgt,other:fr.src};
        fr.stage='duel';return 'wait';
      }
      case 'chai': case 'shun': {
        const zones=[];
        if(t.hand.length)zones.push({id:'hand',label:'手牌（随机一张）'});
        for(const k of ['weapon','armor','plus','minus'])
          if(t.equip[k])zones.push({id:k,label:'装备【'+CARD_NAME[t.equip[k].type]+'】'});
        if(t.judge.length)zones.push({id:'judge',label:'判定区【'+CARD_NAME[t.judge[0].type]+'】'});
        if(!zones.length){log(st,`${t.name} 没有牌可${fr.trick==='chai'?'拆':'顺'}。`);return next()}
        ask(st,fr.src,`【${CARD_NAME[fr.trick]}】选择 ${t.name} 的一张牌`,zones,{t:'chaiShun',trick:fr});
        fr.stage='respWait';return 'wait';
      }
      case 'huogong': {
        if(!t.hand.length){log(st,`${t.name} 无手牌，火攻无效。`);return next()}
        ask(st,tgt,'【火攻】展示一张手牌',[{id:'show',label:'展示所选手牌'}],
          {t:'huogongShow',trick:fr},{needCards:[1,1]});
        fr.stage='respWait';return 'wait';
      }
      case 'jiedao': {
        const holder=t,victim=P(st,fr.extra.victim);
        if(!holder.equip.weapon||!victim.alive)return next();
        ask(st,tgt,`【借刀杀人】对 ${victim.name} 使用【杀】，或将武器交给 ${src.name}`,
          [{id:'sha',label:'出杀'},{id:'give',label:'交出武器'}],{t:'jiedao',trick:fr},{needCards:[0,1]});
        fr.stage='respWait';return 'wait';
      }
      case 'tiesuo': {
        t.chained=!t.chained;
        log(st,`${t.name} ${t.chained?'被横置（连环状态）':'重置（解除连环）'}。`);
        return next();
      }
      case 'lebusishu': case 'bingliang': case 'shandian': {
        if(t.judge.some(c=>c.type===fr.trick)){
          log(st,`${t.name} 判定区已有【${CARD_NAME[fr.trick]}】，置入失败。`);
          st.discard.push(fr.card);
        }else{
          t.judge.push({...fr.card,type:fr.trick}); // 转化牌（国色/断粮）以延时锦囊身份置入
          log(st,`【${CARD_NAME[fr.trick]}】置入 ${t.name} 的判定区。`);
        }
        return next();
      }
      default: return next();
    }
  }
  if(fr.stage==='duel'){
    const d=fr.duel;
    if(!P(st,d.turn).alive||!P(st,d.other).alive){fr.idx++;fr.stage='target';return 'wait'}
    st.pending={kind:'shaResp',actor:d.turn,target:d.turn,context:'juedou',
      need:hasSkill(st,d.other,'wushuang')?2:1,
      prompt:`决斗：请出【杀】${hasSkill(st,d.other,'wushuang')?'（无双需两张）':''}，否则受1点伤害`,
      deadline:Date.now()+25000,frame:fr};
    fr.stage='duelWait';return 'wait';
  }
  if(fr.stage==='luanwu'){
    if(fr.idx>=fr.targets.length)return 'done';
    const tgt=fr.targets[fr.idx];
    if(!P(st,tgt).alive){fr.idx++;return 'wait'}
    ask(st,tgt,'【乱武】对距离最近的角色使用【杀】，或失去1点体力',
      [{id:'sha',label:'出杀'},{id:'lose',label:'失去1点体力'}],
      {t:'luanwuChoice',fr},{needCards:[0,1]});
    fr.stage='respWait';return 'wait';
  }
  if(fr.stage==='guhuo'){
    if(fr.idx<fr.targets.length){
      const tgt=fr.targets[fr.idx];
      if(!P(st,tgt).alive){fr.idx++;return 'wait'}
      ask(st,tgt,`【蛊惑】于吉声明为【${CARD_NAME[fr.extra.declared]}】，是否质疑？`,
        [{id:'trust',label:'不质疑'},{id:'question',label:'质疑'}],
        {t:'guhuoQuestion',fr});
      fr.stage='respWait';return 'wait';
    }
    // 结算蛊惑
    const declared=fr.extra.declared,card=fr.card;
    const isTrue=card.type===declared||(declared==='sha'&&isShaType(card.type));
    log(st,`蛊惑牌翻开：【${CARD_NAME[card.type]}】，声明${isTrue?'为真':'为假'}。`);
    if(fr.extra.questioned.length&&isTrue){
      // 质疑为真：质疑者各失去1点体力（非伤害，不触发卖血）
      for(const q of fr.extra.questioned)pushDamage(st,fr.src,q,1,'normal',null,{loseHp:true});
    }
    if(!isTrue&&fr.extra.questioned.length){
      // 质疑为假：质疑者各摸一张牌，此牌作废
      for(const q of fr.extra.questioned)if(P(st,q).alive)drawCards(st,q,1);
      st.discard.push(card);return 'done';
    }
    // 按声明牌生效：以声明类型构造虚拟牌走出牌逻辑（距离/次数/目标校验同真牌）
    // 先把蛊惑帧摘出结算栈，否则 playCard 内的 process 会重入本帧重复结算
    const fi=st.stack.indexOf(fr);if(fi>=0)st.stack.splice(fi,1);
    const virtual={...card,type:declared};
    P(st,fr.src).hand.push(virtual);
    const savedStage=st.stage,savedTurn=st.turnSeat;
    st.stage='play';st.turnSeat=fr.src;
    // 声明为真且为红桃时，此牌不能被【无懈可击】响应
    if(isTrue&&card.suit==='heart')st.guhuoNoWuxie=true;
    const r=playCard(st,fr.src,{type:'play',cardId:virtual.id,as:declared,
      targets:fr.extra.playTargets.length?fr.extra.playTargets:undefined,
      target:fr.extra.playTargets[0]});
    st.guhuoNoWuxie=false;
    st.stage=savedStage;st.turnSeat=savedTurn;
    if(!r.ok){
      const i=P(st,fr.src).hand.findIndex(c=>c.id===virtual.id);
      if(i>=0)P(st,fr.src).hand.splice(i,1);
      st.discard.push(card);
      log(st,'蛊惑声明的牌无法生效。');
    }
    return 'done';
  }
  if(fr.stage==='respWait'||fr.stage==='wuguWait'||fr.stage==='duelWait'){
    // pending 处理完后由 applyPending 推进 stage；到这里说明已推进
    return 'wait';
  }
  return 'done';
}
// 延时锦囊判定（判定阶段）
function stepDelayed(st,fr){
  const t=P(st,fr.seat);
  if(fr.stage==='wuxieSetup'){
    fr.trick=fr.card.type;
    wuxieWindow(st,{src:fr.seat,trick:fr.card.type},fr.seat);
    // 复用无懈窗口逻辑：把字段搬到 fr
    const tmp={src:fr.seat};wuxieWindow(st,tmp,fr.seat);
    fr.wuxieOrder=tmp.wuxieOrder;fr.wuxieIdx=tmp.wuxieIdx;fr.negated=false;fr.wuxieTarget=fr.seat;
    fr.stage='wuxie';return 'wait';
  }
  if(fr.stage==='wuxie'){
    if(!stepWuxie(st,fr))return 'wait';
    // 从判定区移除
    t.judge=t.judge.filter(c=>c.id!==fr.card.id);
    if(fr.negated){
      log(st,`【${CARD_NAME[fr.card.type]}】被无懈可击抵消。`);
      st.discard.push(fr.card);return 'done';
    }
    pushJudge(st,fr.seat,'delayed',{t:'delayed',card:fr.card});
    return 'done';
  }
  return 'done';
}
// 拼点
function pushPindian(st,a,b,then){
  st.stack.push({f:'pindian',a,b,then,stage:'a',cardA:null,cardB:null});
}
function stepPindian(st,fr){
  if(fr.stage==='a'){
    if(!P(st,fr.a).hand.length||!P(st,fr.b).hand.length){pindianResult(st,fr,fr.b);return 'done'}
    ask(st,fr.a,'拼点：选择一张手牌',[{id:'ok',label:'确认拼点牌'}],{t:'pindianA',fr},{needCards:[1,1]});
    fr.stage='aWait';return 'wait';
  }
  if(fr.stage==='b'){
    ask(st,fr.b,'拼点：选择一张手牌',[{id:'ok',label:'确认拼点牌'}],{t:'pindianB',fr},{needCards:[1,1]});
    fr.stage='bWait';return 'wait';
  }
  if(fr.stage==='result'){
    const win=fr.cardA.num>fr.cardB.num?fr.a:fr.b;
    log(st,`拼点：${P(st,fr.a).name} ${numSym(fr.cardA)} vs ${P(st,fr.b).name} ${numSym(fr.cardB)}，${P(st,win).name} 获胜。`);
    showCards(st,fr.a,[fr.cardA],{action:'pindian',label:'拼点',targets:[fr.b]});
    showCards(st,fr.b,[fr.cardB],{action:'pindian',label:'拼点',targets:[fr.a]});
    if(fr.then&&fr.then.keepCards)P(st,win).hand.push(fr.cardA,fr.cardB);
    else st.discard.push(fr.cardA,fr.cardB);
    pindianResult(st,fr,win);
    return 'done';
  }
  return 'wait';
}

// ---------- 判定结果 ----------
function judgeResult(st,fr,card){
  const then=fr.then||{},p=P(st,fr.seat);
  switch(then.t){
    case 'delayed': {
      const c=then.card;
      if(c.type==='lebusishu'){
        if(card.suit==='heart')log(st,`${p.name} 乐不思蜀判定红桃，正常出牌。`);
        else{log(st,`${p.name} 乐不思蜀判定生效，跳过出牌阶段。`);st.turnFlags.skipPlay=true}
        st.discard.push(c);
      }else if(c.type==='bingliang'){
        if(card.suit==='club')log(st,`${p.name} 兵粮寸断判定梅花，正常摸牌。`);
        else{log(st,`${p.name} 兵粮寸断判定生效，跳过摸牌阶段。`);st.turnFlags.skipDraw=true}
        st.discard.push(c);
      }else if(c.type==='shandian'){
        if(card.suit==='spade'&&card.num>=2&&card.num<=9){
          log(st,`${p.name} 闪电判定生效，受3点雷电伤害！`);
          st.discard.push(c);
          pushDamage(st,null,fr.seat,3,'thunder',null);
        }else{
          const order=orderFrom(st,fr.seat).filter(s=>s!==fr.seat);
          const next=order.find(s=>!P(st,s).judge.some(x=>x.type==='shandian'));
          if(next!=null){P(st,next).judge.push(c);log(st,`闪电移动到 ${P(st,next).name} 的判定区。`)}
          else st.discard.push(c);
        }
      }
      break;
    }
    case 'bagua': {
      const sha=then.sha;
      if(isRed(card)){log(st,`${p.name} 八卦判定红色，视为出闪。`);sha.shanGot=sha.needShan;sha.stage='miss'}
      else{log(st,`${p.name} 八卦判定黑色。`);sha.shanAskers=[sha.tgt];sha.stage='shan'}
      break;
    }
    case 'baguaTrick': {
      const trick=then.trick;
      if(isRed(card)){
        log(st,`${p.name} 八卦判定红色，视为出闪。`);
        trick.idx++;trick.stage='target';trick.baguaDone=false;
      }else{
        st.pending={kind:'shan',actor:fr.seat,target:fr.seat,need:1,context:'wanjian',
          prompt:'万箭齐发：请出【闪】，否则受1点伤害',deadline:Date.now()+25000,frame:trick};
        trick.stage='respWait';
      }
      break;
    }
    case 'ganglie': {
      if(card.suit!=='heart'&&then.src!=null&&P(st,then.src).alive){
        ask(st,then.src,'【刚烈】选择一项',[
          {id:'discard',label:'弃置两张手牌'},{id:'damage',label:'受1点伤害'}],
          {t:'ganglieChoice',src:then.src},{needCards:[0,2]});
      }else log(st,`${p.name} 刚烈判定红桃，无事发生。`);
      break;
    }
    case 'luoshen': {
      if(isBlack(card)){
        log(st,`${p.name}（甄姬）洛神判定黑色，获得判定牌。`);
        askYesNo(st,fr.seat,'【洛神】是否继续判定？',{t:'luoshenAgain'});
      }else log(st,`${p.name} 洛神判定红色，结束。`);
      break;
    }
    case 'tieqi': {
      if(isRed(card)){log(st,`${p.name}（马超）铁骑判定红色，目标不能出闪。`);then.sha.cannotShan=true}
      break;
    }
    case 'shuangxiong': {
      p.flags.shuangxiongColor=isRed(card)?'red':'black';
      log(st,`${p.name}（颜良文丑）双雄判定${isRed(card)?'红色':'黑色'}，本回合异色手牌可当【决斗】。`);
      break;
    }
    case 'beige': {
      const t=P(st,then.tgt);
      if(card.suit==='heart'&&t.alive&&t.hp<t.maxHp){t.hp++;log(st,`悲歌判定红桃，${t.name} 回复1点体力。`)}
      else if(card.suit==='diamond'){drawCards(st,then.tgt,2);log(st,`悲歌判定方块，${t.name} 摸两张牌。`)}
      else if(card.suit==='club'){discardRandomCard(st,then.tgt);discardRandomCard(st,then.tgt);log(st,`悲歌判定梅花，${t.name} 弃置两张牌。`)}
      else if(card.suit==='spade'){t.flipped=!t.flipped;log(st,`悲歌判定黑桃，${t.name} 翻面。`)}
      break;
    }
    case 'zaiqi': {
      if(isRed(card)&&p.hp<p.maxHp){p.hp++;log(st,`${p.name}（孟获）再起回复1点体力。`)}
      if(then.left>1)pushJudge(st,fr.seat,'zaiqi',{t:'zaiqi',left:then.left-1});
      break;
    }
    case 'tuntian': {
      if(isBlack(card))log(st,`${p.name}（邓艾）屯田判定黑色，置于武将牌上（田×${p.tian.length}）。`);
      break;
    }
    case 'baonue': {
      if(card.suit==='spade'&&p.hp<p.maxHp){p.hp++;log(st,`${p.name}（董卓）暴虐判定黑桃，回复1点体力。`)}
      break;
    }
  }
}
function pindianResult(st,fr,winner){
  const then=fr.then||{};
  switch(then.t){
    case 'quhu': {
      if(winner===fr.a){
        const targets=aliveSeats(st).filter(s=>s!==fr.a&&distance(st,fr.a,s)<=attackRange(st,fr.a));
        if(targets.length)ask(st,fr.a,'【驱虎】对攻击范围内一名角色造成1点伤害',
          [{id:'ok',label:'确认'}],{t:'quhuDamage'},{needTargets:[1,1],targetSeats:targets});
      }else pushDamage(st,fr.b,fr.a,1);
      break;
    }
    case 'tianyi': {
      if(winner===fr.a){P(st,fr.a).flags.tianyiWin=true;log(st,`${P(st,fr.a).name} 天义拼点获胜，本回合杀无距离次数限制且可多选目标。`)}
      else{P(st,fr.a).flags.tianyiLose=true;log(st,`${P(st,fr.a).name} 天义拼点失败，本回合不能使用杀。`)}
      break;
    }
    case 'lieren': {
      if(winner===fr.a&&allCardsOf(P(st,fr.b)).length){
        gainRandomCard(st,fr.b,fr.a,{label:'烈刃获得'});log(st,`${P(st,fr.a).name} 烈刃获得 ${P(st,fr.b).name} 一张牌。`);
      }
      break;
    }
    case 'zhiba': break; // 拼点牌已由 keepCards 处理
  }
}

// ---------- 选择提示的结算 ----------
function takeCards(st,seat,cardIds){
  const out=[];
  for(const id of cardIds||[]){
    const c=removeHandCard(st,seat,id);
    if(c)out.push(c);
    else{ // 装备区牌
      const p=P(st,seat);
      for(const k of ['weapon','armor','plus','minus'])
        if(p.equip[k]&&p.equip[k].id===id)out.push(loseEquip(st,seat,k));
    }
  }
  return out;
}
function resumeChoose(st,pend,act){
  const R=pend.resume||{},seat=pend.actor,p=P(st,seat);
  const yes=act.option==='yes';
  switch(R.t){
    case 'gaipan': {
      if(yes&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        if(cards.length){
          st.discard.push(R.judge.card);
          R.judge.card=cards[0];
          log(st,`${p.name} 改判为 ${suitSym(cards[0])}${numSym(cards[0])}【${CARD_NAME[cards[0].type]}】。`);
          showCards(st,seat,cards,{action:'judge',label:'改判'});
          emit(st,'skill',seat,null,hasSkill(st,seat,'guidao')?'鬼道':'鬼才');
        }
      }
      break;
    }
    case 'tianxiang': {
      if(yes&&act.cardIds&&act.cardIds.length&&act.targets&&act.targets.length){
        const cards=takeCards(st,seat,act.cardIds);
        st.discard.push(...cards);
        log(st,`${p.name}（小乔）天香将伤害转移给 ${P(st,act.targets[0]).name}。`);
        showCards(st,seat,cards,{action:'discard',label:'天香',targets:[act.targets[0]]});
        emit(st,'skill',seat,null,'天香');
        R.dmg.tgt=act.targets[0];
        drawCards(st,act.targets[0],Math.max(0,P(st,act.targets[0]).maxHp-P(st,act.targets[0]).hp));
      }
      break;
    }
    case 'niepan': {
      if(yes){
        p.flags.niepanUsed=true;
        st.discard.push(...allCardsOf(p));
        p.hand=[];p.equip={weapon:null,armor:null,plus:null,minus:null};p.judge=[];
        p.hp=3;drawCards(st,seat,3);
        log(st,`${p.name}（庞统）涅槃，体力回复至3并摸三张牌。`);
        emit(st,'skill',seat,null,'涅槃');
      }
      break;
    }
    case 'afterDmg': return resumeAfterDamage(st,pend,act);
    case 'ganglieChoice': {
      if(act.option==='discard'&&act.cardIds&&act.cardIds.length>=2){
        const ganglieCards=takeCards(st,seat,act.cardIds.slice(0,2));
        st.discard.push(...ganglieCards);
        showCards(st,seat,ganglieCards,{action:'discard',label:'刚烈弃牌'});
        log(st,`${p.name} 弃置两张手牌。`);
      }else pushDamage(st,null,seat,1);
      break;
    }
    case 'cixiong': {
      if(act.option==='discard'&&p.hand.length){
        const c=act.cardIds&&act.cardIds.length?takeCards(st,seat,act.cardIds):[p.hand.splice(0,1)[0]];
        st.discard.push(...c);onLoseHand(st,seat);
        showCards(st,seat,c,{action:'discard',label:'雌雄双股剑弃牌'});
      }else drawCards(st,R.sha.src,1);
      break;
    }
    case 'liuli': {
      if(yes&&act.cardIds&&act.cardIds.length&&act.targets&&act.targets.length){
        const liuliCards=takeCards(st,seat,act.cardIds);
        st.discard.push(...liuliCards);
        showCards(st,seat,liuliCards,{action:'discard',label:'流离',targets:[act.targets[0]]});
        log(st,`${p.name}（大乔）流离将杀转移给 ${P(st,act.targets[0]).name}。`);
        emit(st,'skill',seat,null,'流离');
        R.sha.tgt=act.targets[0];R.sha.liuliAsked=true;R.sha.stage='armor';
      }
      break;
    }
    case 'xiangle': {
      if(yes&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        if(cards.length&&BASIC.includes(cards[0].type))st.discard.push(...cards);
        else{p.hand.push(...cards);R.sha.stage='done';log(st,'享乐：未弃基本牌，杀无效。');st.discard.push(R.sha.card);R.sha.stage='missDone'}
      }else{R.sha.stage='missDone';st.discard.push(R.sha.card);log(st,'享乐：杀无效。')}
      if(R.sha.stage==='missDone'){/* 标记完成：借 miss 阶段但不触发武器 */R.sha.needShan=0;R.sha.shanGot=0;R.sha.stage='done2'}
      break;
    }
    case 'bagua': {
      if(yes)pushJudge(st,seat,'bagua',{t:'bagua',sha:R.sha});
      else{R.sha.shanAskers=[R.sha.tgt];R.sha.stage='shan'}
      break;
    }
    case 'baguaTrick': {
      if(yes)pushJudge(st,seat,'bagua',{t:'baguaTrick',trick:R.trick});
      else{
        st.pending={kind:'shan',actor:seat,target:seat,need:1,context:'wanjian',
          prompt:'万箭齐发：请出【闪】，否则受1点伤害',deadline:Date.now()+25000,frame:R.trick};
        R.trick.stage='respWait';
      }
      break;
    }
    case 'lordShan': {
      R.sha.shanAskers=yes?[...R.helpers,R.sha.tgt]:[R.sha.tgt];
      R.sha.stage='shan';
      break;
    }
    case 'guanshi': {
      if(yes&&act.cardIds&&act.cardIds.length>=2){
        st.discard.push(...takeCards(st,seat,act.cardIds.slice(0,2)));
        log(st,`${p.name} 贯石斧弃两张牌，杀仍命中。`);
        showCards(st,seat,st.discard.slice(-2),{action:'discard',label:'贯石斧'});
        R.sha.stage='hit';
      }else{st.discard.push(R.sha.card);R.sha.stage='done2'}
      break;
    }
    case 'qinglong': {
      st.discard.push(R.sha.card);
      if(yes&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        if(cards.length){
          emit(st,'card',seat,'sha');
          showCards(st,seat,[cards[0]],{action:'play',label:'青龙偃月刀',targets:[R.sha.tgt],asType:'sha'});
          pushSha(st,seat,R.sha.tgt,cards[0],1,cards[0].type==='huosha'?'fire':cards[0].type==='leisha'?'thunder':'normal');
        }
      }
      R.sha.stage='done2';
      break;
    }
    case 'zhuque': if(yes){R.sha.nature='fire';log(st,`${p.name} 朱雀羽扇将杀改为火属性。`)}break;
    case 'hanbing': {
      if(yes){
        discardRandomCard(st,R.sha.tgt,{label:'寒冰剑弃牌'});discardRandomCard(st,R.sha.tgt,{label:'寒冰剑弃牌'});
        log(st,`${p.name} 寒冰剑弃置 ${P(st,R.sha.tgt).name} 两张牌。`);
        st.discard.push(R.sha.card);R.sha.stage='done2';
      }
      break;
    }
    case 'qilin': {
      if(yes){
        const t=P(st,R.sha.tgt);
        const slot=t.equip.plus?'plus':'minus';
        const c=loseEquip(st,R.sha.tgt,slot);
        if(c){st.discard.push(c);log(st,`${p.name} 麒麟弓弃置 ${t.name} 的【${CARD_NAME[c.type]}】。`);
          showCards(st,R.sha.tgt,[c],{action:'discard',label:'麒麟弓弃马'});}
      }
      break;
    }
    case 'lieren': if(yes)pushPindian(st,seat,R.sha.tgt,{t:'lieren'});break;
    case 'chaiShun': {
      const fr=R.trick,tgt=fr.targets[fr.idx],t=P(st,tgt);
      let c=null;
      if(act.option==='hand'&&t.hand.length)c=t.hand.splice(Math.floor(Math.random()*t.hand.length),1)[0];
      else if(act.option==='judge'&&t.judge.length)c=t.judge.splice(0,1)[0];
      else if(t.equip[act.option])c=loseEquip(st,tgt,act.option);
      if(c){
        if(fr.trick==='chai'){st.discard.push(c);log(st,`${p.name} 拆掉了 ${t.name} 的【${CARD_NAME[c.type]}】。`)}
        else{p.hand.push(c);log(st,`${p.name} 顺走了 ${t.name} 的一张牌。`)}
        showCards(st,seat,[c],{action:fr.trick==='chai'?'discard':'gain',
          label:fr.trick==='chai'?'过河拆桥':'顺手牵羊',targets:[tgt],hidden:act.option==='hand'});
        if(act.option==='hand')onLoseHand(st,tgt);
        // 屯田：邓艾失去牌判定
        if(hasSkill(st,tgt,'tuntian'))pushJudge(st,tgt,'tuntian',{t:'tuntian'});
      }
      fr.idx++;fr.stage='target';fr.baguaDone=false;
      break;
    }
    case 'huogongShow': {
      const fr=R.trick;
      const shown=p.hand.find(c=>c.id===(act.cardIds||[])[0])||p.hand[0];
      if(shown){
        log(st,`${p.name} 火攻展示手牌 ${suitSym(shown)}【${CARD_NAME[shown.type]}】。`);
        showCards(st,seat,[shown],{action:'show',label:'火攻展示'});
        askYesNo(st,fr.src,`【火攻】弃置一张${suitSym(shown)}手牌，对 ${p.name} 造成1点火焰伤害？`,
          {t:'huogongDiscard',trick:fr,suit:shown.suit},{needCards:[1,1]});
      }else{fr.idx++;fr.stage='target'}
      break;
    }
    case 'huogongDiscard': {
      const fr=R.trick,tgt=fr.targets[fr.idx];
      if(yes&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        if(cards.length&&cards[0].suit===R.suit){
          st.discard.push(...cards);
          showCards(st,seat,cards,{action:'discard',label:'火攻弃牌',targets:[tgt]});
          pushDamage(st,seat,tgt,1,'fire',null);
        }else p.hand.push(...cards);
      }
      fr.idx++;fr.stage='target';
      break;
    }
    case 'jiedao': {
      const fr=R.trick,holder=p,victim=fr.extra.victim;
      if(act.option==='sha'&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        if(cards.length&&canUseAs(st,seat,cards[0],'sha')){
          emit(st,'card',seat,'sha');
          showCards(st,seat,[cards[0]],{action:'play',label:'借刀出杀',targets:[victim],asType:'sha'});
          pushSha(st,seat,victim,cards[0],1,cards[0].type==='huosha'?'fire':cards[0].type==='leisha'?'thunder':'normal');
        }else if(cards.length)holder.hand.push(...cards);
      }else{
        const w=loseEquip(st,seat,'weapon');
        if(w){P(st,fr.src).hand.push(w);log(st,`${holder.name} 将武器【${CARD_NAME[w.type]}】交给 ${P(st,fr.src).name}。`);
          showCards(st,seat,[w],{action:'give',label:'交出武器',targets:[fr.src]});}
      }
      fr.idx++;fr.stage='target';
      break;
    }
    case 'pindianA': {
      const cards=takeCards(st,seat,act.cardIds&&act.cardIds.length?act.cardIds:[p.hand[0].id]);
      R.fr.cardA=cards[0];R.fr.stage='b';break;
    }
    case 'pindianB': {
      const cards=takeCards(st,seat,act.cardIds&&act.cardIds.length?act.cardIds:[p.hand[0].id]);
      R.fr.cardB=cards[0];R.fr.stage='result';break;
    }
    case 'quhuDamage': {
      if(act.targets&&act.targets.length)pushDamage(st,seat,act.targets[0],1);
      break;
    }
    case 'luoshenAgain': if(yes)pushJudge(st,seat,'luoshen',{t:'luoshen'});break;
    default: return resumeChoose2(st,pend,act);
  }
  return {ok:true};
}
function resumeAfterDamage(st,pend,act){
  const R=pend.resume,seat=pend.actor,p=P(st,seat),fr=R.dmg,yes=act.option==='yes';
  if(yes)emit(st,'skill',seat,null,{jianxiong:'奸雄',fankui:'反馈',ganglie:'刚烈',yiji:'遗计',
    fangzhu:'放逐',jieming:'节命',xinsheng:'新生',beige:'悲歌'}[R.skill]||R.skill);
  switch(R.skill){
    case 'jianxiong':
      if(yes&&fr.card){const jc=fr.card;p.hand.push(jc);fr.card=null;log(st,`${p.name}（曹操）奸雄获得造成伤害的牌。`);
        showCards(st,seat,[jc],{action:'gain',label:'奸雄获得'});}
      break;
    case 'fankui':
      if(yes&&fr.src!=null){const c=gainRandomCard(st,fr.src,seat,{label:'反馈获得'});if(c)log(st,`${p.name}（司马懿）反馈获得 ${P(st,fr.src).name} 一张牌。`)}
      break;
    case 'ganglie':
      if(yes)pushJudge(st,seat,'ganglie',{t:'ganglie',src:fr.src});
      break;
    case 'yiji': {
      if(yes){
        drawCards(st,seat,2);
        const to=act.targets&&act.targets.length?act.targets[0]:null;
        if(to!=null&&to!==seat&&p.hand.length>=2){
          P(st,to).hand.push(p.hand.pop(),p.hand.pop());
          log(st,`${p.name}（郭嘉）遗计摸两张并分配给 ${P(st,to).name}。`);
        }else log(st,`${p.name}（郭嘉）遗计摸两张牌。`);
      }
      break;
    }
    case 'fangzhu': {
      if(yes&&act.targets&&act.targets.length){
        const t=P(st,act.targets[0]);
        t.flipped=!t.flipped;
        const n=Math.max(0,p.maxHp-p.hp);
        drawCards(st,t.seat,n);
        log(st,`${p.name}（曹丕）放逐 ${t.name} 翻面并摸 ${n} 张牌。`);
      }
      break;
    }
    case 'jieming': {
      if(yes&&act.targets&&act.targets.length){
        const t=P(st,act.targets[0]);
        const n=Math.max(0,Math.min(t.maxHp,5)-t.hand.length);
        drawCards(st,t.seat,n);
        log(st,`${p.name}（荀彧）节命令 ${t.name} 摸 ${n} 张牌。`);
      }
      break;
    }
    case 'xinsheng': {
      if(yes){
        const rest=GENERALS.map(g=>g.id).filter(id=>!st.players.some(x=>x.general===id)&&!p.huashen.includes(id));
        if(rest.length){const id=rest[Math.floor(Math.random()*rest.length)];p.huashen.push(id);
          log(st,`${p.name}（左慈）新生获得化身【${genById(id).name}】。`)}
      }
      break;
    }
    case 'beige': {
      if(yes&&act.cardIds&&act.cardIds.length){
        const beigeCards=takeCards(st,seat,act.cardIds);
        st.discard.push(...beigeCards);
        showCards(st,seat,beigeCards,{action:'discard',label:'悲歌弃牌',targets:[fr.tgt]});
        pushJudge(st,fr.tgt,'beige',{t:'beige',tgt:fr.tgt});
      }
      break;
    }
  }
  return {ok:true};
}

// ---------- 响应处理 ----------
function applyPending(st,seat,act){
  const pend=st.pending,p=P(st,seat);
  if(pend.kind==='choose'){
    if(pend.needCards&&act.option!=='no'){
      const [mn,mx]=pend.needCards,n=(act.cardIds||[]).length;
      if(n<mn||n>mx)return err(`需选择 ${mn===mx?mn:mn+'-'+mx} 张牌`);
    }
    if(pend.needTargets&&act.option!=='no'){
      const [mn,mx]=pend.needTargets,n=(act.targets||[]).length;
      if(n<mn||n>mx)return err(`需选择 ${mn===mx?mn:mn+'-'+mx} 名目标`);
    }
    st.pending=null;
    const r=resumeChoose(st,pend,act);
    process(st);
    return r&&r.ok===false?r:{ok:true};
  }
  if(pend.kind==='discard'){
    const ids=act.cardIds||[];
    if(ids.length!==pend.need)return err(`需弃置 ${pend.need} 张牌`);
    const cards=takeCards(st,seat,ids);
    if(cards.length!==pend.need){p.hand.push(...cards);return err('弃牌数量不对')}
    log(st,`${p.name} 弃置 ${cards.length} 张牌。`);
    showCards(st,seat,cards,{action:'discard',label:'弃牌'});
    if(hasSkill(st,seat,'tuntian'))pushJudge(st,seat,'tuntian',{t:'tuntian'});
    st.pending=null;st.stage='end';st.stageStep=0;
    // 固政：其他角色弃牌阶段结束时，张昭张纮可令其获得弃置的一张、自己获得其余
    const zz=st.players.find(x=>x.alive&&x.seat!==seat&&hasSkill(st,x.seat,'guzheng'));
    if(zz&&cards.length>=2){
      ask(st,zz.seat,`【固政】选择一张还给 ${p.name}，其余弃牌归你`,
        [...cards.map(c=>({id:'c'+c.id,label:'还【'+CARD_NAME[c.type]+'】'})),
         {id:'no',label:'不发动'}],{t:'guzheng',from:seat,cards});
    }else st.discard.push(...cards);
    process(st);return {ok:true};
  }
  if(pend.kind==='wugu'){
    const fr=pend.frame;
    const i=fr.pool.findIndex(c=>c.id===act.cardId);
    if(i<0)return err('请选择五谷中的一张牌');
    const [c]=fr.pool.splice(i,1);
    p.hand.push(c);
    log(st,`${p.name} 五谷获得【${CARD_NAME[c.type]}】。`);
    showCards(st,seat,[c],{action:'gain',label:'五谷丰登获得'});
    st.pending=null;
    fr.idx++;fr.stage='target';fr.baguaDone=false;
    if(fr.idx>=fr.targets.length&&fr.pool.length)st.discard.push(...fr.pool.splice(0));
    process(st);return {ok:true};
  }
  if(pend.kind==='wuxie'){
    const fr=pend.frame;
    if(act.type==='respond'){
      const card=p.hand.find(c=>c.id===act.cardId);
      if(!card||!canUseAs(st,seat,card,'wuxie'))return err('请选择【无懈可击】');
      removeHandCard(st,seat,card.id);st.discard.push(card);
      fr.negated=!fr.negated;
      log(st,`${p.name} 使用【无懈可击】${fr.negated?'，锦囊将被抵消':'，抵消无懈'}。`);
      emit(st,'card',seat,'wuxie');
      showCards(st,seat,[card],{action:'respond',label:'无懈可击',targets:fr.wuxieTarget!=null?[fr.wuxieTarget]:[],asType:'wuxie'});
      fr.wuxieOrder=orderFrom(st,fr.src??seat).filter(s=>s!==seat&&findUsable(P(st,s),st,s,'wuxie'));
      fr.wuxieIdx=0;
      st.pending=null;process(st);return {ok:true};
    }
    if(act.type==='pass'){fr.wuxieIdx++;st.pending=null;process(st);return {ok:true}}
    return err('请选择无懈或放弃');
  }
  if(pend.kind==='shan'||pend.kind==='shaResp'){
    const needType=pend.kind==='shan'?'shan':'sha';
    const fr=pend.frame;
    if(act.type==='respond'){
      const card=p.hand.find(c=>c.id===act.cardId);
      if(!card||!canUseAs(st,seat,card,needType))return err(`请选择【${CARD_NAME[needType]}】`);
      removeHandCard(st,seat,card.id);st.discard.push(card);
      log(st,`${p.name} 打出【${CARD_NAME[needType]}】。`);
      emit(st,'card',seat,needType);
      showCards(st,seat,[card],{action:'respond',label:'响应',asType:needType});
      pend.need--;
      if(pend.need>0){pend.deadline=Date.now()+25000;return {ok:true}}
      st.pending=null;
      if(fr.f==='sha'){fr.shanGot=fr.needShan;fr.stage='miss'}
      else if(fr.f==='trick'&&pend.context==='juedou'){
        const d=fr.duel;[d.turn,d.other]=[d.other,d.turn];fr.stage='duel';
      }
      else if(fr.f==='trick'){fr.idx++;fr.stage='target';fr.baguaDone=false}
      process(st);return {ok:true};
    }
    if(act.type==='pass'){
      st.pending=null;
      if(fr.f==='sha'){
        fr.shanIdx++;
        if(fr.shanIdx<fr.shanAskers.length)fr.stage='shan';
        else fr.stage='hit';
      }else if(fr.f==='trick'&&pend.context==='juedou'){
        const d=fr.duel;
        log(st,`${p.name} 决斗认输。`);
        fr.idx++;fr.stage='target';
        pushDamage(st,d.other,d.turn,1,'normal',fr.card);
      }else if(fr.f==='trick'){
        const tgt=fr.targets[fr.idx];
        fr.idx++;fr.stage='target';fr.baguaDone=false;
        pushDamage(st,fr.src,tgt,1,'normal',null);
      }
      process(st);return {ok:true};
    }
    return err('请选择响应牌或放弃');
  }
  if(pend.kind==='dying'){
    const fr=pend.frame,t=P(st,fr.tgt);
    if(act.type==='respond'){
      const card=p.hand.find(c=>c.id===act.cardId);
      const asTao=card&&canUseAs(st,seat,card,'tao');
      const asJiu=card&&card.type==='jiu'&&seat===fr.tgt;
      if(!card||(!asTao&&!asJiu))return err('请选择桃（濒死者可用酒）');
      removeHandCard(st,seat,card.id);st.discard.push(card);
      let heal=1;
      const lord=lordSeat(st);
      if(fr.tgt===lord&&lordSkillActive(st,lord,'jiuyuan')&&p.kingdom==='wu'&&asTao)heal=2;
      t.hp+=heal; if(p.stats)p.stats.heal+=heal;
      fxEvent(st,fr.tgt,heal);
      log(st,`${p.name} 用【${CARD_NAME[card.type]}】救 ${t.name}，体力 ${t.hp}/${t.maxHp}。`);
      emit(st,'card',seat,asTao?'tao':'jiu');
      showCards(st,seat,[card],{action:'respond',label:'濒死救援',targets:[fr.tgt],asType:asTao?'tao':'jiu'});
      if(t.hp>0){st.pending=null;log(st,`${t.name} 脱离濒死。`);process(st)}
      else pend.need=1-t.hp;
      return {ok:true};
    }
    if(act.type==='pass'){fr.idx++;st.pending=null;process(st);return {ok:true}}
    return err('请选择桃或放弃');
  }
  return err('未知响应');
}

// ---------- 出牌 ----------
function playCard(st,seat,act){
  const p=P(st,seat);
  const card=p.hand.find(c=>c.id===act.cardId);
  if(!card)return err('手牌不存在');
  let as=act.as||card.type;
  if(isShaType(card.type)&&as==='sha')as=card.type;
  if(!canUseAs(st,seat,card,as)&&!(isShaType(as)&&canUseAs(st,seat,card,'sha')))
    return err('这张牌不能这样用');
  const targets=act.targets&&act.targets.length?act.targets:(act.target!=null?[act.target]:[]);
  const target=targets.length?P(st,targets[0]):null;
  // 校验
  if(isShaType(as)){
    if(p.flags.tianyiLose)return err('天义失败，本回合不能使用杀');
    if(st.shaCount>=shaLimit(st,seat))return err('本回合杀已用完');
    if(!targets.length)return err('请选择目标');
    const maxT=(p.equip.weapon&&p.equip.weapon.type==='fangtian'&&p.hand.length===1)?3:(p.flags.tianyiWin?2:1);
    if(targets.length>maxT)return err('目标过多');
    for(const ts of targets){
      const t=P(st,ts);
      if(!t||!t.alive||ts===seat)return err('目标无效');
      if(distance(st,seat,ts)>attackRange(st,seat)&&!p.flags.tianyiWin)return err('目标不在攻击范围内');
      if(hasSkill(st,ts,'kongcheng')&&t.hand.length===0)return err('空城不能被杀');
    }
  }
  if(['juedou','chai','shun','huogong'].includes(as)){
    if(!target||!target.alive||targets[0]===seat)return err('请选择目标');
    if(as==='juedou'&&hasSkill(st,targets[0],'kongcheng')&&target.hand.length===0)return err('空城不能被决斗');
    if((as==='chai'||as==='shun')&&allCardsOf(target).length===0)return err('目标没有牌');
    if(as==='shun'&&distance(st,seat,targets[0])>1&&!hasSkill(st,seat,'qicai'))return err('顺手牵羊距离须为1');
    if(as==='huogong'&&target.hand.length===0)return err('目标无手牌');
  }
  if(as==='jiedao'){
    if(targets.length<2)return err('借刀杀人需选持刀者和被杀者');
    const holder=P(st,targets[0]);
    if(!holder||!holder.equip.weapon)return err('持刀者没有武器');
    if(targets[0]===seat||targets[1]===targets[0])return err('目标无效');
  }
  if(as==='tao'&&p.hp>=p.maxHp)return err('体力已满');
  if(as==='jiu'&&st.jiuUsed)return err('酒每回合限一次');
  if(['shan','wuxie'].includes(as))return err('这张牌只能在响应时使用');
  if(['lebusishu','bingliang'].includes(as)){
    if(!target||!target.alive||targets[0]===seat)return err('请选择目标');
    if(target.judge.some(c=>c.type===as))return err('目标判定区已有此牌');
    if(as==='bingliang'&&distance(st,seat,targets[0])>1&&!hasSkill(st,seat,'qicai'))return err('兵粮寸断距离须为1');
  }
  if(as==='shandian'&&p.judge.some(c=>c.type==='shandian'))return err('判定区已有闪电');
  if(as==='tiesuo'&&targets.length>2)return err('铁索连环至多选两名角色');

  removeHandCard(st,seat,card.id);
  if(TRICKS.includes(as)&&hasSkill(st,seat,'jizhi')){
    drawCards(st,seat,1);log(st,`${p.name}（黄月英）集智摸一张牌。`);
  }
  const slot=equipSlot(card.type);
  if(slot&&as===card.type){
    const old=p.equip[slot];
    if(old){st.discard.push(old);if(hasSkill(st,seat,'xiaoji'))drawCards(st,seat,2)}
    p.equip[slot]=card;
    log(st,`${p.name} 装备了【${CARD_NAME[card.type]}】。`);
    emit(st,'card',seat,card.type);
    showCards(st,seat,[card],{action:'equip',label:'装备'});
    // 白银狮子失去时回复（替换时）
    if(old&&old.type==='baiyin'&&p.hp<p.maxHp){p.hp++;log(st,`${p.name} 失去白银狮子，回复1点体力。`)}
    if(hasSkill(st,seat,'zhijian')){/* 直谏是主动技能，见技能按钮 */}
    process(st);return {ok:true};
  }
  emit(st,'card',seat,as);
  showCards(st,seat,[card],{action:'play',targets:as==='jiedao'?targets.slice(0,2):targets,asType:as});
  switch(true){
    case isShaType(as):{
      st.shaCount++;
      const nature=as==='huosha'?'fire':as==='leisha'?'thunder':'normal';
      let dmg=1+st.jiuBoost+(p.flags.luoyi?1:0);st.jiuBoost=0;
      const needShan=(hasSkill(st,seat,'wushuang')?2:1);
      for(const ts of [...targets].reverse()){
        let ns=needShan;
        if(hasSkill(st,seat,'roulin')&&FEMALE.has(genOf(P(st,ts)).id))ns=Math.max(ns,2);
        if(hasSkill(st,ts,'roulin')&&FEMALE.has(genOf(p).id))ns=Math.max(ns,2);
        pushSha(st,seat,ts,card,dmg,nature,{needShan:ns});
      }
      // 铁骑判定 / 烈弓（对第一个目标）
      const fr=st.stack[st.stack.length-1];
      if(hasSkill(st,seat,'tieqi'))pushJudge(st,seat,'tieqi',{t:'tieqi',sha:fr});
      else if(hasSkill(st,seat,'liegong')){
        const t=P(st,targets[0]);
        if(t.hand.length>=t.hp||t.hand.length<=attackRange(st,seat)){
          askYesNo(st,seat,'【烈弓】令目标不能出【闪】？',{t:'liegong',sha:fr});
        }
      }
      log(st,`${p.name} 对 ${targets.map(s=>P(st,s).name).join('、')} 使用【${CARD_NAME[as]}】。`);
      break;
    }
    case as==='tao':
      p.hp++;fxEvent(st,seat,1);st.discard.push(card);
      if(p.stats)p.stats.heal++; log(st,`${p.name} 吃桃回复1点体力（${p.hp}/${p.maxHp}）。`);
      if(p.buqu.length){st.discard.push(...p.buqu.splice(0))}
      break;
    case as==='jiu':
      st.jiuUsed=true;st.jiuBoost=1;st.discard.push(card);
      log(st,`${p.name} 喝酒，下一张杀伤害+1。`);
      break;
    case as==='tiesuo'&&targets.length===0:
      st.discard.push(card);drawCards(st,seat,1);
      log(st,`${p.name} 铁索连环重铸，摸一张牌。`);
      break;
    case ['juedou','chai','shun','huogong','lebusishu','bingliang'].includes(as):
      st.discard.push(card);
      log(st,`${p.name} 对 ${target.name} 使用【${CARD_NAME[as]}】。`);
      pushTrick(st,as,seat,card,targets);
      break;
    case as==='jiedao':
      st.discard.push(card);
      log(st,`${p.name} 对 ${P(st,targets[0]).name} 使用【借刀杀人】，目标 ${P(st,targets[1]).name}。`);
      pushTrick(st,as,seat,card,[targets[0]],{victim:targets[1]});
      break;
    case as==='shandian':
      log(st,`${p.name} 使用【闪电】。`);
      pushTrick(st,as,seat,card,[seat]);
      break;
    case as==='tiesuo':
      st.discard.push(card);
      log(st,`${p.name} 使用【铁索连环】。`);
      pushTrick(st,as,seat,card,targets);
      break;
    case ['nanman','wanjian','taoyuan','wugu','wuzhong'].includes(as):{
      st.discard.push(card);
      log(st,`${p.name} 使用【${CARD_NAME[as]}】。`);
      let tgts;
      if(as==='wuzhong')tgts=[seat];
      else if(as==='taoyuan'||as==='wugu')tgts=orderFrom(st,seat);
      else tgts=orderFrom(st,seat).filter(s=>s!==seat);
      let pool=null;
      if(as==='wugu'){
        pool=[];
        for(let i=0;i<tgts.length;i++){
          if(!st.deck.length)st.deck=shuffle(st.discard.splice(0));
          if(st.deck.length)pool.push(st.deck.pop());
        }
        log(st,`五谷丰登亮出 ${pool.map(c=>CARD_NAME[c.type]).join('、')}。`);
      }
      pushTrick(st,as,seat,card,tgts,{pool});
      break;
    }
    default: p.hand.push(card);return err('不能这样出牌');
  }
  process(st);
  return {ok:true};
}

// ---------- 主动技能 ----------
export function mySkillsFor(st,seat){
  if(st.phase!=='playing'||st.pending||st.turnSeat!==seat||st.stage!=='play')return [];
  const p=P(st,seat),out=[];
  const add=(id,name,needCards,needTargets,hint)=>out.push({id,name,needCards,needTargets,hint});
  if(hasSkill(st,seat,'rende')&&p.hand.length)add('rende','仁德',[1,99],[1,1],'选任意张手牌交给一名角色');
  if(hasSkill(st,seat,'zhiheng')&&!p.used.zhiheng&&p.hand.length)add('zhiheng','制衡',[1,99],[0,0],'弃任意张摸等量');
  if(hasSkill(st,seat,'kurou'))add('kurou','苦肉',[0,0],[0,0],'失去1点体力摸两张');
  if(hasSkill(st,seat,'fanjian')&&!p.used.fanjian&&p.hand.length)add('fanjian','反间',[0,0],[1,1],'令一名角色猜花色抽你一张牌');
  if(hasSkill(st,seat,'lijian')&&!p.used.lijian&&p.hand.length)add('lijian','离间',[1,1],[2,2],'弃一张牌令两名男性决斗');
  if(hasSkill(st,seat,'jieyin')&&!p.used.jieyin&&p.hand.length>=2)add('jieyin','结姻',[2,2],[1,1],'弃两张手牌与一名男性各回复1点');
  if(hasSkill(st,seat,'qingnang')&&!p.used.qingnang&&p.hand.some(isRed))add('qingnang','青囊',[1,1],[1,1],'弃一张红色手牌令一名角色回复1点');
  if(hasSkill(st,seat,'zhijian')&&p.hand.some(c=>equipSlot(c.type)))add('zhijian','直谏',[1,1],[1,1],'将一张装备牌置入其他角色装备区并摸一张');
  if(hasSkill(st,seat,'qiangxi')&&!p.used.qiangxi)add('qiangxi','强袭',[0,1],[1,1],'失去1点体力或弃武器，对攻击范围内角色造成1点伤害');
  if(hasSkill(st,seat,'quhu')&&!p.used.quhu&&p.hand.length)add('quhu','驱虎',[0,0],[1,1],'与体力比你多的角色拼点');
  if(hasSkill(st,seat,'tianyi')&&!p.used.tianyi&&p.hand.length)add('tianyi','天义',[0,0],[1,1],'与一名角色拼点');
  if(hasSkill(st,seat,'tiaoxin')&&!p.used.tiaoxin)add('tiaoxin','挑衅',[0,0],[1,1],'令攻击范围内含你的角色对你出杀或弃牌');
  if(hasSkill(st,seat,'luanwu')&&!p.flags.luanwuUsed)add('luanwu','乱武',[0,0],[0,0],'限定技：其他角色对距离最近者出杀或失去1点体力');
  if(hasSkill(st,seat,'dimeng')&&!p.used.dimeng&&p.hand.length)add('dimeng','缔盟',[0,99],[2,2],'弃等同两名角色手牌差的牌，交换其手牌');
  if(hasSkill(st,seat,'guhuo')&&p.hand.length)add('guhuo','蛊惑',[1,1],[0,2],'扣置一张手牌声明为基本/锦囊牌使用');
  if(hasSkill(st,seat,'luanji')&&p.hand.length>=2)add('luanji','乱击',[2,2],[0,0],'两张同花色手牌当万箭齐发');
  if(p.huashen.length)add('huashen','化身',[0,0],[0,0],'更换化身技能');
  const lord=lordSeat(st);
  if(lord!==seat&&lordSkillActive(st,lord,'huangtian')&&p.kingdom==='qun'&&
     p.hand.some(c=>c.type==='shan'||c.type==='shandian')&&!p.used.huangtian)
    add('huangtian','黄天',[1,1],[0,0],'将一张闪或闪电交给主公张角');
  if(lord!==seat&&lordSkillActive(st,lord,'zhiba')&&p.kingdom==='wu'&&p.hand.length&&P(st,lord).hand.length&&!p.used.zhiba)
    add('zhiba','制霸',[0,0],[0,0],'与主公孙策拼点，赢家获得拼点牌');
  return out;
}
function applySkill(st,seat,act){
  const p=P(st,seat),skill=act.skill;
  const cards=act.cardIds||[],targets=act.targets||(act.target!=null?[act.target]:[]);
  const emitSkill=name=>emit(st,'skill',seat,null,name);
  switch(skill){
    case 'rende':{
      if(!cards.length||!targets.length)return err('仁德需选牌和目标');
      const cs=takeCards(st,seat,cards);
      P(st,targets[0]).hand.push(...cs);
      p.flags.rendeGiven=(p.flags.rendeGiven||0)+cs.length;
      log(st,`${p.name} 仁德将 ${cs.length} 张牌交给 ${P(st,targets[0]).name}。`);
      showCards(st,seat,cs,{action:'give',label:'仁德',targets:[targets[0]],hidden:true});
      emitSkill('仁德');
      if(p.flags.rendeGiven>=2&&!p.flags.rendeHealed&&p.hp<p.maxHp){
        p.hp++;p.flags.rendeHealed=true;log(st,`${p.name} 仁德回复1点体力。`);
      }
      break;
    }
    case 'zhiheng':{
      if(p.used.zhiheng)return err('制衡每回合限一次');
      const cs=takeCards(st,seat,cards);
      if(!cs.length)return err('至少弃一张');
      p.used.zhiheng=true;st.discard.push(...cs);drawCards(st,seat,cs.length);
      showCards(st,seat,cs,{action:'discard',label:'制衡弃牌'});
      log(st,`${p.name} 制衡弃 ${cs.length} 摸 ${cs.length}。`);emitSkill('制衡');
      break;
    }
    case 'kurou':{
      log(st,`${p.name}（黄盖）苦肉，失去1点体力摸两张牌。`);emitSkill('苦肉');
      drawCards(st,seat,2);
      pushDamage(st,seat,seat,1,'normal',null,{loseHp:true}); // 苦肉失去体力，非伤害
      break;
    }
    case 'fanjian':{
      if(p.used.fanjian||!targets.length)return err('反间不可用');
      p.used.fanjian=true;emitSkill('反间');
      ask(st,targets[0],'【反间】猜测周瑜一张手牌的花色',
        [{id:'spade',label:'♠黑桃'},{id:'heart',label:'♥红桃'},{id:'club',label:'♣梅花'},{id:'diamond',label:'♦方块'}],
        {t:'fanjian',from:seat});
      break;
    }
    case 'lijian':{
      if(p.used.lijian||cards.length!==1||targets.length!==2)return err('离间需弃一张牌选两名男性');
      if(targets.some(s=>FEMALE.has(genOf(P(st,s)).id)))return err('离间目标须为男性');
      p.used.lijian=true;
      const lijianCards=takeCards(st,seat,cards);
      st.discard.push(...lijianCards);
      showCards(st,seat,lijianCards,{action:'discard',label:'离间弃牌',targets});
      log(st,`${p.name}（貂蝉）离间 ${P(st,targets[0]).name} 与 ${P(st,targets[1]).name} 决斗。`);
      emitSkill('离间');
      pushTrick(st,'juedou',targets[0],null,[targets[1]]);
      break;
    }
    case 'jieyin':{
      if(p.used.jieyin||cards.length!==2||!targets.length)return err('结姻需弃两张手牌选一名男性');
      const t=P(st,targets[0]);
      if(FEMALE.has(genOf(t).id))return err('结姻目标须为男性');
      if(p.hp>=p.maxHp&&t.hp>=t.maxHp)return err('双方体力已满');
      p.used.jieyin=true;
      const jieyinCards=takeCards(st,seat,cards);
      st.discard.push(...jieyinCards);
      showCards(st,seat,jieyinCards,{action:'discard',label:'结姻弃牌',targets:[targets[0]]});
      if(p.hp<p.maxHp){p.hp++;fxEvent(st,seat,1)}
      if(t.hp<t.maxHp){t.hp++;fxEvent(st,targets[0],1)}
      log(st,`${p.name}（孙尚香）结姻，与 ${t.name} 各回复1点体力。`);emitSkill('结姻');
      break;
    }
    case 'qingnang':{
      if(p.used.qingnang||cards.length!==1||!targets.length)return err('青囊不可用');
      const card=p.hand.find(c=>c.id===cards[0]);
      if(!card||!isRed(card))return err('青囊需弃红色手牌');
      const t=P(st,targets[0]);
      if(t.hp>=t.maxHp)return err('目标无需治疗');
      p.used.qingnang=true;
      const qingnangCards=takeCards(st,seat,cards);
      st.discard.push(...qingnangCards);
      showCards(st,seat,qingnangCards,{action:'discard',label:'青囊弃牌',targets:[targets[0]]});
      t.hp++;if(p.stats)p.stats.heal++;fxEvent(st,targets[0],1);log(st,`${p.name}（华佗）青囊令 ${t.name} 回复1点体力。`);emitSkill('青囊');
      break;
    }
    case 'zhijian':{
      if(cards.length!==1||!targets.length)return err('直谏需选装备牌和目标');
      const card=p.hand.find(c=>c.id===cards[0]);
      const slot=card&&equipSlot(card.type);
      if(!slot)return err('直谏需选装备牌');
      const t=P(st,targets[0]);
      removeHandCard(st,seat,card.id);
      if(t.equip[slot])st.discard.push(t.equip[slot]);
      t.equip[slot]=card;drawCards(st,seat,1);
      log(st,`${p.name} 直谏将【${CARD_NAME[card.type]}】置入 ${t.name} 装备区并摸一张牌。`);
      showCards(st,seat,[card],{action:'equip',label:'直谏',targets:[targets[0]]});
      emitSkill('直谏');
      break;
    }
    case 'qiangxi':{
      if(p.used.qiangxi||!targets.length)return err('强袭不可用');
      if(distance(st,seat,targets[0])>attackRange(st,seat))return err('目标不在攻击范围内');
      p.used.qiangxi=true;emitSkill('强袭');
      if(cards.length){
        const cs=takeCards(st,seat,cards);
        st.discard.push(...cs);
        showCards(st,seat,cs,{action:'discard',label:'强袭弃牌',targets:[targets[0]]});
        log(st,`${p.name}（典韦）强袭弃置武器。`);
        pushDamage(st,seat,targets[0],1);
      }else{
        log(st,`${p.name}（典韦）强袭失去1点体力。`);
        pushDamage(st,seat,targets[0],1);
        pushDamage(st,seat,seat,1,'normal',null,{loseHp:true});
      }
      break;
    }
    case 'quhu':{
      if(p.used.quhu||!targets.length)return err('驱虎不可用');
      if(P(st,targets[0]).hp<=p.hp)return err('驱虎目标体力须比你多');
      p.used.quhu=true;emitSkill('驱虎');
      pushPindian(st,seat,targets[0],{t:'quhu'});
      break;
    }
    case 'tianyi':{
      if(p.used.tianyi||!targets.length)return err('天义不可用');
      p.used.tianyi=true;emitSkill('天义');
      pushPindian(st,seat,targets[0],{t:'tianyi'});
      break;
    }
    case 'tiaoxin':{
      if(p.used.tiaoxin||!targets.length)return err('挑衅不可用');
      const t=P(st,targets[0]);
      if(distance(st,targets[0],seat)>attackRange(st,targets[0]))return err('目标攻击范围内没有你');
      p.used.tiaoxin=true;emitSkill('挑衅');
      ask(st,targets[0],`【挑衅】对 ${p.name} 使用【杀】，或弃置一张牌`,
        [{id:'sha',label:'出杀'},{id:'discard',label:'弃置一张牌'}],
        {t:'tiaoxin',from:seat},{needCards:[0,1]});
      break;
    }
    case 'luanwu':{
      if(p.flags.luanwuUsed)return err('乱武限定技已用');
      p.flags.luanwuUsed=true;emitSkill('乱武');
      log(st,`${p.name}（贾诩）发动乱武！`);
      const order=orderFrom(st,seat).filter(s=>s!==seat);
      st.stack.push({f:'trick',trick:'luanwu',src:seat,card:null,targets:order,idx:0,stage:'luanwu',extra:{}});
      break;
    }
    case 'dimeng':{
      if(p.used.dimeng||targets.length!==2)return err('缔盟需选两名角色');
      const [a,b]=targets.map(s=>P(st,s));
      const diff=Math.abs(a.hand.length-b.hand.length);
      if(cards.length!==diff)return err(`缔盟需弃 ${diff} 张牌`);
      p.used.dimeng=true;
      const dimengCards=takeCards(st,seat,cards);
      st.discard.push(...dimengCards);
      showCards(st,seat,dimengCards,{action:'discard',label:'缔盟弃牌',targets});
      [a.hand,b.hand]=[b.hand,a.hand];
      log(st,`${p.name}（鲁肃）缔盟，交换 ${a.name} 与 ${b.name} 的手牌。`);emitSkill('缔盟');
      break;
    }
    case 'guhuo':{
      if(cards.length!==1)return err('蛊惑需扣置一张手牌');
      const card=p.hand.find(c=>c.id===cards[0]);
      if(!card)return err('手牌不存在');
      ask(st,seat,'【蛊惑】声明此牌为',[
        {id:'sha',label:'杀'},{id:'tao',label:'桃'},{id:'wuzhong',label:'无中生有'},
        {id:'nanman',label:'南蛮入侵'},{id:'wanjian',label:'万箭齐发'},{id:'juedou',label:'决斗'},
        {id:'chai',label:'过河拆桥'},{id:'shun',label:'顺手牵羊'},{id:'huogong',label:'火攻'},
        {id:'tiesuo',label:'铁索连环'}],
        {t:'guhuoDeclare',cardId:card.id,targets});
      break;
    }
    case 'luanji':{
      if(cards.length!==2)return err('乱击需两张同花色手牌');
      const cs=cards.map(id=>p.hand.find(c=>c.id===id));
      if(cs.some(c=>!c)||cs[0].suit!==cs[1].suit)return err('乱击需两张同花色手牌');
      takeCards(st,seat,cards);
      st.discard.push(...cs);
      log(st,`${p.name}（袁绍）乱击，将两张牌当【万箭齐发】。`);emitSkill('乱击');
      emit(st,'card',seat,'wanjian');
      showCards(st,seat,cs,{action:'play',label:'乱击·万箭齐发'});
      pushTrick(st,'wanjian',seat,cs[0],orderFrom(st,seat).filter(s=>s!==seat));
      break;
    }
    case 'huashen':{
      const opts=[];
      for(const gid of p.huashen)
        for(const s of genById(gid).skills)
          opts.push({id:s.id,label:`${genById(gid).name}·${s.name}`});
      if(!opts.length)return err('无化身技能');
      ask(st,seat,'【化身】选择要使用的技能',opts,{t:'huashenPick'});
      break;
    }
    case 'huangtian':{
      if(cards.length!==1)return err('黄天需选一张闪或闪电');
      const lord=lordSeat(st);
      const cs=takeCards(st,seat,cards);
      if(!cs.length||!['shan','shandian'].includes(cs[0].type)){p.hand.push(...cs);return err('只能交闪或闪电')}
      p.used.huangtian=true;
      P(st,lord).hand.push(cs[0]);
      log(st,`${p.name} 黄天将一张牌交给主公。`);emitSkill('黄天');
      showCards(st,seat,cs,{action:'give',label:'黄天',targets:[lord],hidden:true});
      break;
    }
    case 'zhiba':{
      const lord=lordSeat(st);
      p.used.zhiba=true;emitSkill('制霸');
      pushPindian(st,seat,lord,{t:'zhiba',keepCards:true});
      break;
    }
    default: return err('未知技能');
  }
  process(st);
  return {ok:true};
}

// ---------- 回合阶段 ----------
function beginTurn(st,seat){
  st.turnSeat=seat;st.stage='begin';st.stageStep=0;
  st.shaCount=0;st.jiuUsed=false;st.jiuBoost=0;
  st.turnFlags={skipPlay:false,skipDraw:false,skipJudge:false,skipDiscard:false,drawMod:0,luoyi:false};
  const p=P(st,seat);
  p.used={};p.flags.rendeGiven=0;p.flags.rendeHealed=false;
  p.flags.tianyiWin=false;p.flags.tianyiLose=false;p.flags.shuangxiongColor=null;
  st.turnCount++;
  log(st,`—— ${p.name}（${genName(p)}）的回合。`);
  if(p.flipped){
    p.flipped=false;
    log(st,`${p.name} 翻面，跳过此回合。`);
    st.stage='next';return;
  }
  // 觉醒技
  if(hasSkill(st,seat,'hunzi')&&p.hp===1&&!p.flags.hunzi){
    p.flags.hunzi=true;p.maxHp=Math.max(1,p.maxHp-1);p.hp=Math.min(p.hp,p.maxHp);
    p.gainedSkills.push('yingzi','yinghun');
    log(st,`${p.name}（孙策）魂姿觉醒，获得英姿与英魂。`);emit(st,'skill',seat,null,'魂姿');
  }
  if(hasSkill(st,seat,'zhiji')&&p.hand.length===0&&!p.flags.zhiji){
    p.flags.zhiji=true;p.maxHp=Math.max(1,p.maxHp-1);
    if(p.hp<p.maxHp)p.hp++;else drawCards(st,seat,2);
    p.gainedSkills.push('guanxing');
    log(st,`${p.name}（姜维）志继觉醒，获得观星。`);emit(st,'skill',seat,null,'志继');
  }
  if(hasSkill(st,seat,'ruoyu')&&p.role==='lord'&&
     p.hp===Math.min(...st.players.filter(x=>x.alive).map(x=>x.hp))&&!p.flags.ruoyu){
    p.flags.ruoyu=true;p.maxHp+=1;p.hp+=1;p.gainedSkills.push('jijiang');
    log(st,`${p.name}（刘禅）若愚觉醒，获得激将。`);emit(st,'skill',seat,null,'若愚');
  }
  if(hasSkill(st,seat,'zaoxian')&&p.tian.length>=3&&!p.flags.zaoxian){
    p.flags.zaoxian=true;p.gainedSkills.push('jixi');
    log(st,`${p.name}（邓艾）凿险觉醒，获得急袭。`);emit(st,'skill',seat,null,'凿险');
  }
}
function nextTurn(st){
  if(st.phase!=='playing')return;
  if(st.extraTurns.length){beginTurn(st,st.extraTurns.shift());return}
  const alive=aliveSeats(st);
  const i=alive.indexOf(st.turnSeat);
  const next=alive[(i+1)%alive.length];
  if(next===lordSeat(st))st.round++;
  beginTurn(st,next);
}
function stepStage(st){
  const seat=st.turnSeat,p=P(st,seat);
  if(!p.alive){st.stage='next'}
  switch(st.stage){
    case 'next': nextTurn(st);return true;
    case 'begin': {
      // 准备阶段技能队列
      if(st.stageStep===0){
        st.beginQueue=[];
        if(hasSkill(st,seat,'guanxing'))st.beginQueue.push('guanxing');
        if(hasSkill(st,seat,'luoshen'))st.beginQueue.push('luoshen');
        if(hasSkill(st,seat,'yinghun')&&p.hp<p.maxHp)st.beginQueue.push('yinghun');
        if(hasSkill(st,seat,'shensu'))st.beginQueue.push('shensu');
        if(hasSkill(st,seat,'jushou'))st.beginQueue.push('jushou');
        if(hasSkill(st,seat,'qiaobian'))st.beginQueue.push('qiaobian');
        if(p.huashen.length)st.beginQueue.push('huashenChange');
        st.stageStep=1;
      }
      const sk=st.beginQueue&&st.beginQueue.shift();
      if(sk){askBeginSkill(st,seat,sk);return true}
      st.stage=st.turnFlags.skipJudge?'draw':'judge';st.stageStep=0;return true;
    }
    case 'judge': {
      if(p.judge.length){
        const card=p.judge[p.judge.length-1];
        st.stack.push({f:'delayed',seat,card,stage:'wuxieSetup'});
        return true;
      }
      st.stage='draw';st.stageStep=0;return true;
    }
    case 'draw': {
      if(st.stageStep===0){
        st.stageStep=1;
        if(st.turnFlags.skipDraw){log(st,`${p.name} 跳过摸牌阶段。`);st.stage='play';return true}
        if(hasSkill(st,seat,'zaiqi')&&p.hp<p.maxHp){
          askYesNo(st,seat,'【再起】放弃摸牌，改为判定：每张红桃回复1点体力？',{t:'zaiqi'});
          return true;
        }
        if(hasSkill(st,seat,'tuxi')){
          const targets=aliveSeats(st).filter(s=>s!==seat&&P(st,s).hand.length);
          if(targets.length){
            askYesNo(st,seat,'【突袭】放弃摸牌，获得至多两名角色各一张手牌？',
              {t:'tuxi'},{needTargets:[0,2],targetSeats:targets});
            return true;
          }
        }
        if(hasSkill(st,seat,'shuangxiong')){
          askYesNo(st,seat,'【双雄】放弃摸牌，判定并获得判定牌？',{t:'shuangxiong'});
          return true;
        }
        if(hasSkill(st,seat,'luoyi')){
          askYesNo(st,seat,'【裸衣】少摸一张牌，本回合杀/决斗伤害+1？',{t:'luoyi'});
          return true;
        }
      }
      // 实际摸牌
      let n=2+st.turnFlags.drawMod;
      if(hasSkill(st,seat,'yingzi'))n+=1;
      if(hasSkill(st,seat,'haoshi'))n+=2;
      if(st.turnFlags.luoyi)n-=1;
      if(n>0){drawCards(st,seat,n);log(st,`${p.name} 摸 ${n} 张牌。`)}
      if(hasSkill(st,seat,'haoshi')&&p.hand.length>5){
        const give=Math.floor(p.hand.length/2);
        ask(st,seat,`【好施】将 ${give} 张手牌交给一名其他角色`,
          [{id:'ok',label:'确认'}],{t:'haoshi',give},{needCards:[give,give],needTargets:[1,1],
           targetSeats:aliveSeats(st).filter(s=>s!==seat)});
        st.stage='play';return true;
      }
      st.stage='play';return true;
    }
    case 'play': {
      if(st.turnFlags.skipPlay){log(st,`${p.name} 跳过出牌阶段。`);st.stage='discard';st.stageStep=0;return true}
      return false; // 等待玩家出牌
    }
    case 'discard': {
      if(st.turnFlags.skipDiscard||(hasSkill(st,seat,'keji')&&st.shaCount===0)){
        if(hasSkill(st,seat,'keji')&&st.shaCount===0)log(st,`${p.name}（吕蒙）克己，跳过弃牌阶段。`);
        st.stage='end';st.stageStep=0;return true;
      }
      const need=p.hand.length-handLimit(st,seat);
      if(need>0){
        st.pending={kind:'discard',actor:seat,need,prompt:`弃牌阶段：弃置 ${need} 张手牌`,
          deadline:Date.now()+30000};
        return true;
      }
      st.stage='end';st.stageStep=0;return true;
    }
    case 'end': {
      if(st.stageStep===0){
        st.stageStep=1;
        if(hasSkill(st,seat,'biyue')){drawCards(st,seat,1);log(st,`${p.name}（貂蝉）闭月摸一张牌。`)}
        if(hasSkill(st,seat,'benghuai')&&p.hp>=Math.min(...st.players.filter(x=>x.alive).map(x=>x.hp))){
          ask(st,seat,'【崩坏】选择一项',[
            {id:'losehp',label:'失去1点体力'},{id:'losemax',label:'减1点体力上限'}],{t:'benghuai'});
          return true;
        }
        if(hasSkill(st,seat,'fangquan')&&!st.turnFlags.skipPlay&&p.hand.length){
          askYesNo(st,seat,'【放权】跳过出牌已过——将一张手牌交给一名角色，令其获得额外回合？',
            {t:'fangquan'},{needCards:[1,1],needTargets:[1,1],targetSeats:aliveSeats(st).filter(s=>s!==seat)});
          return true;
        }
      }
      st.stage='next';return true;
    }
    default: return false;
  }
}
function askBeginSkill(st,seat,sk){
  const p=P(st,seat);
  switch(sk){
    case 'guanxing':{
      const n=Math.min(5,aliveSeats(st).length);
      const top=st.deck.slice(-n).reverse();
      st.guanxingCards=top;
      ask(st,seat,`【观星】牌堆顶 ${n} 张：${top.map(c=>suitSym(c)+numSym(c)+CARD_NAME[c.type]).join('、')}。选要置于牌堆顶的牌（其余置底）`,
        [{id:'ok',label:'确认'}],{t:'guanxing',cards:top.map(c=>c.id)},
        {pool:top,needCards:[0,n]});
      break;
    }
    case 'luoshen':
      askYesNo(st,seat,'【洛神】判定：黑色获得判定牌并可重复？',{t:'luoshenStart'});
      break;
    case 'yinghun':
      ask(st,seat,'【英魂】选择一项',[
        {id:'drawX',label:`令一名角色摸 ${p.maxHp-p.hp} 张弃1张`},
        {id:'discardX',label:`令一名角色摸1张弃 ${p.maxHp-p.hp} 张`},
        {id:'no',label:'不发动'}],
        {t:'yinghun'},{needTargets:[0,1],targetSeats:aliveSeats(st).filter(s=>s!==seat)});
      break;
    case 'shensu':
      ask(st,seat,'【神速】选择一项',[
        {id:'s1',label:'跳过判定和摸牌，视为对一名角色使用杀'},
        {id:'s2',label:'跳过出牌阶段并弃一张装备，视为使用杀'},
        {id:'no',label:'不发动'}],
        {t:'shensu'},{needCards:[0,1],needTargets:[0,1],targetSeats:aliveSeats(st).filter(s=>s!==seat)});
      break;
    case 'jushou':
      askYesNo(st,seat,'【据守】跳过出牌阶段，摸三张牌并弃置一张手牌？',{t:'jushou'});
      break;
    case 'qiaobian':
      ask(st,seat,'【巧变】选择跳过一个阶段',[
        {id:'judge',label:'跳过判定阶段'},{id:'draw',label:'跳过摸牌阶段（改获得至多两名角色各一张手牌）'},
        {id:'play',label:'跳过出牌阶段（移动一张装备/判定牌）'},{id:'discard',label:'跳过弃牌阶段'},
        {id:'no',label:'不发动'}],
        {t:'qiaobian'},{needCards:[1,1],needTargets:[0,2],targetSeats:aliveSeats(st).filter(s=>s!==seat)});
      break;
    case 'huashenChange':{
      const opts=[{id:'keep',label:'保持当前化身技能'}];
      for(const gid of p.huashen)for(const s of genById(gid).skills)
        opts.push({id:s.id,label:`${genById(gid).name}·${s.name}`});
      ask(st,seat,'【化身】选择本回合使用的技能',opts,{t:'huashenPick'});
      break;
    }
  }
}

// ---------- 其余选择结算（回合技能/主动技能后续） ----------
function resumeChoose2(st,pend,act){
  const R=pend.resume||{},seat=pend.actor,p=P(st,seat),yes=act.option==='yes';
  switch(R.t){
    case 'liegong': if(yes)R.sha.cannotShan=true;break;
    case 'fanjian':{
      const from=P(st,R.from);
      if(!from.hand.length)break;
      const i=Math.floor(Math.random()*from.hand.length);
      const [c]=from.hand.splice(i,1);p.hand.push(c);onLoseHand(st,R.from);
      log(st,`${p.name} 反间猜${{spade:'♠',heart:'♥',club:'♣',diamond:'♦'}[act.option]}，抽到 ${suitSym(c)}【${CARD_NAME[c.type]}】。`);
      if(c.suit!==act.option)pushDamage(st,R.from,seat,1);
      break;
    }
    case 'tiaoxin':{
      if(act.option==='sha'&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        if(cards.length&&canUseAs(st,seat,cards[0],'sha')){
          emit(st,'card',seat,'sha');
          showCards(st,seat,[cards[0]],{action:'play',label:'挑衅出杀',targets:[R.from],asType:'sha'});
          pushSha(st,seat,R.from,cards[0],1,cards[0].type==='huosha'?'fire':cards[0].type==='leisha'?'thunder':'normal');
        }else if(cards.length)p.hand.push(...cards);
      }else if(p.hand.length||allCardsOf(p).length)discardRandomCard(st,seat);
      break;
    }
    case 'guhuoDeclare':{
      const card=p.hand.find(c=>c.id===R.cardId);
      if(!card)break;
      removeHandCard(st,seat,card.id);
      log(st,`${p.name}（于吉）蛊惑声明一张牌为【${CARD_NAME[act.option]}】。`);
      emit(st,'skill',seat,null,'蛊惑');
      const order=orderFrom(st,seat).filter(s=>s!==seat);
      st.stack.push({f:'trick',trick:'guhuo',src:seat,card,targets:order,idx:0,stage:'guhuo',
        extra:{declared:act.option,playTargets:R.targets||[],questioned:[]}});
      break;
    }
    case 'guhuoQuestion':{
      const fr=R.fr;
      if(act.option==='question')fr.extra.questioned.push(seat);
      fr.idx++;fr.stage='guhuo';
      break;
    }
    case 'huashenPick':{
      if(act.option&&act.option!=='keep'){
        p.huashenSkill=act.option;
        log(st,`${p.name}（左慈）化身技能切换。`);
      }
      break;
    }
    case 'guanxing':{
      const topIds=R.cards;
      const keep=(act.cardIds||[]).filter(id=>topIds.includes(id));
      const topCards=topIds.map(id=>st.deck.find(c=>c.id===id)).filter(Boolean);
      st.deck=st.deck.filter(c=>!topIds.includes(c.id));
      const toTop=topCards.filter(c=>keep.includes(c.id));
      const toBottom=topCards.filter(c=>!keep.includes(c.id));
      st.deck=[...toBottom,...st.deck,...toTop.reverse()];
      log(st,`${p.name}（诸葛亮）观星，${toTop.length} 张置顶、${toBottom.length} 张置底。`);
      emit(st,'skill',seat,null,'观星');
      break;
    }
    case 'luoshenStart': if(yes)pushJudge(st,seat,'luoshen',{t:'luoshen'});break;
    case 'yinghun':{
      if(act.option!=='no'&&act.targets&&act.targets.length){
        const t=P(st,act.targets[0]),x=p.maxHp-p.hp;
        emit(st,'skill',seat,null,'英魂');
        if(act.option==='drawX'){drawCards(st,t.seat,x);discardRandomCard(st,t.seat)}
        else{drawCards(st,t.seat,1);for(let i=0;i<x;i++)discardRandomCard(st,t.seat)}
        log(st,`${p.name}（孙坚）英魂对 ${t.name} 生效。`);
      }
      break;
    }
    case 'shensu':{
      if(act.option==='s1'&&act.targets&&act.targets.length){
        st.turnFlags.skipJudge=true;st.turnFlags.skipDraw=true;
        emit(st,'skill',seat,null,'神速');
        log(st,`${p.name}（夏侯渊）神速，视为对 ${P(st,act.targets[0]).name} 使用【杀】。`);
        emit(st,'card',seat,'sha');
        showCards(st,seat,[{id:-1,type:'sha',suit:'spade',num:1}],{action:'play',label:'神速出杀',targets:[act.targets[0]]});
        pushSha(st,seat,act.targets[0],{id:-1,type:'sha',suit:'spade',num:1},1,'normal');
      }else if(act.option==='s2'&&act.targets&&act.targets.length){
        st.turnFlags.skipPlay=true;
        const eq=Object.keys(p.equip).find(k=>p.equip[k]);
        if(eq)st.discard.push(loseEquip(st,seat,eq));
        emit(st,'skill',seat,null,'神速');
        emit(st,'card',seat,'sha');
        showCards(st,seat,[{id:-1,type:'sha',suit:'spade',num:1}],{action:'play',label:'神速出杀',targets:[act.targets[0]]});
        pushSha(st,seat,act.targets[0],{id:-1,type:'sha',suit:'spade',num:1},1,'normal');
      }
      break;
    }
    case 'jushou':{
      if(yes){
        st.turnFlags.skipPlay=true;
        drawCards(st,seat,3);
        log(st,`${p.name}（曹仁）据守摸三张牌。`);emit(st,'skill',seat,null,'据守');
        ask(st,seat,'【据守】弃置一张手牌',[{id:'ok',label:'确认'}],{t:'jushouDiscard'},{needCards:[1,1]});
      }
      break;
    }
    case 'jushouDiscard': st.discard.push(...takeCards(st,seat,act.cardIds));break;
    case 'qiaobian':{
      if(act.option==='no')break;
      st.discard.push(...takeCards(st,seat,act.cardIds));
      emit(st,'skill',seat,null,'巧变');
      if(act.option==='judge')st.turnFlags.skipJudge=true;
      else if(act.option==='draw'){
        st.turnFlags.skipDraw=true;
        for(const s of (act.targets||[]).slice(0,2)){
          const c=gainRandomCard(st,s,seat);
          if(c)log(st,`${p.name} 巧变获得 ${P(st,s).name} 一张手牌。`);
        }
      }else if(act.option==='play'){
        st.turnFlags.skipPlay=true;
        // 移动场上一张牌：装备移至另一名角色的相应空槽；无可移装备时移判定区牌
        // （判定区已有同名延时锦囊则不能移入）
        const [a,b]=act.targets||[];
        if(a!=null&&b!=null){
          const pa=P(st,a),pb=P(st,b);
          const slot=Object.keys(pa.equip).find(k=>pa.equip[k]&&!pb.equip[k]);
          if(slot){const c=loseEquip(st,a,slot);pb.equip[slot]=c;
            log(st,`${p.name} 巧变将 ${pa.name} 的【${CARD_NAME[c.type]}】移到 ${pb.name}。`);
            showCards(st,a,[c],{action:'gain',label:'巧变移动',targets:[b]});}
          else{
            const ji=pa.judge.findIndex(c=>!pb.judge.some(j=>j.type===c.type));
            if(ji>=0){const [c]=pa.judge.splice(ji,1);pb.judge.push(c);
              log(st,`${p.name} 巧变将 ${pa.name} 判定区的【${CARD_NAME[c.type]}】移到 ${pb.name}。`);
              showCards(st,a,[c],{action:'gain',label:'巧变移动',targets:[b]});}
          }
        }
      }else if(act.option==='discard')st.turnFlags.skipDiscard=true;
      break;
    }
    case 'zaiqi':{
      if(yes){
        st.turnFlags.skipDraw=true;
        emit(st,'skill',seat,null,'再起');
        pushJudge(st,seat,'zaiqi',{t:'zaiqi',left:Math.max(1,p.maxHp-p.hp)});
        st.stage='play';
      }
      break;
    }
    case 'tuxi':{
      if(yes){
        st.turnFlags.skipDraw=true;
        emit(st,'skill',seat,null,'突袭');
        for(const s of (act.targets||[]).slice(0,2)){
          const t=P(st,s);
          if(t.hand.length){
            const [c]=t.hand.splice(Math.floor(Math.random()*t.hand.length),1);
            p.hand.push(c);onLoseHand(st,s);
            log(st,`${p.name}（张辽）突袭获得 ${t.name} 一张手牌。`);
          }
        }
        st.stage='play';
      }
      break;
    }
    case 'shuangxiong':{
      if(yes){
        st.turnFlags.skipDraw=true;
        emit(st,'skill',seat,null,'双雄');
        pushJudge(st,seat,'shuangxiong',{t:'shuangxiong'});
        st.stage='play';
      }
      break;
    }
    case 'luoyi': if(yes){st.turnFlags.luoyi=true;p.flags.luoyi=true;emit(st,'skill',seat,null,'裸衣')}break;
    case 'haoshi':{
      if(act.targets&&act.targets.length){
        const cs=takeCards(st,seat,act.cardIds);
        P(st,act.targets[0]).hand.push(...cs);
        log(st,`${p.name}（鲁肃）好施将 ${cs.length} 张牌交给 ${P(st,act.targets[0]).name}。`);
        emit(st,'skill',seat,null,'好施');
      }
      break;
    }
    case 'benghuai':{
      if(act.option==='losemax'){p.maxHp=Math.max(1,p.maxHp-1);p.hp=Math.min(p.hp,p.maxHp);
        log(st,`${p.name}（董卓）崩坏，减1点体力上限。`)}
      else pushDamage(st,seat,seat,1,'normal',null,{noChain:true});
      break;
    }
    case 'fangquan':{
      if(yes&&act.cardIds&&act.cardIds.length&&act.targets&&act.targets.length){
        const cs=takeCards(st,seat,act.cardIds);
        P(st,act.targets[0]).hand.push(...cs);
        st.extraTurns.push(act.targets[0]);
        log(st,`${p.name}（刘禅）放权，${P(st,act.targets[0]).name} 获得额外回合。`);
        emit(st,'skill',seat,null,'放权');
      }
      break;
    }
    case 'guzheng':{
      const cards=R.cards||[];
      const back=cards.find(c=>'c'+c.id===act.option);
      if(back){
        P(st,R.from).hand.push(back);
        p.hand.push(...cards.filter(c=>c!==back));
        log(st,`${p.name}（张昭张纮）固政令 ${P(st,R.from).name} 获得一张弃牌，自己获得其余 ${cards.length-1} 张。`);
        emit(st,'skill',seat,null,'固政');
      }else st.discard.push(...cards);
      break;
    }
    case 'luanwuChoice':{
      const fr=R.fr;
      if(act.option==='sha'&&act.cardIds&&act.cardIds.length){
        const cards=takeCards(st,seat,act.cardIds);
        const nearest=aliveSeats(st).filter(s=>s!==seat)
          .sort((a,b)=>distance(st,seat,a)-distance(st,seat,b))[0];
        if(cards.length&&canUseAs(st,seat,cards[0],'sha')){
          emit(st,'card',seat,'sha');
          showCards(st,seat,[cards[0]],{action:'play',label:'乱武出杀',targets:[nearest],asType:'sha'});
          pushSha(st,seat,nearest,cards[0],1,'normal');
        }else if(cards.length)p.hand.push(...cards);
      }else pushDamage(st,null,seat,1,'normal',null,{noChain:true});
      fr.idx++;fr.stage='luanwu';
      break;
    }
    default: break;
  }
  return {ok:true};
}

// ---------- 入口 ----------
export function applyAction(st,seat,act){
  if(st.phase==='select'){
    if(act.type!=='select')return err('选将阶段');
    const r=doSelect(st,seat,act.generalId);
    if(r.ok)process(st);
    return r;
  }
  if(st.phase!=='playing')return err('游戏已结束');
  const p=P(st,seat);
  if(!p||!p.alive)return err('你已阵亡');
  if(st.pending){
    if(st.pending.actor!==seat)return err('还没轮到你响应');
    return applyPending(st,seat,act);
  }
  if(st.turnSeat!==seat)return err('不是你的回合');
  if(st.stage!=='play')return err('当前阶段不能出牌');
  if(act.type==='endPlay'){
    if(hasSkill(st,seat,'keji')&&st.shaCount===0){st.stage='end'}
    else st.stage='discard';
    st.stageStep=0;process(st);return {ok:true};
  }
  if(act.type==='skill')return applySkill(st,seat,act);
  if(act.type==='play')return playCard(st,seat,act);
  return err('未知操作');
}
export function currentActor(st){
  if(st.phase==='select'){
    if(!st.select)return null;
    if(!st.select.lordDone)return st.turnSeat;
    const un=st.players.find(p=>!st.select.picked[p.seat]);
    return un?un.seat:null;
  }
  if(st.pending)return st.pending.actor;
  return st.turnSeat;
}
export function tick(st,now=Date.now()){
  if(st.phase==='select'&&st.select&&now>=st.select.deadline){
    // 超时随机选将
    if(!st.select.lordDone)doSelect(st,st.turnSeat,null);
    for(const p of st.players){if(!st.select)break;if(!st.select.picked[p.seat])doSelect(st,p.seat,null)}
    process(st);return true;
  }
  if(st.phase!=='playing'||!st.pending||!st.pending.deadline||now<st.pending.deadline)return false;
  const pend=st.pending,actor=pend.actor;
  let act;
  if(pend.kind==='discard')act={type:'discard',cardIds:P(st,actor).hand.slice(0,pend.need).map(c=>c.id)};
  else if(pend.kind==='wugu')act={type:'pick',cardId:pend.pool[0].id};
  else if(pend.kind==='choose'){
    const opt=pend.options.find(o=>o.id==='no')||pend.options[0];
    act={type:'choose',option:opt.id,cardIds:[],targets:[]};
    if(pend.needCards&&opt.id!=='no'){
      const [mn]=pend.needCards;
      act.cardIds=P(st,actor).hand.slice(0,mn).map(c=>c.id);
    }
    if(pend.needTargets&&opt.id!=='no'){
      const [mn]=pend.needTargets;
      act.targets=(pend.targetSeats||aliveSeats(st).filter(s=>s!==actor)).slice(0,mn);
    }
    // 牌/目标不够时强制放弃，避免超时处理反复失败卡局
    if(pend.needCards&&act.cardIds.length<pend.needCards[0])act.option='no';
    if(pend.needTargets&&act.targets.length<pend.needTargets[0])act.option='no';
  }
  else act={type:'pass'};
  applyPending(st,actor,act);
  return true;
}

// ---------- 视图 ----------
export function viewFor(st,seat){
  const over=st.phase==='over';
  const sel=st.phase==='select'&&st.select?{
    options:st.select.picked[seat]?[]:(st.select.options[seat]||[]),
    picked:Object.fromEntries(st.players.map(p=>[p.seat,!!st.select.picked[p.seat]])),
    lordDone:st.select.lordDone,
    generals:Object.fromEntries((st.select.options[seat]||[]).map(id=>{
      const g=genById(id);
      return [id,{name:g.name,kingdom:g.kingdom,hp:g.hp,skills:g.skills,power:generalPower(g)}];
    })),
    deadlineInMs:Math.max(0,st.select.deadline-Date.now()),
  }:null;
  return {
    size:st.size,phase:st.phase,winner:st.winner,round:st.round,aiLevel:st.aiLevel||'normal',
    mvp:over?(()=>{let best=null;for(const p of st.players){const sc=(p.stats?p.stats.dmg*2+p.stats.kills*5+p.stats.heal*2:0);if(!best||sc>best.score)best={seat:p.seat,name:p.name,generalName:p.general?genById(p.general).name:'',score:sc,stats:p.stats||{dmg:0,kills:0,heal:0}};}return best;})():null,
    turnSeat:st.turnSeat,stage:st.stage,deckCount:st.deck.length,you:seat,
    discardCount:st.discard.length,discardTop:st.discard.length?st.discard[st.discard.length-1]:null,
    select:sel,
    pending:st.pending?{
      kind:st.pending.kind,actor:st.pending.actor,need:st.pending.need||null,
      target:st.pending.target??null,context:st.pending.context||null,
      prompt:st.pending.prompt||null,options:st.pending.options||null,
      needCards:st.pending.needCards||null,needTargets:st.pending.needTargets||null,
      targetSeats:st.pending.targetSeats||null,
      pool:st.pending.kind==='wugu'?st.pending.pool:(st.pending.pool||null),
      trick:st.pending.frame&&st.pending.frame.trick?st.pending.frame.trick:null,
      trickTarget:st.pending.frame&&st.pending.frame.targets?st.pending.frame.targets[st.pending.frame.idx]:null,
      deadlineInMs:st.pending.deadline?Math.max(0,st.pending.deadline-Date.now()):null,
    }:null,
    mySkills:mySkillsFor(st,seat),
    players:st.players.map(p=>{
      const g=p.general?genById(p.general):null;
      const marks=[];
      if(p.chained)marks.push('横置');
      if(p.flipped)marks.push('翻面');
      if(p.buqu.length)marks.push('不屈×'+p.buqu.length);
      if(p.tian.length)marks.push('田×'+p.tian.length);
      if(p.huashen.length)marks.push('化身:'+p.huashen.map(id=>genById(id).name).join('/'));
      return {
        seat:p.seat,name:p.name,isAI:p.isAI,alive:p.alive,hp:p.hp,maxHp:p.maxHp,
        general:p.general,generalName:g?g.name:'选将中',kingdom:p.kingdom,
        skill:g?g.skills.map(s=>s.name).join(' '):'',
        skills:g?g.skills:[],
        skillDesc:g?g.skills.map(s=>s.name+'：'+s.desc).join(' '):'',
        role:(p.seat===seat||p.revealed||over)?p.role:null,
        roleName:(p.seat===seat||p.revealed||over)?ROLE_NAME[p.role]:null,
        handCount:p.hand.length,hand:p.seat===seat?p.hand:null,stats:p.stats||{dmg:0,kills:0,heal:0},
        equip:p.equip,judge:p.judge,chained:p.chained,marks,
      };
    }),
    log:st.log.slice(-80),
    events:st.events.slice(-80),eventSeq:st.eventSeq,
  };
}

// ---------- AI ----------
// 智商要点：只用公开信息推断身份（出牌事件 st.events 的 show 记录：谁对谁用了什么牌、
// 谁救了谁、谁给谁牌）+ 已知身份（主公/自己/阵亡亮明）+ 血量/手牌数/装备评分。
// 不偷看未亮明玩家的真实 role。立场分 stance：>0 敌人、<0 队友，绝对值=把握。
const cardValue=c=>({tao:10,shan:8,sha:7,huosha:7,leisha:7,wuxie:8,jiu:5,juedou:6,chai:6,shun:6,
  nanman:5,wanjian:6,taoyuan:5,wugu:6,wuzhong:9,huogong:5,tiesuo:4,jiedao:5,
  lebusishu:7,bingliang:6,shandian:3}[c.type]??4);
function equipValue(c){
  if(!c)return 0;
  const w={zhuge:14,fangtian:11,qinglong:10,guanshi:10,zhangba:9,qilin:9,hanbing:9,
    cixiong:8,qinggang:8,zhuque:8,guding:8,bagua:10,renwang:9,baiyin:9,tengjia:8};
  if(w[c.type])return w[c.type];
  if(WEAPON_RANGE[c.type])return 5+WEAPON_RANGE[c.type];
  if(PLUS_HORSES.includes(c.type))return 8;
  if(MINUS_HORSES.includes(c.type))return 7;
  return 5;
}
function aiThreat(st,p){ // 公开威胁：手牌数+装备+体力
  return p.hand.length*1.2+p.hp*1.5+
    Object.values(p.equip).reduce((s,c)=>s+equipValue(c)*0.7,0);
}
// 公开身份：只有主公（开局公开）与阵亡亮明者可读 role；其余一律不可见，AI 只靠公开行为推断
function aiPublicRole(st,t){
  if(t.seat===lordSeat(st))return 'lord';
  if(!t.alive&&t.revealed)return t.role; // 阵亡已亮明
  return null;
}
function aiDeadRebels(st){return st.players.filter(p=>aiPublicRole(st,p)==='rebel').length}
function aiRebelsExtinct(st){ // 反贼是否已全灭（由阵亡亮明+身份配比公开推得）
  const total=(ROLE_DIST[st.size]||[])[2]||0;
  return aiDeadRebels(st)>=total;
}
function aiSpyLate(st){ // 内奸转入平衡/收割：反贼全灭、只剩至多1名反贼或场上至多3人
  const total=(ROLE_DIST[st.size]||[])[2]||0;
  return total-aiDeadRebels(st)<=1||aliveSeats(st).length<=3;
}
// 灵活平衡：不改规则，按人数/公开局势动态调节 AI 策略强度。
// 偶数局（6/8）反贼人数占优 -> 主忠更积极护主补刀、反贼收敛无脑集火；奇数局保持原样。
// 主公残血时护主权重再升；反贼已死大半时回落，避免一边倒。
function aiBalance(st){
  const even=st.size%2===0;
  const lord=P(st,lordSeat(st));
  const totalRebels=(ROLE_DIST[st.size]||[])[2]||0;
  const rebelsLeft=totalRebels-aiDeadRebels(st);
  const tune=(typeof globalThis!=='undefined'&&globalThis.__AI_BAL)||{};
  let guard=even?(tune.guard??3.2):1, finish=even?(tune.finish??2.6):1, rebelFocus=even?(tune.rebelFocus??0.9):1;
  if(lord&&lord.hp<=2){guard*=1.25;rebelFocus*=0.92}
  if(rebelsLeft<=1){guard=Math.min(guard,1.1);finish=Math.min(finish,1.15);rebelFocus=Math.max(rebelFocus,0.9)}
  return {even,guard,finish,rebelFocus};
}
// 公开行为 -> 每名其他玩家的反贼/忠臣嫌疑分
function aiBeliefs(st,seat){
  const lord=lordSeat(st),me=P(st,seat),b={};
  for(const p of st.players)if(p.seat!==seat)b[p.seat]={rebel:0,loyal:0};
  const HOSTILE={sha:2,huosha:2,leisha:2,juedou:2,huogong:2,chai:1.2,shun:1.2,
    lebusishu:1.5,bingliang:1.5,jiedao:1.5};
  const acts=[];
  for(const ev of st.events||[]){
    if(ev.kind!=='show'||ev.seat==null||ev.seat===seat)continue; // 自己的行为不作证据
    const types=(ev.cards||[]).map(c=>c&&c.type).filter(Boolean);
    if(ev.action==='play'&&(types.includes('nanman')||types.includes('wanjian'))){
      for(const p of st.players)
        if(p.alive&&p.seat!==ev.seat&&p.seat!==seat)acts.push({a:ev.seat,t:p.seat,k:'h',w:0.4});
      continue;
    }
    for(const t of ev.targets||[]){
      if(t===ev.seat)continue;
      let k=null,w=0;
      if(ev.action==='play'&&types.some(x=>HOSTILE[x])){k='h';w=Math.max(...types.map(x=>HOSTILE[x]||0))}
      else if(ev.action==='respond'&&types.some(x=>x==='tao'||x==='jiu')){k='help';w=3} // 濒死救援
      else if(ev.action==='give'){k='help';w=1.5} // 仁德/黄天/好施给牌
      else if(ev.action==='equip'){k='help';w=1} // 直谏给装备
      else if(ev.label==='青囊'||ev.label==='结姻'){k='help';w=2}
      else if(ev.label==='天香'||ev.label==='流离'){k='h';w=2} // 转移伤害/杀
      if(k)acts.push({a:ev.seat,t,k,w});
    }
  }
  const add=(s,role,v)=>{if(b[s])b[s][role]=Math.min(12,b[s][role]+v)};
  const bal=aiBalance(st);
  const guardW=(me.role==='lord'||me.role==='loyal')?bal.guard:1; // 偶数局主忠对打主公者识别更敏锐（仍只看公开行为）
  // 第一遍：对主公/对我/主公对他人的行为，信号最强
  for(const {a,t,k,w} of acts){
    if(t===lord&&a!==lord){k==='h'?add(a,'rebel',3*w*guardW):add(a,'loyal',2.5*w)}
    else if(a===lord){k==='h'?add(t,'rebel',w):add(t,'loyal',w)}
    else if(t===seat){
      if(me.role==='loyal')k==='h'?add(a,'rebel',2.5*w):add(a,'loyal',2*w);
      else if(me.role==='rebel')k==='h'?add(a,'loyal',2*w):add(a,'rebel',2*w);
      else if(me.role==='spy'){add(a,'rebel',0.4*w);add(a,'loyal',0.4*w)}
    }
  }
  // 第二遍：对已初步定性者的行为（打反贼者像忠臣，救反贼者像反贼，反之亦然）
  for(const {a,t,k,w} of acts){
    if(a===lord||t===lord||t===seat||!b[t])continue;
    const diff=b[t].rebel-b[t].loyal;
    if(diff>=3)k==='h'?add(a,'loyal',1.2*w):add(a,'rebel',1.2*w);
    else if(diff<=-3)k==='h'?add(a,'rebel',1.5*w):add(a,'loyal',w);
  }
  return b;
}
function aiStance(st,seat,tSeat,b){
  const me=P(st,seat),t=P(st,tSeat);
  if(!t||tSeat===seat)return -99;
  b=b||aiBeliefs(st,seat);
  const alive=aliveSeats(st).length,late=aiSpyLate(st),bal=aiBalance(st);
  const pub=aiPublicRole(st,t); // 未公开身份为 null，绝不读 t.role
  if(pub==='lord'){
    if(me.role==='rebel')return 100*bal.rebelFocus; // 反贼打主公（偶数局收敛无脑集火）
    if(me.role==='loyal')return -100; // 忠臣绝不主动打主公
    if(me.role==='spy'){ // 内奸：前期伪装护主，后期才收割（且不早于只剩两人时下死手）
      if(alive<=2)return 100;
      if(late&&t.hp>2)return 8; // 后期削弱主公但不击杀（主公先死内奸也输）
      return -100;
    }
    return 0;
  }
  if(pub){ // 阵亡亮明身份
    if(me.role==='rebel')return pub==='rebel'?-50:pub==='loyal'?30:15;
    if(me.role==='spy')return pub==='rebel'?30:late?40:-20;
    return pub==='rebel'?50:pub==='spy'?25:-50; // 主公/忠臣视角
  }
  const diff=(b[tSeat]?b[tSeat].rebel-b[tSeat].loyal:0);
  if(me.role==='rebel')return 2-diff*4; // 像反贼=队友，像忠臣=敌人，中立弱敌
  if(me.role==='spy')return late?12-diff*2:2+diff*4*(bal.even?1.2:1); // 前期帮主公打反贼（偶数局更积极），后期谁都打
  return 2+diff*4*((me.role==='lord'||me.role==='loyal')?bal.guard:1); // 主公/忠臣：打主公者最可疑
}
function aiTargetScore(st,seat,t,b){
  const me=P(st,seat),stance=aiStance(st,seat,t.seat,b),bal=aiBalance(st);
  const cf=stance>=15?1:stance>=5?0.7:0.45; // 没把握时不因残血乱补刀中立者
  const finishW=((me.role==='lord'||me.role==='loyal')?bal.finish:1)*(st.aiLevel==='hard'?1.5:st.aiLevel==='easy'?0.6:1); // 偶数局主忠集火补刀残血疑似反贼
  let v=stance+cf*finishW*((t.maxHp-t.hp)*3+(t.hp===1?18:t.hp===2?8:0)+Math.max(0,4-t.hand.length)*2)
    -t.hand.length*0.8+aiThreat(st,t)*0.7-distance(st,seat,t.seat)*1.5;
  // 分散/不确定性：身份未确认（stance 不高）时加确定性伪随机扰动，
  // 且近期已被多人攻击的未确认目标降权，避免全场抓着同一个人打
  if(!aiPublicRole(st,t)&&stance<25){
    const h=((seat+1)*73856093)^((t.seat+1)*19349663)^((st.turnCount||0)*83492791)^((st.round||1)*2971215073);
    v+=(((h>>>0)%1000)/1000-0.5)*(stance>=15?4:11)*(((typeof globalThis!=='undefined'&&globalThis.__AI_BAL)||{}).jitter??0.4);
    let recentHits=0;
    for(const ev of (st.events||[]).slice(-40)){
      if(ev.kind==='show'&&ev.action==='play'&&(ev.targets||[]).includes(t.seat)&&
         (ev.cards||[]).some(c=>c&&['sha','huosha','leisha','juedou'].includes(c.type)))recentHits++;
    }
    if(recentHits>=2)v-=(recentHits-1)*3.5;
  }
  if((st.round||1)>20&&stance>0)v+=((st.round-20)*0.8); // 残局推进：越拖越主动收割，防僵局
  return v;
}
function aiEnemies(st,seat,b){
  b=b||aiBeliefs(st,seat);
  return st.players.filter(p=>p.alive&&p.seat!==seat&&aiStance(st,seat,p.seat,b)>-5)
    .sort((x,y)=>aiTargetScore(st,seat,y,b)-aiTargetScore(st,seat,x,b));
}
function aiAllies(st,seat,b){
  b=b||aiBeliefs(st,seat);
  return st.players.filter(p=>p.alive&&p.seat!==seat&&aiStance(st,seat,p.seat,b)<-5)
    .sort((x,y)=>aiStance(st,seat,x.seat,b)-aiStance(st,seat,y.seat,b));
}
function aiFindCard(st,seat,as){ // 优先用真牌，转化时用低价值牌
  const cands=P(st,seat).hand.filter(c=>canUseAs(st,seat,c,as));
  return cands.sort((x,y)=>((x.type===as?0:1)-(y.type===as?0:1))||cardValue(x)-cardValue(y))[0]||null;
}
function aiResponseCard(st,seat,as){ // 响应时别把桃当杀/闪烧掉
  const cands=P(st,seat).hand.filter(c=>canUseAs(st,seat,c,as));
  return cands.sort((x,y)=>cardValue(x)-cardValue(y))[0]||null;
}
function aiDiscardValue(st,seat,c){
  const p=P(st,seat);let v=cardValue(c);
  if(c.type==='tao'&&p.hp<=2)v+=6;
  if(c.type==='shan'&&p.hp<=2)v+=3;
  if(isShaType(c.type)&&st.players.some(t=>t.alive&&t.seat!==seat&&distance(st,seat,t.seat)<=attackRange(st,seat)))v+=2;
  const dup=p.hand.filter(x=>x.type===c.type).length;
  if(dup>1)v-=(dup-1)*1.5; // 重复牌先弃
  if(equipSlot(c.type)&&p.equip[equipSlot(c.type)]&&equipValue(c)<=equipValue(p.equip[equipSlot(c.type)]))v-=3;
  return v;
}
const aiLowCards=(st,seat,n,filter)=>P(st,seat).hand.filter(filter||(()=>true))
  .sort((a,b)=>aiDiscardValue(st,seat,a)-aiDiscardValue(st,seat,b)).slice(0,n);
// 拆/顺某个区域的价值（对队友拆判定区是救援，对敌人拆判定区是帮倒忙）
function aiZoneValue(st,seat,t,trick,zone,b){
  const stance=aiStance(st,seat,t.seat,b),ally=stance<-5;
  let v=0;
  if(zone==='judge'){
    const j=t.judge[0];
    v=ally?(j&&j.type==='shandian'?12:16):-10;
  }else if(zone==='hand'){
    v=ally?-6:(t.hand.length<=2?8:t.hand.length>=5?5:6.5);
  }else{
    const c=t.equip[zone];if(!c)return -99;
    v=(ally?-1:1)*(equipValue(c)+(zone==='plus'?2:0));
  }
  if(trick==='shun'){ // 顺到自己手里/装备区额外收益
    if(zone!=='hand'&&zone!=='judge'&&!P(st,seat).equip[zone])v+=4;
    if(zone==='judge'&&ally)v+=2;
    if(zone==='hand'&&!ally)v+=1;
  }
  return v;
}
function aiBestChaiShun(st,seat,trick,card,b){
  let best=null;
  for(const t of st.players){
    if(!t.alive||t.seat===seat||!allCardsOf(t).length)continue;
    if(trick==='shun'&&(distance(st,seat,t.seat)>1&&!hasSkill(st,seat,'qicai')))continue;
    if(trick==='shun'&&hasSkill(st,t.seat,'qianxun'))continue; // 谦逊顺不了
    if(hasSkill(st,t.seat,'weimu')&&isBlack(card))continue; // 帷幕免疫黑色锦囊
    for(const zone of ['hand','weapon','armor','plus','minus','judge']){
      if(zone==='hand'&&!t.hand.length)continue;
      if(zone==='judge'&&!t.judge.length)continue;
      if(!['hand','judge'].includes(zone)&&!t.equip[zone])continue;
      const v=aiZoneValue(st,seat,t,trick,zone,b)+aiStance(st,seat,t.seat,b)*0.15;
      if(!best||v>best.v)best={t,v,zone};
    }
  }
  const bal=aiBalance(st),me=P(st,seat);
  const th=(bal.even&&(me.role==='lord'||me.role==='loyal'))?3.5:6; // 偶数局主忠更积极拆顺疑似反贼装备/救援判定区
  return best&&best.v>=th?best:null;
}
function aiAoeValue(st,seat,type,b){ // 南蛮/万箭净收益（会误伤队友/主公时不放）
  let v=0;
  for(const t of st.players){
    if(!t.alive||t.seat===seat)continue;
    if(type==='wanjian'&&t.equip.armor&&t.equip.armor.type==='tengjia')continue;
    if(type==='nanman'&&(hasSkill(st,t.seat,'juxiang')||hasSkill(st,t.seat,'huoshou')))continue;
    const s=aiStance(st,seat,t.seat,b);
    if(s>5)v+=(t.hp===1?14:8)-t.hand.length*0.5;
    else if(s<-5)v-=(t.seat===lordSeat(st)?20:12);
    else v-=3;
  }
  return v;
}
function aiChoose(st,seat,pend){
  const p=P(st,seat),b=aiBeliefs(st,seat);
  const opts=pend.options||[{id:'no'}];
  let opt=opts.find(o=>o.id==='yes')||opts[0];
  const R=pend.resume||{};
  const pick=id=>opts.find(o=>o.id===id)||opt;
  const enemies=aiEnemies(st,seat,b),allies=aiAllies(st,seat,b);
  if(R.t==='niepan')opt=pick('yes');
  if(R.t==='huashenPick'){
    const strong=['paoxiao','wushuang','jianxiong','fankui','yiji','luoyi','tieqi','mashu'];
    opt=opts.find(o=>strong.includes(o.id))||pick('keep');
  }
  if(R.t==='fangquan')opt=allies.length&&p.hand.length?pick('yes'):pick('no');
  if(R.t==='jushou')opt=p.hand.length<=2?pick('yes'):pick('no');
  if(R.t==='zaiqi')opt=p.hp<p.maxHp?pick('yes'):pick('no');
  if(R.t==='shuangxiong'||R.t==='luoshenStart'||R.t==='luoshenAgain')opt=pick('yes');
  if(R.t==='luoyi')opt=(aiFindCard(st,seat,'sha')&&enemies.some(t=>distance(st,seat,t.seat)<=attackRange(st,seat)))
    ||aiFindCard(st,seat,'juedou')?pick('yes'):pick('no');
  if(R.t==='tuxi')opt=enemies.some(t=>t.hand.length>=2)||enemies.filter(t=>t.hand.length).length>=2
    ?pick('yes'):pick('no');
  if(R.t==='shensu'){
    const kill=enemies.find(t=>t.hp<=1);
    opt=kill&&!aiFindCard(st,seat,'sha')?pick('s1'):pick('no');
  }
  if(R.t==='qiaobian'){
    if(p.judge.some(c=>c.type==='lebusishu'||c.type==='bingliang'||c.type==='shandian'))opt=pick('judge');
    else if(enemies.filter(t=>t.hand.length>=3).length>=2&&p.hand.length<=3)opt=pick('draw');
    else if(p.hand.length-p.hp>=3)opt=pick('discard');
    else{
      // 跳过出牌移动牌：敌装备->队友空槽，或队友判定区->敌人
      const srcE=enemies.find(t=>Object.keys(t.equip).some(k=>t.equip[k]&&
        allies.some(a=>!a.equip[k])));
      const srcA=allies.find(t=>t.judge.length&&enemies.length&&
        !enemies[0].judge.some(j=>j.type===t.judge[0].type));
      opt=(srcE||srcA)&&aiLowCards(st,seat,1)[0]&&cardValue(aiLowCards(st,seat,1)[0])<=5
        ?pick('play'):pick('no');
      if(opt.id==='play')pend._aiQiaobian=srcE?[srcE.seat,
        allies.find(a=>Object.keys(srcE.equip).some(k=>srcE.equip[k]&&!a.equip[k])).seat]
        :[srcA.seat,enemies[0].seat];
    }
  }
  if(R.t==='guhuoQuestion'){
    const declared=R.fr&&R.fr.extra&&R.fr.extra.declared;
    const src=R.fr&&R.fr.src;
    opt=src!=null&&aiStance(st,seat,src,b)>5&&
      ['wuzhong','tao','nanman','wanjian'].includes(declared)?pick('question'):pick('trust');
  }
  if(R.t==='guhuoDeclare'){
    const card=p.hand.find(c=>c.id===R.cardId);
    opt=card&&opts.some(o=>o.id===card.type)?pick(card.type):pick('wuzhong');
  }
  if(R.t==='fanjian')opt=pick('heart');
  if(R.t==='yinghun')opt=allies.length?pick('drawX'):pick('discardX');
  if(R.t==='benghuai')opt=p.maxHp>p.hp+1?pick('losemax'):pick('losehp');
  if(R.t==='cixiong')opt=p.hand.length>=4?pick('discard'):pick('draw');
  if(R.t==='ganglieChoice')
    opt=aiLowCards(st,seat,2).every(c=>aiDiscardValue(st,seat,c)<=6)&&p.hand.length>=3
      ?pick('discard'):pick('damage');
  if(R.t==='chaiShun'){
    const fr=R.trick,t=P(st,fr.targets[fr.idx]);
    opt=[...opts].sort((x,y)=>aiZoneValue(st,seat,t,fr.trick,y.id,b)-
      aiZoneValue(st,seat,t,fr.trick,x.id,b))[0]||opt;
  }
  if(R.t==='guzheng'){ // 还给弃牌者一张：队友还好牌，敌人还烂牌，其余归我
    const cards=R.cards||[];
    const sorted=[...cards].sort((x,y)=>cardValue(x)-cardValue(y));
    const back=aiStance(st,seat,R.from,b)<-5?sorted[sorted.length-1]:sorted[0];
    opt=back?pick('c'+back.id):pick('no');
  }
  if(R.t==='gaipan'){
    // 改判：判定对队友不利/对敌人有利时才改，且手里有想要的花色
    const fr=R.judge,owner=fr.seat,cur=fr.card,thenT=fr.then&&fr.then.t;
    const wantRed=['bagua','baguaTrick','tieqi'].includes(thenT)?true:
      thenT==='delayed'?(cur.type==='lebusishu'?cur.suit!=='heart':
        cur.type==='bingliang'?cur.suit!=='club':cur.suit==='spade'&&cur.num>=2&&cur.num<=9):
      thenT==='ganglie'?cur.suit!=='heart':
      thenT==='luoshen'||thenT==='tuntian'?isRed(cur):
      thenT==='zaiqi'?cur.suit!=='heart':null;
    if(wantRed==null)opt=pick('no');
    else{
      const ownerAlly=owner===seat||aiStance(st,seat,owner,b)<-5;
      const ownerEnemy=aiStance(st,seat,owner,b)>5;
      const fix=p.hand.filter(c=>hasSkill(st,seat,'guidao')&&!hasSkill(st,seat,'guicai')
        ?isBlack(c):true)
        .filter(c=>ownerAlly?isRed(c)===wantRed:isRed(c)!==wantRed)
        .sort((x,y)=>cardValue(x)-cardValue(y))[0];
      opt=(ownerAlly||ownerEnemy)&&fix?pick('yes'):pick('no');
      if(opt.id==='yes')pend._aiCardIds=[fix.id];
    }
  }
  if(R.t==='huogongDiscard'){
    const tgt=R.trick.targets[R.trick.idx];
    opt=aiStance(st,seat,tgt,b)>0?pick('yes'):pick('no');
  }
  if(R.t==='xiangle'){
    const basic=aiLowCards(st,seat,1,c=>BASIC.includes(c.type)&&c.type!=='tao')[0];
    opt=basic&&aiStance(st,seat,R.sha.tgt,b)>0?pick('yes'):pick('no');
    if(opt.id==='yes')pend._aiCardIds=[basic.id];
  }
  if(R.t==='guanshi')
    opt=aiStance(st,seat,R.sha.tgt,b)>0&&aiLowCards(st,seat,2).every(c=>cardValue(c)<=6)
      ?pick('yes'):pick('no');
  if(R.t==='hanbing')
    opt=allCardsOf(P(st,R.sha.tgt)).length>=3?pick('yes'):pick('no');
  if(R.t==='luanwuChoice'){
    const nearest=aliveSeats(st).filter(s=>s!==seat)
      .sort((x,y)=>distance(st,seat,x)-distance(st,seat,y))[0];
    const sha=findUsable(p,st,seat,'sha');
    opt=sha&&(aiStance(st,seat,nearest,b)>-5||p.hp<=1)?pick('sha'):pick('lose');
  }
  if(R.t==='tiaoxin'){
    const sha=findUsable(p,st,seat,'sha');
    opt=sha&&(aiStance(st,seat,R.from,b)>0||p.hand.length>=4)?pick('sha'):pick('discard');
  }
  if(R.t==='jiedao'){
    const victim=R.trick&&R.trick.extra&&R.trick.extra.victim;
    const sha=findUsable(p,st,seat,'sha');
    opt=sha&&victim!=null&&aiStance(st,seat,victim,b)>-5?pick('sha'):pick('give');
  }
  const act={type:'choose',option:opt.id,cardIds:[],targets:[]};
  if(pend.needCards&&opt.id!=='no'){
    const [mn]=pend.needCards;
    if(pend._aiCardIds)act.cardIds=pend._aiCardIds;
    else if(R.t==='guanxing'){
      const pool=[...(pend.pool||[])].sort((x,y)=>cardValue(y)-cardValue(x));
      act.cardIds=pool.slice(0,Math.ceil(pool.length/2)).map(c=>c.id); // 好牌置顶
    }else if(R.t==='pindianA'||R.t==='pindianB'){
      const pool=[...p.hand].sort((x,y)=>(y.num-x.num)||cardValue(x)-cardValue(y));
      act.cardIds=pool.slice(0,Math.max(mn,0)).map(c=>c.id); // 拼点出大点
    }else if(R.t==='huogongShow'){
      const suitCount={};for(const c of p.hand)suitCount[c.suit]=(suitCount[c.suit]||0)+1;
      const pool=[...p.hand].sort((x,y)=>(suitCount[x.suit]-suitCount[y.suit])||cardValue(x)-cardValue(y));
      act.cardIds=pool.slice(0,Math.max(mn,0)).map(c=>c.id); // 展示稀有花色，火攻难跟
    }else{
      let filter=null;
      if(R.t==='tianxiang')filter=c=>c.suit==='heart';
      if(R.t==='huogongDiscard')filter=c=>c.suit===R.suit;
      if(R.t==='xiangle')filter=c=>BASIC.includes(c.type);
      act.cardIds=aiLowCards(st,seat,Math.max(mn,0),filter).map(c=>c.id);
    }
    if(act.cardIds.length<mn){
      const no=opts.find(o=>o.id==='no');
      if(no)act.option='no';
    }
  }
  if(pend.needTargets&&act.option!=='no'){
    const [mn,mx]=pend.needTargets;
    const cand=pend.targetSeats||aliveSeats(st).filter(s=>s!==seat);
    const allyFirst=['haoshi','fangquan','jieming','yiji'].includes(R.t)||
      (R.t==='afterDmg'&&['jieming','yiji'].includes(R.skill))||
      (R.t==='yinghun'&&act.option==='drawX');
    const score=s=>{
      const t=P(st,s);
      if(allyFirst)return -aiStance(st,seat,s,b)*2-t.hand.length*2+(t.maxHp-t.hp)*3;
      return aiTargetScore(st,seat,t,b)+(t.hand.length?2:0);
    };
    let sorted=[...cand].sort((x,y)=>score(y)-score(x));
    if(R.t==='qiaobian'&&pend._aiQiaobian)sorted=pend._aiQiaobian;
    if(R.t==='tuxi')sorted=sorted.filter(s=>P(st,s).hand.length&&aiStance(st,seat,s,b)>-5);
    const want=R.t==='tuxi'?Math.min(mx||2,sorted.length):
      R.t==='qiaobian'&&act.option==='draw'?Math.min(2,sorted.length):mn;
    act.targets=sorted.slice(0,Math.max(want,0));
    if(R.t==='yiji'&&!allies.length)act.targets=[]; // 没队友遗计自己留
    if(act.targets.length<mn){
      const no=opts.find(o=>o.id==='no');
      if(no)act.option='no';
    }
  }
  delete pend._aiCardIds;delete pend._aiQiaobian;
  return act;
}
export function aiAction(st,seat){
  const p=P(st,seat);
  // 简单难度：偶尔失误（响应放弃/提前结束），不影响对局推进
  if(st.aiLevel==='easy'&&st.phase==='playing'&&Math.random()<0.22){
    if(st.pending&&st.pending.actor===seat&&['shan','shaResp','wuxie'].includes(st.pending.kind))return {type:'pass'};
    if(!st.pending&&st.turnSeat===seat&&st.stage==='play')return {type:'endPlay'};
  }
  if(st.phase==='select'){
    const opts=st.select.options[seat]||[];
    if(!opts.length)return null;
    const strong={lvbu:3,zhugeliang:3,guojia:3,simayi:2,caocao:2,zhaoyun:2,guanyu:2,
      zhangfei:2,huanggai:2,sunshangxiang:2,diaochan:2,zhenji:2,huatuo:2,liubei:2};
    const bal=aiBalance(st);
    const pickW=bal.even?((p.role==='lord'||p.role==='loyal')?1.7:p.role==='rebel'?0.55:1):1;
    const best=[...opts].sort((x,y)=>{
      const gx=genById(x),gy=genById(y);
      const sx=gx.hp*2+gx.skills.length*1.5+(strong[x]||0)*pickW+(p.role==='lord'?gx.hp:0);
      const sy=gy.hp*2+gy.skills.length*1.5+(strong[y]||0)*pickW+(p.role==='lord'?gy.hp:0);
      return sy-sx;
    })[0];
    return {type:'select',generalId:best};
  }
  const b=aiBeliefs(st,seat);
  const enemies=aiEnemies(st,seat,b),allies=aiAllies(st,seat,b);
  const stance=t=>aiStance(st,seat,t,b);
  if(st.pending){
    const pend=st.pending;
    if(pend.actor!==seat)return null;
    if(pend.kind==='choose')return aiChoose(st,seat,pend);
    if(pend.kind==='discard'){
      const sorted=[...p.hand].sort((x,y)=>aiDiscardValue(st,seat,x)-aiDiscardValue(st,seat,y));
      return {type:'discard',cardIds:sorted.slice(0,pend.need).map(c=>c.id)};
    }
    if(pend.kind==='wugu'){
      const best=[...pend.pool].sort((x,y)=>cardValue(y)-cardValue(x))[0];
      return {type:'pick',cardId:best.id};
    }
    if(pend.kind==='wuxie'){
      const fr=pend.frame,card=aiResponseCard(st,seat,'wuxie');
      if(!card)return {type:'pass'};
      const tgt=fr.wuxieTarget,trick=fr.trick||(fr.card&&fr.card.type);
      const beneficial=['wuzhong','taoyuan','wugu'].includes(trick);
      const tgtStance=tgt===seat?-99:stance(tgt);
      // 有益锦囊：抵消敌人的；有害锦囊：保护自己/队友（含忠臣、内奸前期护主公）
      const use=beneficial
        ?(!fr.negated&&tgtStance>5)||(fr.negated&&tgtStance<-5)
        :(!fr.negated&&tgtStance<-5)||(fr.negated&&tgtStance>5);
      return use?{type:'respond',cardId:card.id}:{type:'pass'};
    }
    if(pend.kind==='shan'||pend.kind==='shaResp'){
      const card=aiResponseCard(st,seat,pend.kind==='shan'?'shan':'sha');
      return card?{type:'respond',cardId:card.id}:{type:'pass'};
    }
    if(pend.kind==='dying'){
      const tgt=pend.target,tao=aiResponseCard(st,seat,'tao');
      const taoCount=p.hand.filter(c=>canUseAs(st,seat,c,'tao')).length;
      let save=false;
      if(tgt===seat)save=true; // 自救优先
      else if(tgt===lordSeat(st))save=p.role==='loyal'||(p.role==='spy'&&aliveSeats(st).length>2);
      else if(stance(tgt)<-5)save=true; // 救队友
      else if(stance(tgt)<=5&&taoCount>=2&&(p.role==='loyal'||p.role==='lord'))save=true; // 桃多才救中立
      if(tao&&save)return {type:'respond',cardId:tao.id};
      if(tgt===seat){
        const jiu=p.hand.find(c=>c.type==='jiu');
        if(jiu)return {type:'respond',cardId:jiu.id};
      }
      return {type:'pass'};
    }
    return {type:'pass'};
  }
  if(st.turnSeat!==seat||st.stage!=='play')return null;
  const inRange=enemies.filter(t=>distance(st,seat,t.seat)<=attackRange(st,seat));
  const play=(card,as,target,targets)=>({type:'play',cardId:card.id,
    ...(as?{as}:{}),...(target!=null?{target}:{}),...(targets?{targets}:{})});
  // 无中生有先摸牌拿信息
  const wuzhong=p.hand.find(c=>c.type==='wuzhong');
  if(wuzhong)return play(wuzhong);
  // 残血先吃桃（满血-1且桃多/手牌超限才吃，留桃救人）
  const taos=p.hand.filter(c=>c.type==='tao');
  const reserveTao=aiBalance(st).even&&p.role==='loyal'&&P(st,lordSeat(st)).hp<=3;
  if(taos.length&&p.hp<p.maxHp&&((p.hp<=p.maxHp-2&&!reserveTao)||p.hp===1||taos.length>=2||p.hand.length>handLimit(st,seat)))
    return play(taos[0]);
  // 治疗技能：青囊/结姻救残血队友或自己
  if(hasSkill(st,seat,'qingnang')&&!p.used.qingnang){
    const red=aiLowCards(st,seat,1,c=>isRed(c)&&c.type!=='tao')[0];
    const hurt=[p,...allies].filter(t=>t.hp<t.maxHp)
      .sort((x,y)=>x.hp-y.hp)[0];
    if(red&&hurt&&(hurt.hp<=2||hurt.seat===seat))
      return {type:'skill',skill:'qingnang',cardIds:[red.id],targets:[hurt.seat]};
  }
  if(hasSkill(st,seat,'jieyin')&&!p.used.jieyin&&p.hp<p.maxHp&&p.hand.length>=2){
    const male=allies.find(t=>!FEMALE.has(genOf(t).id)&&t.hp<t.maxHp);
    const cards=aiLowCards(st,seat,2,c=>c.type!=='tao');
    if(male&&cards.length===2)
      return {type:'skill',skill:'jieyin',cardIds:cards.map(c=>c.id),targets:[male.seat]};
  }
  // 苦肉：血够、手牌少时摸牌找桃/杀，不把自己苦到濒死
  if(hasSkill(st,seat,'kurou')&&p.hp>2&&p.hand.length<4)return {type:'skill',skill:'kurou'};
  if(hasSkill(st,seat,'kurou')&&p.hp===2&&p.hand.length<=1&&taos.length)
    return {type:'skill',skill:'kurou'};
  // 制衡弃烂牌
  if(hasSkill(st,seat,'zhiheng')&&!p.used.zhiheng){
    const junk=p.hand.filter(c=>aiDiscardValue(st,seat,c)<=5);
    if(junk.length>=2||(junk.length>=1&&p.hand.length>handLimit(st,seat)))
      return {type:'skill',skill:'zhiheng',cardIds:junk.slice(0,4).map(c=>c.id)};
  }
  // 装备：只换更好的（枭姬换装摸牌、白银狮子被换回血除外）
  const eqs=p.hand.filter(c=>equipSlot(c.type))
    .sort((x,y)=>equipValue(y)-equipValue(x));
  for(const eq of eqs){
    const slot=equipSlot(eq.type),old=p.equip[slot];
    if(!old||equipValue(eq)>equipValue(old)+2||
       (hasSkill(st,seat,'xiaoji')&&equipValue(eq)>=equipValue(old)-4)||
       (old.type==='baiyin'&&p.hp<p.maxHp))return play(eq);
  }
  // 直谏把多余装备给缺该槽的队友摸牌；黄天给主公闪
  if(hasSkill(st,seat,'zhijian')){
    for(const eq of eqs){
      const slot=equipSlot(eq.type);
      const ally=allies.find(t=>!t.equip[slot]);
      if(ally&&(p.equip[slot]||equipValue(eq)<=7))
        return {type:'skill',skill:'zhijian',cardIds:[eq.id],targets:[ally.seat]};
    }
  }
  const lord=lordSeat(st);
  if(lord!==seat&&lordSkillActive(st,lord,'huangtian')&&p.kingdom==='qun'&&
     !p.used.huangtian&&(p.role==='loyal'||p.role==='spy')){
    const give=p.hand.find(c=>c.type==='shandian')||
      (p.hand.filter(c=>c.type==='shan').length>=2?p.hand.find(c=>c.type==='shan'):null);
    if(give)return {type:'skill',skill:'huangtian',cardIds:[give.id],targets:[lord]};
  }
  // 五谷/桃园（桃园算净收益，不给敌人回血）
  const wugu=p.hand.find(c=>c.type==='wugu');
  if(wugu)return play(wugu);
  const taoyuan=p.hand.find(c=>c.type==='taoyuan');
  if(taoyuan){
    let v=p.hp<p.maxHp?10:0;
    for(const t of st.players){
      if(!t.alive||t.seat===seat||t.hp>=t.maxHp)continue;
      const s=stance(t.seat);
      v+=s<-5?(t.seat===lord?16:10):s>5?-8:-2;
    }
    if(v>4||p.hp===1)return play(taoyuan);
  }
  // 延时锦囊：只贴明确敌人（乐不思蜀贴威胁大的，兵粮贴手牌多的）
  for(const t of ['lebusishu','bingliang']){
    const c=aiFindCard(st,seat,t);
    if(!c)continue;
    const tgt=enemies.filter(e=>stance(e.seat)>=((aiBalance(st).even&&(p.role==='lord'||p.role==='loyal'))?5:8)&&!e.judge.some(j=>j.type===t)&&
      (t==='lebusishu'||distance(st,seat,e.seat)<=1||hasSkill(st,seat,'qicai'))&&
      !(hasSkill(st,e.seat,'weimu')&&isBlack(c)))
      .sort((x,y)=>aiTargetScore(st,seat,y,b)-aiTargetScore(st,seat,x,b))[0];
    if(tgt)return play(c,t,tgt.seat);
  }
  const shandian=p.hand.find(c=>c.type==='shandian');
  if(shandian&&p.hp>=3&&!p.judge.some(c=>c.type==='shandian'))return play(shandian);
  // 拆/顺：按区域价值选目标（优先敌装备/队友判定区，其次手牌）
  for(const t of ['chai','shun']){
    const c=aiFindCard(st,seat,t);
    if(!c)continue;
    const best=aiBestChaiShun(st,seat,t,c,b);
    if(best)return play(c,t,best.t.seat);
  }
  // 决斗：手牌/杀占优时打残血敌人；反贼优先决斗主公
  const juedou=aiFindCard(st,seat,'juedou');
  if(juedou){
    const mySha=p.hand.filter(c=>canUseAs(st,seat,c,'sha')).length;
    const tgt=enemies.filter(e=>stance(e.seat)>0&&
      !(hasSkill(st,e.seat,'kongcheng')&&!e.hand.length)&&
      !(hasSkill(st,e.seat,'weimu')&&isBlack(juedou)))
      .sort((x,y)=>aiTargetScore(st,seat,y,b)-aiTargetScore(st,seat,x,b))[0];
    if(tgt&&(mySha>=2||tgt.hand.length<=2||tgt.hp===1)&&(p.hp>1||mySha>=2))
      return play(juedou,'juedou',tgt.seat);
  }
  // 火攻：打残血/手牌少的敌人
  const huogong=aiFindCard(st,seat,'huogong');
  if(huogong&&p.hand.length>=2){
    const tgt=enemies.filter(e=>stance(e.seat)>0&&e.hand.length>0&&
      !(hasSkill(st,e.seat,'weimu')&&isBlack(huogong)))
      .sort((x,y)=>(x.hp-y.hp)||(x.hand.length-y.hand.length))[0];
    if(tgt&&(tgt.hp<=2||new Set(p.hand.map(c=>c.suit)).size>=3))
      return play(huogong,'huogong',tgt.seat);
  }
  // 借刀杀人：持刀者与被杀者都选敌人（反贼借刀砍主公）
  const jiedao=p.hand.find(c=>c.type==='jiedao');
  if(jiedao){
    let best=null;
    for(const holder of st.players){
      if(!holder.alive||holder.seat===seat||!holder.equip.weapon)continue;
      for(const victim of enemies){
        if(victim.seat===holder.seat||stance(victim.seat)<=0)continue;
        const v=aiTargetScore(st,seat,victim,b)+(stance(holder.seat)>0?4:-2);
        if(!best||v>best.v)best={holder,victim,v};
      }
    }
    if(best)return play(jiedao,null,null,[best.holder.seat,best.victim.seat]);
  }
  // 铁索连环：能连两个敌人且有火攻/火杀才连，否则重铸摸牌
  const tiesuo=aiFindCard(st,seat,'tiesuo');
  if(tiesuo){
    const tg=enemies.filter(e=>stance(e.seat)>5&&!e.chained).slice(0,2);
    const hasFire=p.hand.some(c=>c.type==='huosha'||c.type==='huogong');
    if(tg.length===2&&(hasFire||tg.every(t=>t.hp<=2)))
      return play(tiesuo,'tiesuo',null,tg.map(t=>t.seat));
    return play(tiesuo,'tiesuo',null,[]);
  }
  // 南蛮/万箭：净收益为正才放
  for(const t of ['nanman','wanjian']){
    const c=p.hand.find(x=>x.type===t);
    if(c&&aiAoeValue(st,seat,t,b)>=(p.role==='rebel'?(P(st,lord).hp<=2?6:aiBalance(st).even?13:10):(aiBalance(st).even?7:10)))return play(c);
  }
  // 杀：目标评分（残血/威胁/距离/防具克制），酒只用在能收割/打主公时
  const shaCands=p.hand.filter(c=>canUseAs(st,seat,c,'sha'));
  if(shaCands.length&&inRange.length&&st.shaCount<shaLimit(st,seat)){
    let best=null;
    for(const t of inRange){
      if(hasSkill(st,t.seat,'kongcheng')&&!t.hand.length)continue; // 空城杀不了
      if(p.role==='rebel'&&t.seat!==lord&&stance(t.seat)<8&&t.hp>1&&shaCands.length<2)continue; // 反贼不乱打中立（怕误伤同伙），杀多时可试探
      // 主公/忠臣无公开证据不乱杀中立者（很可能是忠臣/内奸，误伤帮反贼）；有打主公等行为才出手
      if((p.role==='lord'||p.role==='loyal')&&stance(t.seat)<3&&aliveSeats(st).length>3&&(st.round||1)<=20)continue;
      for(const c of shaCands){
        const as=isShaType(c.type)?c.type:'sha';
        let v=aiTargetScore(st,seat,t,b)-cardValue(c)*0.3;
        const armor=t.equip.armor&&t.equip.armor.type;
        const qinggang=p.equip.weapon&&p.equip.weapon.type==='qinggang';
        if(!qinggang){
          if(armor==='renwang'&&isBlack(c))v-=40;
          if(armor==='tengjia'&&as==='sha')v-=40;
          if(armor==='bagua')v-=6;
          if(armor==='baiyin')v-=3;
        }
        if(as==='huosha'&&t.chained)v+=10;
        if(as==='huosha'&&armor==='tengjia')v+=8;
        if(hasSkill(st,t.seat,'xiangle'))v-=4;
        if(!best||v>best.v)best={t,c,as,v};
      }
    }
    // 偶数局反贼收敛：主公手牌充足且自己只有一张杀时，有时留杀等队友先手，不无脑集火
    if(best&&p.role==='rebel'&&best.t.seat===lord&&aiBalance(st).even&&best.t.hp>2&&
       best.t.hand.length>=3&&shaCands.length<2&&
       (((seat+1)*2654435761+(st.turnCount||0)*40503)>>>0)%2===0)best=null;
    if(best&&best.v>0){
      const jiu=p.hand.find(c=>c.type==='jiu');
      if(jiu&&!st.jiuUsed&&(best.t.hp<=2||best.t.seat===lord||
         (best.t.hp===3&&best.t.hand.length<=1)))return play(jiu);
      return play(best.c,best.as,best.t.seat);
    }
  }
  // 主动技能：离间/反间/挑衅/强袭/驱虎/天义/乱武/缔盟/乱击/蛊惑
  const low1=aiLowCards(st,seat,1,c=>c.type!=='tao')[0];
  if(hasSkill(st,seat,'lijian')&&!p.used.lijian&&low1){
    const males=enemies.filter(t=>stance(t.seat)>0&&!FEMALE.has(genOf(t).id));
    if(males.length>=2)
      return {type:'skill',skill:'lijian',cardIds:[low1.id],
        targets:[males[0].seat,males[1].seat]};
  }
  if(hasSkill(st,seat,'fanjian')&&!p.used.fanjian&&p.hand.length>=3){
    const tgt=enemies.find(t=>stance(t.seat)>5);
    if(tgt)return {type:'skill',skill:'fanjian',cardIds:[],targets:[tgt.seat]};
  }
  if(hasSkill(st,seat,'tiaoxin')&&!p.used.tiaoxin){
    const tgt=enemies.find(t=>stance(t.seat)>5&&
      distance(st,t.seat,seat)<=attackRange(st,t.seat));
    if(tgt&&(p.hand.some(c=>canUseAs(st,seat,c,'shan'))||tgt.hand.length<=1))
      return {type:'skill',skill:'tiaoxin',cardIds:[],targets:[tgt.seat]};
  }
  if(hasSkill(st,seat,'qiangxi')&&!p.used.qiangxi&&inRange.length){
    const tgt=inRange.find(t=>stance(t.seat)>0);
    const weaponCard=p.hand.find(c=>WEAPON_RANGE[c.type]&&
      (!p.equip.weapon||equipValue(c)<=equipValue(p.equip.weapon)));
    if(tgt&&weaponCard)
      return {type:'skill',skill:'qiangxi',cardIds:[weaponCard.id],targets:[tgt.seat]};
    if(tgt&&p.hp>=3&&tgt.hp<=2)
      return {type:'skill',skill:'qiangxi',cardIds:[],targets:[tgt.seat]};
  }
  const bigCard=p.hand.some(c=>c.num>=10);
  if(hasSkill(st,seat,'quhu')&&!p.used.quhu&&bigCard){
    const tgt=enemies.find(t=>stance(t.seat)>5&&t.hp>p.hp);
    if(tgt)return {type:'skill',skill:'quhu',cardIds:[],targets:[tgt.seat]};
  }
  if(hasSkill(st,seat,'tianyi')&&!p.used.tianyi&&bigCard&&shaCands.length){
    const tgt=enemies.find(t=>stance(t.seat)>0);
    if(tgt)return {type:'skill',skill:'tianyi',cardIds:[],targets:[tgt.seat]};
  }
  if(hasSkill(st,seat,'luanwu')&&!p.flags.luanwuUsed&&p.role!=='loyal'&&
     !(p.role==='spy'&&!aiSpyLate(st))){
    if(aiAoeValue(st,seat,'nanman',b)>=14)return {type:'skill',skill:'luanwu',cardIds:[],targets:[]};
  }
  if(hasSkill(st,seat,'dimeng')&&!p.used.dimeng){
    const ally=allies.find(t=>t.hand.length<=1);
    const enemy=enemies.find(t=>stance(t.seat)>5&&t.hand.length>=4);
    if(ally&&enemy){
      const diff=Math.abs(ally.hand.length-enemy.hand.length);
      const cards=aiLowCards(st,seat,diff,c=>c.type!=='tao');
      if(cards.length===diff)
        return {type:'skill',skill:'dimeng',cardIds:cards.map(c=>c.id),
          targets:[ally.seat,enemy.seat]};
    }
  }
  if(hasSkill(st,seat,'luanji')&&aiAoeValue(st,seat,'wanjian',b)>=10){
    const bySuit={};
    for(const c of aiLowCards(st,seat,99,c=>c.type!=='tao'&&c.type!=='shan'))
      (bySuit[c.suit]=bySuit[c.suit]||[]).push(c);
    const pair=Object.values(bySuit).find(cs=>cs.length>=2);
    if(pair)return {type:'skill',skill:'luanji',cardIds:pair.slice(0,2).map(c=>c.id),targets:[]};
  }
  if(hasSkill(st,seat,'guhuo')&&p.hand.length>=4){
    const junk=aiLowCards(st,seat,1,c=>!['tao','wuxie'].includes(c.type)&&
      !isShaType(c.type)&&cardValue(c)<=5)[0];
    if(junk)return {type:'skill',skill:'guhuo',cardIds:[junk.id],targets:[]};
  }
  // 仁德：给队友牌（残血时给两张回血，手牌超限时分牌）
  if(hasSkill(st,seat,'rende')&&allies.length){
    const ally=[...allies].sort((x,y)=>x.hand.length-y.hand.length)[0];
    if(p.hp<p.maxHp&&!p.flags.rendeHealed&&(p.flags.rendeGiven||0)<2&&p.hand.length>=2){
      const cards=aiLowCards(st,seat,2-(p.flags.rendeGiven||0));
      return {type:'skill',skill:'rende',cardIds:cards.map(c=>c.id),targets:[ally.seat]};
    }
    if(p.hand.length>handLimit(st,seat)){
      const cards=aiLowCards(st,seat,p.hand.length-handLimit(st,seat));
      return {type:'skill',skill:'rende',cardIds:cards.map(c=>c.id),targets:[ally.seat]};
    }
  }
  // 最后：血不满且桃有富余就吃掉
  if(taos.length&&p.hp<p.maxHp&&taos.length>=2)return play(taos[0]);
  return {type:'endPlay'};
}
export function pumpStep(st,isControlled){
  process(st);
  if(st.phase==='over')return false;
  const actor=currentActor(st);
  if(actor==null)return false;
  if(st.phase==='select'){
    // 主公先选；其余可同时选
    let acted=false;
    for(const p of st.players){
      if(st.phase!=='select')break;
      if(!st.select.picked[p.seat]&&st.select.options[p.seat]&&
         st.select.options[p.seat].length&&isControlled(p.seat)){
        applyAction(st,p.seat,aiAction(st,p.seat));acted=true;
      }
    }
    return acted;
  }
  if(!isControlled(actor)){
    // 自动阶段（判定/摸牌等）已由 process 推进；真人出牌阶段等待
    return false;
  }
  const act=aiAction(st,actor);
  if(!act)return false;
  const r=applyAction(st,actor,act);
  if(!r.ok){
    // AI 动作非法时兜底，避免卡死
    if(st.pending)applyPending(st,actor,st.pending.kind==='choose'
      ?{type:'choose',option:(st.pending.options.find(o=>o.id==='no')||st.pending.options[0]).id,cardIds:[],targets:[]}
      :st.pending.kind==='discard'
        ?{type:'discard',cardIds:P(st,actor).hand.slice(0,st.pending.need).map(c=>c.id)}
        :{type:'pass'});
    else if(st.stage==='play')applyAction(st,actor,{type:'endPlay'});
    else return false;
  }
  process(st);
  return true;
}
export function pumpAll(st,isControlled,maxSteps=30000){
  let steps=0;
  while(st.phase!=='over'&&steps<maxSteps){
    if(!pumpStep(st,isControlled))break;
    steps++;
  }
  return steps;
}

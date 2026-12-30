// v.22: 表情/MVP/强度/音效开关/AI难度
import assert from 'node:assert';
import fs from 'node:fs';
import { createGame, viewFor, pumpAll } from '../js/engine.js';
import { generalPower, GENERALS } from '../js/data.js';
import { Room } from '../js/room.js';

// 强度评级全覆盖
for (const g of GENERALS) assert.ok(['S','A','B','C'].includes(generalPower(g)), g.id);
assert.equal(generalPower(GENERALS.find(g=>g.id==='lvbu')),'S');

// AI难度写入状态与视图
for (const lvl of ['easy','normal','hard']) {
  const st = createGame(Array.from({length:5},(_,i)=>({name:'P'+i,isAI:true})), Math.random, {aiLevel:lvl});
  assert.equal(st.aiLevel, lvl);
  assert.equal(viewFor(st,0).aiLevel, lvl);
  const sel = viewFor(st, st.turnSeat).select;
  assert.ok(Object.values(sel.generals).every(g=>g.power), 'select power');
}
const stBad = createGame(Array.from({length:5},(_,i)=>({name:'P'+i,isAI:true})), Math.random, {aiLevel:'x'});
assert.equal(stBad.aiLevel,'normal');

// 全AI对局跑完 + MVP统计
for (const lvl of ['easy','hard']) {
  const st = createGame(Array.from({length:6},(_,i)=>({name:'P'+i,isAI:true})), Math.random, {aiLevel:lvl});
  const steps=pumpAll(st,()=>true,30000);
  assert.equal(st.phase,'over', lvl+' game finishes steps='+steps);
  const v = viewFor(st,0);
  assert.ok(v.mvp && v.mvp.stats, 'mvp exists');
  const totalDmg = v.players.reduce((s,p)=>s+p.stats.dmg,0);
  assert.ok(totalDmg>0,'damage tracked '+totalDmg);
  console.log(lvl,'winner',st.winner,'mvp',v.mvp.name,v.mvp.stats,'steps',steps);
}

// 表情广播（玩家+观战）
{
  const room = new Room('123456',5,'房主');
  const msgs=[];
  const mk=()=>({send:t=>msgs.push(JSON.parse(t)),close(){}});
  const host=mk(); room.attach(host,0);
  const j=room.join('客人'); const guest=mk(); guest._token=j.token; room.attach(guest,j.seat);
  msgs.length=0;
  room.onMessage(guest,j.seat,JSON.stringify({type:'emoji',emoji:'😂'}));
  assert.ok(msgs.some(m=>m.type==='emoji'&&m.seat===j.seat&&m.emoji==='😂'),'emoji broadcast');
}

// 前端开关/按钮存在
const html = fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
for (const k of ['data-toggle="sfx"','data-level="easy"','data-level="hard"','emojibar','mvppanel','powerbadge','sg_sfx','sg_ai_level'])
  assert.ok(html.includes(k), 'html has '+k);
console.log('upgrade2 PASS');

// AI 智商专项测试：身份推断/内奸伪装/忠臣护主/反贼集火/目标评分/桃酒救援/拆顺选区
// + 近似技能补全（固政/巧变判定区/蛊惑质疑/苦肉失去体力）
// 运行：node test/ai-smart-test.mjs（纯引擎，无浏览器）
import { createGame, aiAction, applyAction, pumpAll } from '../js/engine.js';

const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); console.log('ok -', m); };
let cid = 1000;
const card = (type, suit = 'spade', num = 7) => ({ id: ++cid, type, suit, num });

// 构造确定局面：5 人，座位角色由 roles 指定（默认 主/忠/反/反/内）
function mkState(roles = ['lord', 'loyal', 'rebel', 'rebel', 'spy']) {
  const st = createGame(roles.map((_, i) => ({ name: 'P' + i, isAI: true })));
  st.phase = 'playing'; st.select = null; st.stage = 'play'; st.pending = null;
  st.stack = []; st.events = []; st.log = []; st.winner = null;
  st.shaCount = 0; st.jiuUsed = false; st.jiuBoost = 0;
  st.turnFlags = { skipPlay: false, skipDraw: false, skipJudge: false, skipDiscard: false, drawMod: 0, luoyi: false };
  st.players.forEach((p, i) => {
    p.role = roles[i]; p.general = 'caoren'; p.kingdom = 'wei';
    p.hp = p.maxHp = 4; p.hand = []; p.judge = []; p.alive = true;
    p.equip = { weapon: null, armor: null, plus: null, minus: null };
    p.revealed = roles[i] === 'lord'; p.used = {}; p.flags = {};
    p.huashen = []; p.huashenSkill = null; p.gainedSkills = []; p.chained = false; p.flipped = false;
  });
  st.turnSeat = 0;
  return st;
}
const show = (st, seat, type, targets, action = 'play') =>
  st.events.push({ kind: 'show', seat, action, cards: [{ id: ++cid, type, suit: 'spade', num: 7 }], targets });

// 1. 忠臣绝不主动打主公：射程内只有主公时宁可结束出牌
{
  const st = mkState();
  for (const i of [2, 4]) { st.players[i].alive = false; st.players[i].revealed = true; }
  st.players[3].general = 'zhugeliang'; // 空城无手牌杀不了，射程内可打的只有主公
  st.turnSeat = 1; st.players[1].hand = [card('sha')];
  const act = aiAction(st, 1);
  assert(act.type === 'endPlay', '忠臣射程内只有主公时不打主公: ' + JSON.stringify(act));
}
// 2. 反贼集火主公：宁打满血主公，不补刀 1 血忠臣
{
  const st = mkState();
  st.turnSeat = 2;
  st.players[2].hand = [card('sha')];
  st.players[2].equip.weapon = card('qinglong');
  st.players[1].hp = 1;
  const act = aiAction(st, 2);
  assert(act.type === 'play' && act.target === 0, '反贼集火主公而非补刀残血忠臣: ' + JSON.stringify(act));
}
// 3. 身份推断：打主公者是敌人、救主公者是队友（忠臣视角选目标）
{
  const st = mkState();
  show(st, 2, 'sha', [0]);            // P2 打过主公 -> 疑似反贼
  show(st, 3, 'tao', [0], 'respond'); // P3 救过主公 -> 疑似忠臣
  st.turnSeat = 1;
  st.players[1].hand = [card('sha')];
  st.players[1].equip.weapon = card('fangtian');
  const act = aiAction(st, 1);
  assert(act.target === 2, '忠臣按公开行为打疑似反贼、不打救主者: ' + JSON.stringify(act));
}
// 4. 内奸前期伪装：帮主公打反贼 + 濒死救主公
{
  const st = mkState();
  show(st, 2, 'sha', [0]);
  st.turnSeat = 4; st.players[0].hp = 2;
  st.players[4].hand = [card('sha')];
  st.players[4].equip.weapon = card('fangtian');
  const act = aiAction(st, 4);
  assert(act.target === 2, '内奸前期帮主公打反贼不暴露: ' + JSON.stringify(act));

  const st2 = mkState();
  st2.pending = { kind: 'dying', actor: 4, target: 0, need: 1, frame: {} };
  st2.players[4].hand = [card('tao', 'heart')];
  assert(aiAction(st2, 4).type === 'respond', '内奸前期濒死救主公伪装');
}
// 5. 内奸后期收割：只剩两人打主公；忠臣还在且主公残血时不下死手
{
  const st = mkState();
  for (const i of [1, 2, 3]) { st.players[i].alive = false; st.players[i].revealed = true; }
  st.turnSeat = 4; st.players[4].hand = [card('sha')];
  const act = aiAction(st, 4);
  assert(act.target === 0, '内奸只剩与主公两人时收割主公: ' + JSON.stringify(act));

  const st2 = mkState();
  for (const i of [2, 3]) { st2.players[i].alive = false; st2.players[i].revealed = true; }
  st2.turnSeat = 4; st2.players[0].hp = 2;
  st2.players[4].hand = [card('sha')];
  st2.players[4].equip.weapon = card('fangtian');
  const act2 = aiAction(st2, 4);
  assert(act2.target === 1, '反贼全灭但忠臣还在、主公残血时内奸先打忠臣: ' + JSON.stringify(act2));
}
// 6. 目标评分：同为疑似反贼，优先补刀残血少手牌者
{
  const st = mkState();
  show(st, 2, 'sha', [0]); show(st, 3, 'sha', [0]);
  st.players[2].hp = 1; st.players[2].hand = [];
  st.players[3].hp = 4; st.players[3].hand = [card('shan'), card('shan'), card('tao', 'heart')];
  st.turnSeat = 0; st.players[0].hand = [card('sha')];
  st.players[0].equip.weapon = card('fangtian');
  const act = aiAction(st, 0);
  assert(act.target === 2, '主公优先补刀残血疑似反贼: ' + JSON.stringify(act));
}
// 7. 拆顺选区：拆敌装备不拆敌判定区；可拆队友判定区救援
{
  const st = mkState();
  show(st, 2, 'sha', [0]);
  st.turnSeat = 1; st.players[1].hand = [card('chai')];
  st.players[2].equip.weapon = card('qinglong');
  st.players[2].judge = [card('lebusishu', 'heart')];
  st.players[2].hand = [card('shan')];
  const act = aiAction(st, 1);
  assert(act.target === 2, '过河拆桥拆疑似反贼: ' + JSON.stringify(act));
  st.pending = { kind: 'choose', actor: 1,
    options: [{ id: 'hand' }, { id: 'weapon' }, { id: 'judge' }],
    resume: { t: 'chaiShun', trick: { trick: 'chai', targets: [2], idx: 0 } } };
  assert(aiAction(st, 1).option === 'weapon', '拆桥优先拆装备而非帮敌人拆乐不思蜀');

  const st2 = mkState();
  show(st2, 3, 'tao', [0], 'respond'); // P3 疑似忠臣，判定区有乐不思蜀
  st2.players[3].judge = [card('lebusishu', 'heart')];
  st2.players[2].hand = [card('shan'), card('shan'), card('sha')];
  st2.turnSeat = 1; st2.players[1].hand = [card('chai')];
  const act2 = aiAction(st2, 1);
  assert(act2.target === 3, '拆桥优先拆队友判定区救援: ' + JSON.stringify(act2));
}
// 8. 桃酒救援：救队友/自救，不救敌人
{
  const mk = target => {
    const st = mkState();
    show(st, 2, 'sha', [0]);            // P2 疑似反贼
    show(st, 3, 'tao', [0], 'respond'); // P3 疑似忠臣
    st.pending = { kind: 'dying', actor: 1, target, need: 1, frame: {} };
    st.players[1].hand = [card('tao', 'heart')];
    return aiAction(st, 1);
  };
  assert(mk(3).type === 'respond', '忠臣出桃救疑似队友');
  assert(mk(2).type === 'pass', '忠臣不出桃救疑似反贼');
  assert(mk(0).type === 'respond', '忠臣出桃救主公');

  const st = mkState();
  st.pending = { kind: 'dying', actor: 1, target: 1, need: 1, frame: {} };
  st.players[1].hand = [card('jiu')];
  assert(aiAction(st, 1).type === 'respond', '濒死自救可用酒');
}
// 9. 无懈可击：护主公/抵消敌人无中，不护敌人
{
  const mk = (trick, wuxieTarget) => {
    const st = mkState();
    show(st, 2, 'sha', [0]);
    st.pending = { kind: 'wuxie', actor: 1, target: wuxieTarget,
      frame: { trick, negated: false, wuxieTarget, src: 2 } };
    st.players[1].hand = [card('wuxie')];
    return aiAction(st, 1);
  };
  assert(mk('lebusishu', 0).type === 'respond', '无懈保护主公免乐不思蜀');
  assert(mk('lebusishu', 2).type === 'pass', '不无懈保护疑似反贼');
  assert(mk('wuzhong', 2).type === 'respond', '无懈抵消疑似反贼的无中生有');
}
// 10. 固政（近似补全）：他人弃牌阶段结束时还一张、其余归张昭张纮
{
  const st = mkState();
  show(st, 2, 'sha', [0]); // 弃牌者是疑似反贼，还他烂牌
  st.players[1].general = 'zhangzhaozhanghong';
  const tao = card('tao', 'heart'), sha = card('sha'), shan = card('shan');
  st.players[2].hand = [tao, sha, shan];
  st.turnSeat = 2; st.stage = 'discard';
  st.pending = { kind: 'discard', actor: 2, need: 2 };
  assert(applyAction(st, 2, { type: 'discard', cardIds: [sha.id, shan.id] }).ok, '弃牌阶段弃两张');
  assert(st.pending && st.pending.actor === 1, '固政在他人弃牌后触发询问');
  const act = aiAction(st, 1);
  assert(act.option === 'c' + sha.id, '固政还敌人低价值牌: ' + JSON.stringify(act));
  assert(applyAction(st, 1, act).ok, '固政结算');
  assert(st.players[1].hand.some(c => c.id === shan.id), '固政其余弃牌归张昭张纮');
  assert(st.players[2].hand.some(c => c.id === tao.id) &&
         st.players[2].hand.some(c => c.id === sha.id), '固政弃牌者得回一张');
}
// 11. 巧变（近似补全）：跳过出牌可移动判定区牌
{
  const st = mkState();
  st.players[1].general = 'zhanghe';
  st.players[1].hand = [card('shan')];
  st.players[2].judge = [card('lebusishu', 'heart')];
  st.turnSeat = 1;
  st.pending = { kind: 'choose', actor: 1,
    options: [{ id: 'play' }, { id: 'no' }], needCards: [1, 1], needTargets: [0, 2],
    resume: { t: 'qiaobian' } };
  const r = applyAction(st, 1, { type: 'choose', option: 'play',
    cardIds: [st.players[1].hand[0].id], targets: [2, 3] });
  assert(r.ok && st.players[3].judge.some(c => c.type === 'lebusishu') &&
         st.players[2].judge.length === 0, '巧变移动判定区乐不思蜀到另一人');
}
// 12. 蛊惑（近似补全）：质疑为假质疑者摸牌；为真红桃不可无懈、质疑者失去体力
{
  const st = mkState();
  st.players[1].general = 'yuji';
  const junk = card('shan');
  st.players[1].hand = [junk];
  st.turnSeat = 1;
  assert(applyAction(st, 1, { type: 'skill', skill: 'guhuo', cardIds: [junk.id], targets: [] }).ok, '蛊惑扣置');
  assert(applyAction(st, 1, { type: 'choose', option: 'wuzhong', cardIds: [], targets: [] }).ok, '蛊惑声明无中');
  const before = st.players[2].hand.length;
  for (const [seat, option] of [[2, 'question'], [3, 'trust'], [4, 'trust'], [0, 'trust']])
    assert(applyAction(st, seat, { type: 'choose', option, cardIds: [], targets: [] }).ok, '蛊惑质疑询问 ' + seat);
  assert(st.players[2].hand.length === before + 1, '蛊惑质疑为假：质疑者摸一张');
  assert(st.players[1].hand.length === 0, '蛊惑为假：声明牌作废不生效');

  const st2 = mkState();
  st2.players[1].general = 'yuji';
  const real = card('wuzhong', 'heart');
  st2.players[1].hand = [real];
  st2.players[2].hand = [card('wuxie')];
  st2.turnSeat = 1;
  applyAction(st2, 1, { type: 'skill', skill: 'guhuo', cardIds: [real.id], targets: [] });
  applyAction(st2, 1, { type: 'choose', option: 'wuzhong', cardIds: [], targets: [] });
  for (const [seat, option] of [[2, 'question'], [3, 'trust'], [4, 'trust'], [0, 'trust']])
    applyAction(st2, seat, { type: 'choose', option, cardIds: [], targets: [] });
  assert(st2.players[2].hp === 3, '蛊惑质疑为真：质疑者失去1点体力');
  assert(st2.players[1].hand.length === 2, '蛊惑红桃为真：无中生效且未被无懈抵消');
}
// 13. 苦肉是失去体力：不触发卖血（遗计）
{
  const st = mkState();
  st.players[1].general = 'huanggai';
  st.players[1].huashenSkill = 'yiji';
  st.players[1].hp = 3;
  st.turnSeat = 1;
  assert(applyAction(st, 1, { type: 'skill', skill: 'kurou', cardIds: [], targets: [] }).ok, '苦肉发动');
  assert(st.players[1].hp === 2 && st.players[1].hand.length === 2 && !st.pending,
    '苦肉掉血摸两张且不触发遗计询问');
}
// 14. 全 AI 对局能打完（5/8 人各 8 局）
for (const n of [5, 8]) {
  for (let g = 0; g < 8; g++) {
    const st = createGame(Array.from({ length: n }, (_, i) => ({ name: 'P' + i, isAI: true })));
    const steps = pumpAll(st, () => true, 30000);
    assert(st.phase === 'over' && steps < 30000, `${n}人全AI第${g + 1}局打完 winner=${st.winner} steps=${steps}`);
  }
}
console.log('ai-smart-test PASS');

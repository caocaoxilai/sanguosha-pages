// 观战模式专项测试（纯 Node，不需浏览器）：
// 等待未满员正常入座 / 满员与已开局转观战 / 上限 4 / 公开视图不漏手牌与未公开身份 /
// 观战只能聊天（标注 spectator）不能出牌响应 / 断开释放名额 / restart 后晋升入座 /
// transport _ensureSeat 观战去重与晋升后凭 token 认座。
// 运行：node test/spectator-test.mjs
import { readFileSync } from 'node:fs';
import { Room, MAX_SPECTATORS } from '../js/room.js';

const assert = (c, msg) => { if (!c) throw new Error('ASSERT: ' + msg); console.log('ok -', msg); };
const fakeConn = token => ({
  _token: token, msgs: [], closed: false,
  send(t) { this.msgs.push(JSON.parse(t)); },
  close() { this.closed = true; },
  last(type) { return [...this.msgs].reverse().find(m => m.type === type); },
});
const say = (conn, obj) => conn.onmessage(JSON.stringify(obj));

// ---------- 1. 等待中未满员正常入座，满员转观战，上限 4 ----------
{
  const room = new Room('111111', 5, '房主');
  const host = fakeConn(room.state.seats[0].token);
  room.attach(host, 0);
  for (let i = 1; i <= 4; i++) {
    const r = room.join('玩家' + i);
    assert(r.seat === i && r.spectator === false, '等待未满员正常入座 seat=' + i);
  }
  const spec = room.join('路人甲');
  assert(spec.seat === -1 && spec.spectator === true && spec.spectatorCount === 1,
    '等待已满员转观战 seat=-1 spectator=true');
  const specConn = fakeConn(spec.token);
  assert(room.attach(specConn, -1) === true, '观战者 attach 成功');
  const view = specConn.last('state');
  assert(view.spectator === true && view.you === -1 && view.spectatorCount === 1,
    '观战视图 spectator:true you:-1 spectatorCount:1');
  assert(view.seats.length === 5 && view.game === null, '观战者看到座位公开信息（未开局 game=null）');
  const hostView = host.last('state');
  assert(hostView.spectator === false && hostView.spectatorCount === 1 &&
    hostView.spectators[0].name === '路人甲', '玩家视图带 spectator:false 与观战名单/人数');
  assert(!JSON.stringify(view).includes('token'), '观战视图无 token 泄露');

  for (let i = 2; i <= MAX_SPECTATORS; i++) assert(!room.join('观战' + i).error, '观战者 ' + i + ' 加入');
  const over = room.join('观战超额');
  assert(over.error && /观战人数已满/.test(over.error), '观战超上限被拒：' + over.error);

  // 观战聊天标注 + 玩家聊天不标注，观战者也能收到玩家聊天
  say(specConn, { type: 'chat', text: '打得好' });
  const chatAtHost = host.last('chat');
  assert(chatAtHost && chatAtHost.from === '路人甲' && chatAtHost.spectator === true,
    '观战聊天广播标注 spectator:true');
  say(host, { type: 'chat', text: '欢迎观战' });
  const chatAtSpec = specConn.last('chat');
  assert(chatAtSpec && chatAtSpec.spectator === false, '观战者收到玩家聊天 spectator:false');

  // 观战者不能开局/托管（等待阶段）
  say(specConn, { type: 'start' });
  assert(room.state.started === false, '观战者 start 被拒绝，未开局');
  assert(specConn.last('error'), '观战者操作收到 error 回复');

  // 断开释放观战名额
  specConn.onclose();
  assert(room.spectatorCount === MAX_SPECTATORS - 1, '观战者断开释放名额');
  assert(!room.join('替补观战').error, '释放后新观战者可加入');
  room.destroy();
}

// ---------- 2. 已开局加入观战：不漏手牌/未公开身份/选将候选，不能出牌响应 ----------
{
  const room = new Room('222222', 5, '房主');
  const host = fakeConn(room.state.seats[0].token);
  room.attach(host, 0);
  const guest = room.join('朋友');
  const guestConn = fakeConn(guest.token);
  room.attach(guestConn, guest.seat);
  say(host, { type: 'start' }); // AI 补位到 5
  assert(room.state.started && room.state.seats.length === 5, '开局 AI 补位到 5 人');

  const spec = room.join('迟到者');
  assert(spec.spectator === true && spec.seat === -1, '已开局新加入者成为观战者');
  const specConn = fakeConn(spec.token);
  room.attach(specConn, -1);
  let view = specConn.last('state');
  assert(view.game && view.game.phase === 'select', '观战者收到选将阶段公开视图');
  assert(view.game.select.options.length === 0 &&
    Object.keys(view.game.select.generals).length === 0, '观战者看不到任何人选将候选');
  assert(view.game.players.every(p => p.hand === null), '选将阶段观战者无手牌信息');
  assert(view.game.players.every(p => p.role === null || p.role === 'lord'),
    '观战者只看到已公开的主公身份');

  // 全员托管推进选将到出牌阶段
  say(host, { type: 'auto', value: true });
  say(guestConn, { type: 'auto', value: true });
  for (let i = 0; i < 200 && room.state.game.phase === 'select'; i++) room.alarm();
  assert(room.state.game.phase === 'playing', '选将完成进入出牌阶段');
  view = room.viewPayload(-1);
  const game = room.state.game;
  assert(view.game.players.every(p => p.hand === null && p.handCount === game.players[p.seat].hand.length),
    '观战者只见手牌数量不见手牌');
  assert(view.game.players.every(p => p.role === null || p.role === 'lord' || !game.players[p.seat].alive),
    '观战者不见未公开身份（仅主公/阵亡者公开）');
  assert(view.game.mySkills.length === 0, '观战者 mySkills 为空');
  const viewJson = JSON.stringify(view);
  const handIds = game.players.flatMap(p => p.hand.map(c => c.id));
  assert(handIds.length > 0 && handIds.every(id => !viewJson.includes('"id":' + id)),
    '观战视图 JSON 不含任何手牌 id（共 ' + handIds.length + ' 张手牌）');
  assert(!viewJson.includes('token'), '对局中观战视图无 token 泄露');
  assert(Array.isArray(view.game.log) && view.game.log.length > 0 &&
    Array.isArray(view.game.events), '观战者收到日志与中央出牌事件');

  // pending 脱敏：观星 prompt/pool 含牌堆顶，未公开信息不得给观战者
  const savedPending = game.pending;
  game.pending = { kind: 'choose', actor: 0, target: null, need: null, context: null,
    prompt: '【观星】牌堆顶：秘密牌', options: [{ id: 'ok', label: '确认' }],
    needCards: [0, 5], needTargets: null, targetSeats: null,
    pool: [{ id: 987654, type: 'sha', suit: 'spade', num: 1 }], frame: null, deadline: Date.now() + 25000 };
  const specPending = room.viewPayload(-1).game.pending;
  assert(specPending.prompt === null && specPending.pool === null && specPending.options === null &&
    !JSON.stringify(specPending).includes('秘密牌') && !JSON.stringify(specPending).includes('987654'),
    '观战 pending 脱敏：prompt/pool/options 不泄漏未公开信息');
  assert(specPending.kind === 'choose' && specPending.actor === 0, '观战 pending 保留公开字段 kind/actor');
  game.pending = { kind: 'wugu', actor: 1, target: null, need: null, context: null,
    prompt: '五谷丰登：选择一张牌', options: null, needCards: null, needTargets: null,
    targetSeats: null, pool: [{ id: 12345, type: 'tao', suit: 'heart', num: 3 }], frame: null,
    deadline: Date.now() + 25000 };
  assert(room.viewPayload(-1).game.pending.pool.length === 1, '五谷丰登亮出的公开 pool 观战者可见');
  game.pending = savedPending;

  // 观战者出牌/响应被拒，对局不受影响；聊天仍可
  const before = JSON.stringify(game.players.map(p => [p.hp, p.hand.length]));
  say(specConn, { type: 'action', action: { type: 'play', cardId: handIds[0] } });
  say(specConn, { type: 'action', action: { type: 'respond', cardId: handIds[0] } });
  say(specConn, { type: 'auto', value: true });
  assert(JSON.stringify(game.players.map(p => [p.hp, p.hand.length])) === before,
    '观战者 action/auto 不影响对局');
  assert(specConn.last('error') && /观战者不能操作/.test(specConn.last('error').error),
    '观战者出牌收到拒绝 error');
  say(specConn, { type: 'chat', text: '这局精彩' });
  assert(host.last('chat').spectator === true, '对局中观战聊天标注 spectator:true');

  // ---------- 3. restart 回大厅：观战者晋升入座 ----------
  game.phase = 'over';
  say(host, { type: 'restart' });
  assert(room.state.started === false && room.spectatorCount === 0, 'restart 后观战者已晋升，无观战者');
  const promotedSeat = room.seatOfToken(spec.token);
  assert(promotedSeat === 2, '观战者晋升入座 seat=' + promotedSeat + '（房主+朋友之后）');
  const promotedView = specConn.last('state');
  assert(promotedView.spectator === false && promotedView.you === 2 && promotedView.spectatorCount === 0,
    '晋升后视图 spectator:false you:2');
  say(specConn, { type: 'chat', text: '我上桌了' });
  assert(host.last('chat').spectator === false, '晋升后聊天不再标注观战');
  room.destroy();
}

// ---------- 4. transport _ensureSeat：观战去重、晋升后凭 token 认座 ----------
{
  globalThis.window = globalThis;
  eval(readFileSync(new URL('../js/transport.js', import.meta.url), 'utf8'));
  const T = globalThis.SgTransport;
  const room = new Room('333333', 5, '房主');
  const host = fakeConn(room.state.seats[0].token);
  room.attach(host, 0);
  say(host, { type: 'start' }); // 已开局（AI 补满）
  T.room = room; T._cidSeat = {};
  const a = T._ensureSeat({ cid: 'cid-a', name: '观战A', token: null });
  assert(a.spectator === true && a.seat === -1 && a.spectatorCount === 1,
    'transport: 已开局加入结果 spectator:true seat:-1');
  const b = T._ensureSeat({ cid: 'cid-a', name: '观战A', token: null });
  assert(b.token === a.token && room.spectatorCount === 1, 'transport: 同 cid 重复 join 不占多观战位');
  const c = T._ensureSeat({ cid: 'cid-b', name: '观战A', token: a.token });
  assert(c.spectator === true && c.token === a.token && room.spectatorCount === 1,
    'transport: 凭观战 token 重连回原观战位');
  // restart 晋升后，旧观战 token 应认成玩家座位
  const specConn = fakeConn(a.token);
  room.attach(specConn, -1);
  room.state.game.phase = 'over';
  say(host, { type: 'restart' });
  const d = T._ensureSeat({ cid: 'cid-a', name: '观战A', token: a.token });
  assert(d.spectator === false && d.seat === 1, 'transport: 晋升后凭 token 认座 seat=1 spectator:false');
  room.destroy();
}

console.log('SPECTATOR TEST PASS');

// 房间逻辑：由 Cloudflare Durable Object 版移植，状态存内存 Map，
// alarm 换成 setTimeout，WebSocket Hibernation 换成连接集合。规则/消息协议与现版一致。
import { createGame, applyAction, viewFor, pumpStep, tick, currentActor } from './engine.js';

const AI_NAMES = ['AI·子龙','AI·孟德','AI·孔明','AI·伯符','AI·奉孝','AI·公瑾','AI·文远','AI·子义'];
// AI 速度三档（房主大厅可选，默认慢档）：慢 1200ms / 正常 900ms / 快 650ms。
// 房主页面把选择写到 window.__SG_AI_SPEED 并存 localStorage；Room 每次调度现读，
// 等待房间里改档也能在开局/下一步生效。__AI_DELAY_MS 仅供测试加速覆盖。
export const AI_SPEED_MS = { slow: 1200, normal: 900, fast: 650 };
function aiBaseDelayMs() {
  if (typeof window === 'undefined') return AI_SPEED_MS.slow;
  if (window.__AI_DELAY_MS) return window.__AI_DELAY_MS;
  let speed = window.__SG_AI_SPEED;
  if (!AI_SPEED_MS[speed]) {
    try { speed = window.localStorage && window.localStorage.getItem('sg_ai_speed'); } catch {}
  }
  return AI_SPEED_MS[speed] || AI_SPEED_MS.slow;
}
// AI 节奏节流：房主页面把中央展示+语音播报积压写到 window.__SG_PACE_EXTRA_MS，
// AI 步进间隔随积压放慢（播报关闭时页面写 0，恢复所选档位速度）；真人 action 不走这里、不受影响。
// 积压额外等待上限 1800ms，慢档总间隔最多约 3000ms，不拖沓。
// 测试用 __AI_DELAY_MS 加速时（<400）不叠加节流，避免回归测试被拖慢；__SG_PACE_FORCE 可强制开启验证。
function aiDelayMs() {
  const base = aiBaseDelayMs();
  if (typeof window === 'undefined') return base;
  if (base < 400 && !window.__SG_PACE_FORCE) return base;
  const extra = Number(window.__SG_PACE_EXTRA_MS) || 0;
  return base + Math.max(0, Math.min(1800, extra));
}

export class Room {
  constructor(code, size, hostName) {
    this.state = {
      code, size, host:0, started:false, game:null,
      seats:[{ name:safeName(hostName), token:newToken(), isAI:false, connected:false, auto:false, voice:false }],
    };
    this.sockets = new Map(); // seat -> Set<WSConn>
    this.timer = null;
    this.lastActive = Date.now();
  }

  join(name) {
    const st = this.state;
    if (st.started) return { error:'对局已开始，不能加入', status:409 };
    if (st.seats.length >= st.size) return { error:'房间已满', status:409 };
    const token = newToken();
    const seat = st.seats.length;
    st.seats.push({ name:safeName(name), token, isAI:false, connected:false, auto:false, voice:false });
    this.lastActive = Date.now();
    this.broadcast();
    return { code:st.code, seat, token };
  }

  seatOfToken(token) {
    return this.state.seats.findIndex(s => s.token && s.token === token);
  }

  attach(conn, seat) {
    if (!this.sockets.has(seat)) this.sockets.set(seat, new Set());
    this.sockets.get(seat).add(conn);
    this.state.seats[seat].connected = true;
    this.lastActive = Date.now();
    conn.onmessage = text => this.onMessage(conn, seat, text);
    conn.onclose = () => this.onClose(conn, seat);
    this.sendTo(conn, seat);
    this.broadcast();
    this.schedule();
  }

  isControlled(seat) {
    const s = this.state.seats[seat];
    return !s || s.isAI || s.auto || !s.connected;
  }

  onMessage(conn, seat, text) {
    const st = this.state;
    this.lastActive = Date.now();
    let msg; try { msg = JSON.parse(text); } catch { return; }

    if (msg.type === 'chat') {
      const t = String(msg.text || '').slice(0, 40);
      if (t) this.broadcastRaw({ type:'chat', from:st.seats[seat].name, text:t });
      return;
    }
    // ---- 语音（WebRTC mesh，音频 P2P 直连，服务器只转发信令）----
    if (msg.type === 'voice-join') {
      if (!st.seats[seat].voice) {
        st.seats[seat].voice = true;
        this.broadcast();
        this.broadcastRaw({ type:'voice-peer-joined', seat });
      }
      return;
    }
    if (msg.type === 'voice-leave') {
      if (st.seats[seat].voice) {
        st.seats[seat].voice = false;
        this.broadcast();
        this.broadcastRaw({ type:'voice-peer-left', seat });
      }
      return;
    }
    if (msg.type === 'rtc') {
      // 信令点对点转发：只发给目标座位，绝不广播
      const to = msg.to;
      const target = Number.isInteger(to) ? st.seats[to] : null;
      if (!target || to === seat || target.isAI || !target.connected) return;
      const data = msg.data;
      if (!data || !['offer','answer','ice','renego'].includes(data.kind)) return;
      if (JSON.stringify(data).length > 65536) return; // SDP/ICE 正常远小于此，防滥用
      for (const c of this.sockets.get(to) || []) {
        this.sendRaw(c, { type:'rtc', from:seat, data });
      }
      return;
    }
    if (msg.type === 'auto') {
      st.seats[seat].auto = !!msg.value;
      this.broadcast(); this.schedule();
      return;
    }
    if (msg.type === 'start' && seat === st.host && !st.started) {
      // AI 补位
      let ai = 0;
      while (st.seats.length < st.size) {
        st.seats.push({ name:AI_NAMES[ai++ % AI_NAMES.length], token:null, isAI:true, connected:true, auto:true, voice:false });
      }
      st.game = createGame(st.seats.map(s => ({ name:s.name, isAI:s.isAI })));
      st.started = true;
      this.broadcast(); this.schedule();
      return;
    }
    if (msg.type === 'restart' && seat === st.host && st.started && st.game && st.game.phase === 'over') {
      // 座位号会变：先断开旧连接映射（客户端凭 token 重连，token 不变但座位重排后需重新匹配）
      st.seats = st.seats.filter(s => !s.isAI);
      st.started = false; st.game = null;
      for (const s of st.seats) { s.auto = false; s.voice = false; }
      this.rebindSockets();
      this.broadcast();
      return;
    }
    if (msg.type === 'action' && st.started && st.game) {
      const r = applyAction(st.game, seat, msg.action || {});
      if (!r.ok) { this.sendRaw(conn, { type:'error', error:r.error }); return; }
      this.broadcast(); this.schedule();
      return;
    }
  }

  // restart 后座位重排：按 token 把现有连接重新挂到新座位号
  rebindSockets() {
    const old = this.sockets;
    this.sockets = new Map();
    for (const [oldSeat, conns] of old) {
      for (const conn of conns) {
        const seat = this.seatOfToken(conn._token);
        if (seat < 0) { conn.close(1000); continue; }
        if (!this.sockets.has(seat)) this.sockets.set(seat, new Set());
        this.sockets.get(seat).add(conn);
        conn.onmessage = text => this.onMessage(conn, seat, text);
        conn.onclose = () => this.onClose(conn, seat);
      }
    }
  }

  onClose(conn, seat) {
    const set = this.sockets.get(seat);
    if (set) set.delete(conn);
    // 还有其他连接（多标签页）则不算掉线
    if ((!set || !set.size) && this.state.seats[seat]) {
      this.state.seats[seat].connected = false; // 掉线期间 AI 托管，不卡局
      const wasVoice = this.state.seats[seat].voice;
      this.state.seats[seat].voice = false;
      this.broadcast();
      if (wasVoice) this.broadcastRaw({ type:'voice-peer-left', seat });
      this.schedule();
    }
  }

  alarm() {
    this.timer = null;
    const st = this.state;
    if (!st.started || !st.game) return;
    const game = st.game;
    let changed = false;
    if (tick(game)) changed = true;                       // 响应超时自动处理
    else if (pumpStep(game, s => this.isControlled(s))) changed = true; // AI/托管/掉线走一步
    if (changed) this.broadcast();
    this.schedule();
  }

  schedule() {
    const st = this.state;
    if (!st.started || !st.game || st.game.phase === 'over') return;
    let at = null;
    if (st.game.phase === 'select') {
      const sel = st.game.select;
      const aiPending = st.seats.some((p, i) =>
        !sel.picked[i] && sel.options[i] && sel.options[i].length && this.isControlled(i));
      if (aiPending) at = Date.now() + aiDelayMs(); // AI 选将同样按所选速度
      else if (sel.deadline) at = sel.deadline + 50; // 选将超时随机
    } else {
      const actor = currentActor(st.game);
      if (actor == null) return;
      if (this.isControlled(actor) || !st.game.pending && st.game.stage !== 'play') {
        at = Date.now() + aiDelayMs(); // AI 节奏（随播报/展示积压放慢）/ 自动阶段推进
      } else if (st.game.pending && st.game.pending.deadline) {
        at = st.game.pending.deadline + 50; // 真人响应超时
      }
    }
    if (at == null) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.alarm(), Math.max(0, at - Date.now()));
    if (this.timer.unref) this.timer.unref();
  }

  viewPayload(seat) {
    const st = this.state;
    return {
      type:'state', code:st.code, size:st.size, host:st.host, started:st.started, you:seat,
      seats: st.seats.map((s,i)=>({ seat:i, name:s.name, isAI:s.isAI, connected:s.connected, auto:s.auto, voice:!!s.voice })),
      game: st.game ? viewFor(st.game, seat) : null,
    };
  }
  sendRaw(conn, obj) { try { conn.send(JSON.stringify(obj)); } catch {} }
  sendTo(conn, seat) { this.sendRaw(conn, this.viewPayload(seat)); }
  broadcast() {
    for (const [seat, conns] of this.sockets) {
      for (const conn of conns) this.sendTo(conn, seat);
    }
  }
  broadcastRaw(obj) {
    for (const conns of this.sockets.values()) {
      for (const conn of conns) this.sendRaw(conn, obj);
    }
  }
  allSockets() {
    const out = [];
    for (const conns of this.sockets.values()) out.push(...conns);
    return out;
  }
  destroy() {
    if (this.timer) clearTimeout(this.timer);
    for (const conn of this.allSockets()) conn.close(1001);
  }
}

function newToken(){const a=new Uint8Array(16);crypto.getRandomValues(a);return Array.from(a).map(b=>b.toString(16).padStart(2,'0')).join('');}
function safeName(n) {
  const s = String(n || '玩家').trim().slice(0, 10);
  return s || '玩家';
}

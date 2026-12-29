// P2P 传输层 v4：房主浏览器运行权威引擎（js/room.js），朋友经公共 MQTT broker 信令
// 与房主建立 WebRTC DataChannel，对局消息直连传输。
// v4 新增 MQTT 中继兜底：移动网络 NAT 下 DataChannel 建不起来时，加入 7 秒未直连
// 自动切换中继模式，对局消息经 broker topic 转发（分片+确认重发+顺序去重），
// 视图过滤不变；语音仍走 WebRTC，连不上只是没语音，不影响打牌。
// 加速：broker 并行探测、ICE candidate pool 预热、国内 STUN 优先、信令 1.5 秒重发。
// 信令 topic：sgs1/<房间号>/h（客人→房主）、sgs1/<房间号>/g/<cid>（房主→客人）、
//            sgs1/<房间号>/presence（房主在线 retained + 遗嘱，含 broker 声明）
(function (global) {
  'use strict';
  var VERSION = '2026-12-29.4';
  var BROKERS = global.__SG_BROKERS || [
    'wss://broker-cn.emqx.io:8084/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  var ICE = global.__SG_ICE || [
    { urls: 'stun:stun.qq.com:3478' },
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' }
  ];
  var TICK_MS = 1500;           // 信令重发周期
  var JOIN_DEADLINE_MS = 40000; // 首次加入总超时
  var RELAY_AFTER_MS = global.__SG_RELAY_MS || 7000; // 直连未通切中继
  var PRESENCE_WAIT_MS = 2500;  // 并行探测 presence 总等待
  var CHUNK = 4000;             // 中继分片字符数

  function rand(n) {
    var a = new Uint8Array(n); crypto.getRandomValues(a);
    return Array.from(a).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; }
  }
  function persistentCid() {
    var cid = store('sg_cid');
    if (!cid) { cid = 'g' + rand(8); store('sg_cid', cid); }
    return cid;
  }
  function pcConfig() { return { iceServers: ICE, iceCandidatePoolSize: 4 }; }
  function connectBroker(url, opts) {
    var c = new global.SgMqtt();
    return c.connect(url, opts).then(function () { return { mqtt: c, broker: url }; });
  }
  // 并行连所有 broker，第一个成功的为准，其余关掉
  function connectAny(opts) {
    return new Promise(function (resolve, reject) {
      var pending = BROKERS.length, done = false, lastErr = null;
      BROKERS.forEach(function (url) {
        connectBroker(url, opts).then(function (r) {
          if (done) { try { r.mqtt.close(); } catch (e) {} return; }
          done = true; resolve(r);
        }).catch(function (e) {
          lastErr = e;
          if (--pending === 0 && !done) reject(lastErr || new Error('信令服务器连不上'));
        });
      });
    });
  }
  function parsePresence(p) {
    if (p === '1') return { online: true, broker: null };
    if (!p || p === '0') return { online: false, broker: null };
    try { var o = JSON.parse(p); return { online: !!o.online, broker: o.broker || null }; }
    catch (e) { return { online: false, broker: null }; }
  }

  // ---------- 中继通道：分片 + 确认重发 + 顺序去重 ----------
  // publish(obj) 由调用方补 cid 后发到对应 topic
  function makeRelayOut(publish) {
    return {
      seq: 0, pending: {},
      send: function (text, att) {
        var id = ++this.seq, chunks = [];
        for (var i = 0; i < text.length; i += CHUNK) chunks.push(text.slice(i, i + CHUNK));
        if (!chunks.length) chunks = [''];
        this.pending[id] = { att: att, chunks: chunks, at: 0 };
        this._flush(id);
      },
      _flush: function (id) {
        var p = this.pending[id]; if (!p) return;
        p.at = Date.now();
        for (var i = 0; i < p.chunks.length; i++) {
          publish({ t: 'relay', att: p.att, id: id, idx: i, total: p.chunks.length, data: p.chunks[i] });
        }
      },
      ack: function (id) { delete this.pending[id]; },
      tick: function () {
        var now = Date.now();
        for (var id in this.pending) if (now - this.pending[id].at > 1400) this._flush(id);
      },
      reset: function () { this.seq = 0; this.pending = {}; }
    };
  }
  function makeRelayIn(ack, deliver) {
    return {
      next: 1, buf: {}, parts: {},
      receive: function (m) {
        if (!m.id || m.id < this.next) { if (m.id) ack(m.id); return; }
        var part = this.parts[m.id] || (this.parts[m.id] = { total: m.total, got: {} });
        part.got[m.idx] = m.data;
        if (Object.keys(part.got).length >= part.total) {
          var text = '';
          for (var i = 0; i < part.total; i++) text += part.got[i] || '';
          delete this.parts[m.id];
          this.buf[m.id] = text;
          ack(m.id);
        }
        while (this.buf[this.next] !== undefined) {
          var t = this.buf[this.next]; delete this.buf[this.next]; this.next++;
          deliver(t);
        }
      },
      reset: function () { this.next = 1; this.buf = {}; this.parts = {}; }
    };
  }

  var T = {
    VERSION: VERSION,
    role: null, code: null, mqtt: null, broker: null, room: null,
    onMessage: null, onClose: null, onStatus: null, onOpen: null, onToken: null,
    _sendQueue: [], _dc: null, _peers: {}, _cidSeat: {}, _guest: null, _local: null, _hostTimer: null,

    status: function (s) { if (this.onStatus) this.onStatus(s); },
    deliver: function (text) {
      if (this._guest) this._guest.gotMsg = true;
      if (this.onMessage) this.onMessage(text);
    },

    // ---------- 房主 ----------
    hostCreate: function (name, size) {
      var self = this;
      if (self.role === 'host' && self.room) return Promise.resolve({ code: self.code, token: self._local._token });
      return import('./room.js').then(function (mod) {
        self.role = 'host';
        self.code = String(Math.floor(100000 + Math.random() * 900000));
        self._peers = {}; self._cidSeat = {};
        var presence = 'sgs1/' + self.code + '/presence';
        return connectAny({ clientId: 'sgh' + rand(6), willTopic: presence, willPayload: '0' }).then(function (r) {
          var mqtt = r.mqtt;
          return new Promise(function (resolve) {
            var collided = false;
            mqtt.subscribe(presence, function (p) { if (parsePresence(p).online) collided = true; });
            setTimeout(function () { resolve(collided); }, 700);
          }).then(function (collided) {
            if (collided) { mqtt.close(); self.role = null; return self.hostCreate(name, size); }
            self.mqtt = mqtt; self.broker = r.broker;
            mqtt.publish(presence, JSON.stringify({ online: true, broker: r.broker, v: VERSION }), true);
            self.room = new mod.Room(self.code, size, name);
            var local = {
              _token: self.room.state.seats[0].token,
              send: function (text) { self.deliver(text); },
              close: function () {}
            };
            self._local = local;
            self.room.attach(local, 0);
            mqtt.subscribe('sgs1/' + self.code + '/h', function (payload) { self._hostSignal(payload); });
            mqtt.onclose = function () { self._hostReconnect(); };
            if (self._hostTimer) clearInterval(self._hostTimer);
            self._hostTimer = setInterval(function () {
              Object.values(self._peers).forEach(function (p) { p.relayOut.tick(); });
            }, TICK_MS);
            return { code: self.code, token: local._token };
          });
        });
      });
    },
    _hostReconnect: function () {
      var self = this;
      if (self.role !== 'host' || !self.room) return;
      self.status('信令连接断开，正在重连…');
      var presence = 'sgs1/' + self.code + '/presence';
      connectBroker(self.broker, { clientId: 'sgh' + rand(6), willTopic: presence, willPayload: '0' })
        .then(function (r) {
          self.mqtt = r.mqtt;
          r.mqtt.publish(presence, JSON.stringify({ online: true, broker: r.broker, v: VERSION }), true);
          r.mqtt.subscribe('sgs1/' + self.code + '/h', function (payload) { self._hostSignal(payload); });
          r.mqtt.onclose = function () { self._hostReconnect(); };
          self.status('信令已重连');
        })
        .catch(function () { setTimeout(function () { self._hostReconnect(); }, 3000); });
    },
    // 按 cid/token 去重确认座位；无座则新占。返回 {seat,token} 或 {error}
    _ensureSeat: function (m) {
      var self = this;
      var known = self._cidSeat[m.cid];
      var seat = known ? known.seat : (m.token ? self.room.seatOfToken(m.token) : -1);
      var token;
      if (seat < 0) {
        var r = self.room.join(m.name);
        if (r.error) return { error: r.error };
        seat = r.seat; token = r.token;
      } else {
        token = self.room.state.seats[seat].token;
      }
      self._cidSeat[m.cid] = { seat: seat, token: token };
      return { seat: seat, token: token };
    },
    _createPeer: function (m, seat, token, reply) {
      var self = this;
      var existing = self._peers[m.cid];
      if (existing) { try { existing.pc.close(); } catch (e) {} }
      var pc = new RTCPeerConnection(pcConfig());
      var dc = pc.createDataChannel('game');
      var peer = {
        pc: pc, dc: dc, seat: seat, att: m.att, offer: null,
        remoteSet: false, iceQueue: [], attached: false, relayMode: false, conn: null,
        relayOut: null, relayIn: null
      };
      var conn = peer.conn = {
        _token: token,
        send: function (text) {
          if (peer.relayMode) { peer.relayOut.send(text, peer.att); }
          else if (dc.readyState === 'open') { try { dc.send(text); } catch (e) {} }
          else { peer.relayMode = true; peer.relayOut.send(text, peer.att); } // 直连已断自动走中继
        },
        close: function () { try { pc.close(); } catch (e) {} }
      };
      peer.relayOut = makeRelayOut(function (obj) { reply(obj); });
      peer.relayIn = makeRelayIn(
        function (id) { reply({ t: 'relay-ack-msg', att: peer.att, id: id }); },
        function (text) { if (conn.onmessage) conn.onmessage(text); }
      );
      self._peers[m.cid] = peer;
      pc.onicecandidate = function (ev) { if (ev.candidate) reply({ t: 'ice', cand: ev.candidate, att: m.att }); };
      dc.onopen = function () {
        if (self._peers[m.cid] !== peer || peer.attached) return;
        peer.attached = true;
        self.room.attach(conn, seat);
      };
      dc.onmessage = function (ev) { if (conn.onmessage) conn.onmessage(ev.data); };
      dc.onclose = function () {
        if (peer.relayMode) return; // 中继模式下直连关闭不算掉线
        if (peer.attached && conn.onclose) conn.onclose();
      };
      pc.onconnectionstatechange = function () {
        if (peer.relayMode) return;
        if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && peer.attached && conn.onclose) conn.onclose();
      };
      pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); }).then(function () {
        peer.offer = pc.localDescription;
        reply({ t: 'offer', sdp: peer.offer, seat: seat, token: token, att: m.att });
      }).catch(function () {});
      return peer;
    },
    _hostSignal: function (payload) {
      var self = this, m;
      try { m = JSON.parse(payload); } catch (e) { return; }
      if (!m.cid) return;
      var replyTopic = 'sgs1/' + self.code + '/g/' + m.cid;
      function reply(obj) { obj.cid = m.cid; if (self.mqtt) self.mqtt.publish(replyTopic, JSON.stringify(obj)); }

      if (m.t === 'join') {
        var s = self._ensureSeat(m);
        if (s.error) { reply({ t: 'error', error: s.error, att: m.att }); return; }
        var existing = self._peers[m.cid];
        if (existing && existing.att === m.att) {
          if (existing.offer) reply({ t: 'offer', sdp: existing.offer, seat: s.seat, token: s.token, att: m.att });
          if (existing.relayMode) reply({ t: 'relay-ack', seat: s.seat, token: s.token, att: m.att });
          return;
        }
        self._createPeer(m, s.seat, s.token, reply);
      } else if (m.t === 'relay-on') {
        // 客人直连失败切中继：同座 attach，对局消息走 broker 转发
        var s2 = self._ensureSeat(m);
        if (s2.error) { reply({ t: 'error', error: s2.error, att: m.att }); return; }
        var peer = self._peers[m.cid];
        if (!peer || peer.att !== m.att) peer = self._createPeer(m, s2.seat, s2.token, reply);
        if (!peer.relayMode) {
          peer.relayMode = true;
          self.status('有朋友以中继模式加入（直连失败，已自动切换）');
        }
        // 每次 relay-on 都重新 attach 发状态：房主侧直连已开、客人侧没开的不对称情况也要靠中继补发
        peer.attached = true;
        self.room.attach(peer.conn, s2.seat);
        reply({ t: 'relay-ack', seat: s2.seat, token: s2.token, att: m.att });
      } else if (m.t === 'relay') {
        var p3 = self._peers[m.cid];
        if (p3 && m.att === p3.att) p3.relayIn.receive(m);
      } else if (m.t === 'relay-ack-msg') {
        var p4 = self._peers[m.cid];
        if (p4 && m.att === p4.att) p4.relayOut.ack(m.id);
      } else if (m.t === 'answer') {
        var p = self._peers[m.cid];
        if (!p || (m.att !== undefined && p.att !== m.att) || p.remoteSet) return;
        p.pc.setRemoteDescription(m.sdp).then(function () {
          p.remoteSet = true;
          p.iceQueue.forEach(function (c) { p.pc.addIceCandidate(c).catch(function () {}); });
          p.iceQueue = [];
        }).catch(function () {});
      } else if (m.t === 'ice') {
        var p2 = self._peers[m.cid];
        if (!p2 || !m.cand || (m.att !== undefined && p2.att !== m.att)) return;
        if (p2.remoteSet) p2.pc.addIceCandidate(m.cand).catch(function () {});
        else p2.iceQueue.push(m.cand);
      }
    },

    // ---------- 客人 ----------
    guestJoin: function (code, name, token) {
      var self = this;
      if (self._guest && !self._guest.dead && self.code === code && self.role === 'guest') {
        return Promise.resolve({ code: code });
      }
      self.role = 'guest'; self.code = code; self._dc = null;
      var cid = persistentCid();
      var savedToken = token || store('sg_token_' + code) || null;
      var g = self._guest = {
        cid: cid, name: name, token: savedToken, pc: null,
        att: Math.floor(Math.random() * 1e9),
        dead: false, opened: false, reconnecting: false, relayMode: false, relayAck: false,
        offerAt: 0, joinAt: Date.now(), relayAt: 0,
        deadline: Date.now() + JOIN_DEADLINE_MS, iceQueue: [], timer: null, gotMsg: false,
        relayOut: null, relayIn: null
      };
      g.relayOut = makeRelayOut(function (obj) {
        obj.cid = cid;
        if (self.mqtt) self.mqtt.publish('sgs1/' + code + '/h', JSON.stringify(obj));
      });
      g.relayIn = makeRelayIn(
        function (id) {
          if (self.mqtt) self.mqtt.publish('sgs1/' + code + '/h',
            JSON.stringify({ t: 'relay-ack-msg', cid: cid, att: g.att, id: id }));
        },
        function (text) { self.deliver(text); }
      );
      self.status('正在找房间…');
      return self._guestConnectBroker().then(function () {
        self.status('找到房主，直连中…');
        g.joinAt = Date.now();
        g.relayAt = g.joinAt + RELAY_AFTER_MS;
        self._guestAnnounce();
        if (g.timer) clearInterval(g.timer);
        g.timer = setInterval(function () { self._guestTick(); }, TICK_MS);
        return { code: code };
      }).catch(function (e) {
        g.dead = true;
        throw e;
      });
    },

    // 并行探测所有 broker 的 presence：谁先报房主在线就用谁
    _guestConnectBroker: function () {
      var self = this, g = self._guest, code = self.code;
      return new Promise(function (resolve, reject) {
        var settled = false, sawOffline = false, pending = BROKERS.length, conns = [];
        var timer = setTimeout(finish, PRESENCE_WAIT_MS);
        function finish() {
          if (settled) return;
          settled = true;
          conns.forEach(function (r) { try { r.mqtt.close(); } catch (e) {} });
          var err = new Error(sawOffline ? '房主已离线，对局结束' : '找不到这个房间：房主可能不在线，或房间号不对');
          err.roomNotFound = true;
          reject(err);
        }
        BROKERS.forEach(function (url) {
          connectBroker(url, { clientId: 'sg' + g.cid + rand(3) }).then(function (r) {
            if (settled) { try { r.mqtt.close(); } catch (e) {} return; }
            conns.push(r);
            r.mqtt.subscribe('sgs1/' + code + '/presence', function (p) {
              if (settled) return;
              var pres = parsePresence(p);
              if (pres.online) {
                settled = true; clearTimeout(timer);
                conns.forEach(function (o) { if (o !== r) { try { o.mqtt.close(); } catch (e) {} } });
                if (pres.broker && pres.broker !== r.broker) {
                  try { r.mqtt.close(); } catch (e) {}
                  connectBroker(pres.broker, { clientId: 'sg' + g.cid + rand(3) })
                    .then(function (r2) { self._guestUseBroker(r2); resolve(); })
                    .catch(reject);
                } else {
                  self._guestUseBroker(r); resolve();
                }
              } else if (p === '0') {
                sawOffline = true;
              }
            });
          }).catch(function () {
            if (--pending === 0) finish();
          });
        });
      });
    },
    _guestUseBroker: function (r) {
      var self = this, g = self._guest, code = self.code;
      self.mqtt = r.mqtt; self.broker = r.broker;
      r.mqtt.subscribe('sgs1/' + code + '/g/' + g.cid, function (payload) { self._guestSignal(payload); });
      r.mqtt.subscribe('sgs1/' + code + '/presence', function (p) {
        if (p === '0') self._guestHostGone();
      });
      r.mqtt.onclose = function () {
        if (g.dead) return;
        if (!g.relayMode && self._dc && self._dc.readyState === 'open') return; // 直连中信令断不影响对局
        self.status('信令连接断开，正在重连…');
        self._guestConnectBroker().then(function () { self._guestAnnounce(); }).catch(function () {});
      };
    },
    _guestAnnounce: function () {
      var g = this._guest;
      if (!g || g.dead || !this.mqtt) return;
      this.mqtt.publish('sgs1/' + this.code + '/h',
        JSON.stringify({ t: 'join', cid: g.cid, name: g.name, token: g.token, att: g.att }));
      if (g.relayMode) {
        this.mqtt.publish('sgs1/' + this.code + '/h',
          JSON.stringify({ t: 'relay-on', cid: g.cid, name: g.name, token: g.token, att: g.att }));
      }
      if (g.pc && g.pc.localDescription && g.pc.localDescription.type === 'answer' &&
          !(this._dc && this._dc.readyState === 'open')) {
        this.mqtt.publish('sgs1/' + this.code + '/h',
          JSON.stringify({ t: 'answer', cid: g.cid, sdp: g.pc.localDescription, att: g.att }));
      }
    },
    _guestRelayOn: function () {
      var self = this, g = self._guest;
      if (!g || g.dead || g.relayMode) return;
      if (self._dc && self._dc.readyState === 'open') return;
      g.relayMode = true;
      var wasOpened = g.opened;
      g.opened = true; g.reconnecting = false;
      self.status('中继模式：直连失败，已自动切换中继连接（语音可能不可用）');
      self._guestAnnounce();
      var q = self._sendQueue; self._sendQueue = [];
      q.forEach(function (s) { g.relayOut.send(s, g.att); });
      if (!wasOpened && self.onOpen) self.onOpen();
    },
    _guestTick: function () {
      var self = this, g = self._guest;
      if (!g || g.dead) return;
      var now = Date.now();
      if (g.relayMode) {
        g.relayOut.tick();
        if (!g.relayAck) self._guestAnnounce(); // 房主确认前持续宣告
        if (!g.gotMsg && now - g.joinAt > JOIN_DEADLINE_MS) {
          g.dead = true; clearInterval(g.timer);
          if (self.onClose) self.onClose('连接超时：房主没有响应。检查网络后点「加入房间」重试，房主也要保持页面打开');
        }
        return;
      }
      if (self._dc && self._dc.readyState === 'open') return;
      if (g.relayAt && now >= g.relayAt) { self._guestRelayOn(); return; }
      if (!g.opened && now > g.deadline) {
        g.dead = true; clearInterval(g.timer);
        if (self.onClose) self.onClose('连接超时：没能连上房主。检查网络后点「加入房间」重试，房主也要保持页面打开');
        return;
      }
      self._guestAnnounce();
    },
    _guestSignal: function (payload) {
      var self = this, m;
      try { m = JSON.parse(payload); } catch (e) { return; }
      var g = self._guest;
      if (!g || g.dead) return;
      if (m.t === 'error') {
        g.dead = true; clearInterval(g.timer);
        if (self.onClose) self.onClose(m.error);
        return;
      }
      if (m.t === 'relay') {
        if (m.att === g.att) g.relayIn.receive(m);
        return;
      }
      if (m.t === 'relay-ack-msg') {
        if (m.att === g.att) g.relayOut.ack(m.id);
        return;
      }
      if (m.t === 'relay-ack') {
        if (m.att !== g.att) return;
        g.relayAck = true;
        if (m.token) {
          g.token = m.token;
          store('sg_token_' + self.code, m.token);
          if (self.onToken) self.onToken(m.token);
        }
        return;
      }
      if (m.t === 'offer') {
        if (m.att !== undefined && m.att !== g.att) return;
        if (g.pc) return;
        g.offerAt = Date.now();
        g.token = m.token;
        store('sg_token_' + self.code, m.token);
        if (self.onToken) self.onToken(m.token);
        var pc = g.pc = new RTCPeerConnection(pcConfig());
        pc.onicecandidate = function (ev) {
          if (ev.candidate && self.mqtt) self.mqtt.publish('sgs1/' + self.code + '/h',
            JSON.stringify({ t: 'ice', cid: g.cid, cand: ev.candidate, att: g.att }));
        };
        pc.ondatachannel = function (ev) {
          var dc = self._dc = ev.channel;
          dc.onopen = function () {
            if (g.relayMode) return; // 已中继就不切回，避免消息乱序
            g.opened = true; g.reconnecting = false; g.offerAt = 0; g.relayAt = 0;
            self._sendQueue.forEach(function (s) { try { dc.send(s); } catch (e) {} });
            self._sendQueue = [];
            if (self.onOpen) self.onOpen();
          };
          dc.onmessage = function (e2) { if (!g.relayMode) self.deliver(e2.data); };
          dc.onclose = function () { if (self._dc === dc && !g.relayMode) self._guestReconnect(); };
        };
        pc.onconnectionstatechange = function () {
          // 直连失败不换 attempt 干等，中继计时到点自动兜底
          if (pc.connectionState === 'failed' && !g.relayMode) self._guestRelayOn();
        };
        pc.setRemoteDescription(m.sdp).then(function () {
          g.iceQueue.forEach(function (c) { pc.addIceCandidate(c).catch(function () {}); });
          g.iceQueue = [];
          return pc.createAnswer();
        }).then(function (ans) { return pc.setLocalDescription(ans); })
          .then(function () {
            if (self.mqtt) self.mqtt.publish('sgs1/' + self.code + '/h',
              JSON.stringify({ t: 'answer', cid: g.cid, sdp: pc.localDescription, att: g.att }));
          }).catch(function () { self._guestRelayOn(); });
      } else if (m.t === 'ice') {
        if (!m.cand || (m.att !== undefined && m.att !== g.att)) return;
        if (g.pc && g.pc.remoteDescription) g.pc.addIceCandidate(m.cand).catch(function () {});
        else g.iceQueue.push(m.cand);
      }
    },
    _guestReconnect: function () {
      var self = this, g = self._guest;
      if (!g || g.dead || g.reconnecting) return;
      g.reconnecting = true;
      self.status('连接断开，正在重连…（掉线期间 AI 托管）');
      self._dc = null;
      g.att++; g.offerAt = 0; g.iceQueue = [];
      g.relayOut.reset(); g.relayIn.reset(); g.relayAck = false;
      if (g.pc) { try { g.pc.close(); } catch (e) {} g.pc = null; }
      g.joinAt = Date.now();
      g.relayAt = g.joinAt + 3000; // 重连更快切中继
      if (!g.timer) g.timer = setInterval(function () { self._guestTick(); }, TICK_MS);
      self._guestAnnounce();
    },
    _guestHostGone: function () {
      var g = this._guest;
      if (!g || g.dead) return;
      g.dead = true; clearInterval(g.timer);
      if (this.onClose) this.onClose('房主已离线，对局结束');
    },

    // ---------- 通用 ----------
    send: function (obj) {
      var text = JSON.stringify(obj);
      if (this.role === 'host') {
        if (this.room && this._local && this._local.onmessage) this._local.onmessage(text);
      } else if (this._guest && this._guest.relayMode) {
        this._guest.relayOut.send(text, this._guest.att);
      } else if (this._dc && this._dc.readyState === 'open') {
        try { this._dc.send(text); } catch (e) {}
      } else {
        this._sendQueue.push(text);
      }
    },
    leave: function () {
      try {
        if (this.role === 'host' && this.mqtt) this.mqtt.publish('sgs1/' + this.code + '/presence', '0', true);
      } catch (e) {}
      try { if (this.mqtt) this.mqtt.close(); } catch (e) {}
      try { if (this._guest && this._guest.pc) this._guest.pc.close(); } catch (e) {}
      if (this._guest) { this._guest.dead = true; clearInterval(this._guest.timer); }
      if (this._hostTimer) clearInterval(this._hostTimer);
      Object.values(this._peers).forEach(function (p) { try { p.pc.close(); } catch (e) {} });
    }
  };
  global.SgTransport = T;
})(window);

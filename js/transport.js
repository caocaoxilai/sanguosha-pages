// P2P 传输层 v2：房主浏览器运行权威引擎（js/room.js），朋友经公共 MQTT broker 信令
// 与房主建立 WebRTC DataChannel，对局消息直连传输，不经任何服务器。
// 信令 topic：sgs1/<房间号>/h（客人→房主）、sgs1/<房间号>/g/<cid>（房主→客人）、
//            sgs1/<房间号>/presence（房主在线 retained + 遗嘱，含 broker 声明）
// v2 修复：持久 cid+按房间 token 防连点占多座；房主按 cid 去重（占座前检查）；
// 客人先探 presence 对齐房主所在 broker；join/offer/answer 周期重发确认；
// ICE 候选队列缓存；DataChannel 超时自动换 attempt 重连（同 cid 同座）。
(function (global) {
  'use strict';
  var VERSION = '2026-12-29.2';
  var BROKERS = global.__SG_BROKERS || [
    'wss://broker-cn.emqx.io:8084/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  var ICE = global.__SG_ICE || [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' },
             { urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.qq.com:3478' }];
  var TICK_MS = 2500;          // 信令重发周期
  var JOIN_DEADLINE_MS = 40000; // 首次加入总超时
  var DC_TIMEOUT_MS = 9000;     // 收到 offer 后 DataChannel 未开则换 attempt
  var PRESENCE_WAIT_MS = 1800;  // 每个 broker 等 presence 的时间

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
  // 连指定 broker；失败抛错。返回 {mqtt, broker}
  function connectBroker(url, opts) {
    var c = new global.SgMqtt();
    return c.connect(url, opts).then(function () { return { mqtt: c, broker: url }; });
  }
  // 依次试 broker 列表，第一个连上的为准
  function connectAny(opts, list) {
    var urls = (list && list.length ? list : BROKERS).slice();
    function attempt() {
      var url = urls.shift();
      return connectBroker(url, opts).catch(function (e) {
        if (!urls.length) throw e;
        return attempt();
      });
    }
    return attempt();
  }
  function parsePresence(p) {
    if (p === '1') return { online: true, broker: null };
    if (!p || p === '0') return { online: false, broker: null };
    try { var o = JSON.parse(p); return { online: !!o.online, broker: o.broker || null }; }
    catch (e) { return { online: false, broker: null }; }
  }

  var T = {
    VERSION: VERSION,
    role: null, code: null, mqtt: null, broker: null, room: null,
    onMessage: null, onClose: null, onStatus: null, onOpen: null, onToken: null,
    _sendQueue: [], _dc: null, _peers: {}, _cidSeat: {}, _guest: null, _local: null,

    status: function (s) { if (this.onStatus) this.onStatus(s); },
    deliver: function (text) { if (this.onMessage) this.onMessage(text); },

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
          // 房间号撞号检测：presence 已有在线房主则换号重试
          return new Promise(function (resolve) {
            var collided = false;
            mqtt.subscribe(presence, function (p) { if (parsePresence(p).online) collided = true; });
            setTimeout(function () { resolve(collided); }, 1200);
          }).then(function (collided) {
            if (collided) { mqtt.close(); self.role = null; return self.hostCreate(name, size); }
            self.mqtt = mqtt; self.broker = r.broker;
            // presence 声明 broker，客人据此对齐到同一个信令服务器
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
            mqtt.onclose = function () { self.status('信令连接断开，朋友可能无法加入（已进房的不受影响）'); };
            return { code: self.code, token: local._token };
          });
        });
      });
    },

    _hostSignal: function (payload) {
      var self = this, m;
      try { m = JSON.parse(payload); } catch (e) { return; }
      if (!m.cid) return;
      var replyTopic = 'sgs1/' + self.code + '/g/' + m.cid;
      function reply(obj) { obj.cid = m.cid; if (self.mqtt) self.mqtt.publish(replyTopic, JSON.stringify(obj)); }

      if (m.t === 'join') {
        // 先按 cid / token 去重，确认座位后再考虑占新座（连点/重发不占多座）
        var known = self._cidSeat[m.cid];
        var seat = known ? known.seat : (m.token ? self.room.seatOfToken(m.token) : -1);
        var token = known ? known.token : m.token;
        if (seat < 0) {
          var r = self.room.join(m.name);
          if (r.error) { reply({ t: 'error', error: r.error, att: m.att }); return; }
          seat = r.seat; token = r.token;
        } else {
          token = self.room.state.seats[seat].token;
        }
        self._cidSeat[m.cid] = { seat: seat, token: token };

        var existing = self._peers[m.cid];
        if (existing && existing.att === m.att) {
          // 同 attempt 重复 join：重发已有 offer（信令丢失兜底），不重置建连
          if (existing.offer) reply({ t: 'offer', sdp: existing.offer, seat: seat, token: token, att: m.att });
          return;
        }
        if (existing) { try { existing.pc.close(); } catch (e) {} } // 新 attempt：关旧连接，同座重连

        var pc = new RTCPeerConnection({ iceServers: ICE });
        var dc = pc.createDataChannel('game');
        var conn = {
          _token: token,
          send: function (text) { if (dc.readyState === 'open') { try { dc.send(text); } catch (e) {} } },
          close: function () { try { pc.close(); } catch (e) {} }
        };
        var peer = self._peers[m.cid] = {
          pc: pc, dc: dc, conn: conn, seat: seat, att: m.att,
          offer: null, remoteSet: false, iceQueue: [], attached: false
        };
        pc.onicecandidate = function (ev) { if (ev.candidate) reply({ t: 'ice', cand: ev.candidate, att: m.att }); };
        dc.onopen = function () {
          if (self._peers[m.cid] !== peer || peer.attached) return;
          peer.attached = true;
          self.room.attach(conn, seat);
        };
        dc.onmessage = function (ev) { if (conn.onmessage) conn.onmessage(ev.data); };
        dc.onclose = function () { if (peer.attached && conn.onclose) conn.onclose(); };
        pc.onconnectionstatechange = function () {
          if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && peer.attached && conn.onclose) conn.onclose();
        };
        pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); }).then(function () {
          peer.offer = pc.localDescription;
          reply({ t: 'offer', sdp: peer.offer, seat: seat, token: token, att: m.att });
        }).catch(function () {});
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
        else p2.iceQueue.push(m.cand); // remoteDescription 就绪前先缓存，不丢候选
      }
    },

    // ---------- 客人 ----------
    guestJoin: function (code, name, token) {
      var self = this;
      // 同房间重复调用（连点）直接复用进行中的加入，不新建身份/连接
      if (self._guest && !self._guest.dead && self.code === code && self.role === 'guest') {
        return Promise.resolve({ code: code });
      }
      self.role = 'guest'; self.code = code; self._dc = null;
      var cid = persistentCid();
      var savedToken = token || store('sg_token_' + code) || null;
      var g = self._guest = {
        cid: cid, name: name, token: savedToken, pc: null,
        att: Math.floor(Math.random() * 1e9), // 随机 attempt，刷新后不撞房主旧连接
        dead: false, opened: false, reconnecting: false,
        offerAt: 0, deadline: Date.now() + JOIN_DEADLINE_MS, iceQueue: [], timer: null
      };
      self.status('正在连接信令服务器…');
      return self._guestConnectBroker().then(function () {
        self._guestAnnounce();
        g.timer = setInterval(function () { self._guestTick(); }, TICK_MS);
        return { code: code };
      }).catch(function (e) {
        g.dead = true;
        throw e;
      });
    },

    // 逐个 broker 探 presence：找到房主就对齐到房主所在 broker；都找不到则报错
    _guestConnectBroker: function () {
      var self = this, g = self._guest, code = self.code;
      var urls = BROKERS.slice();
      function probe(url) {
        return connectBroker(url, { clientId: 'sg' + g.cid + rand(3) }).then(function (r) {
          return new Promise(function (resolve) {
            var settled = false;
            r.mqtt.subscribe('sgs1/' + code + '/presence', function (p) {
              if (settled) return;
              var pres = parsePresence(p);
              if (pres.online) { settled = true; resolve({ r: r, pres: pres }); }
              else if (p === '0') { settled = true; resolve({ r: r, pres: pres }); }
            });
            setTimeout(function () { if (!settled) { settled = true; resolve({ r: r, pres: null }); } }, PRESENCE_WAIT_MS);
          });
        });
      }
      function attempt() {
        if (!urls.length) {
          var err = new Error('找不到这个房间：房主可能不在线，或房间号不对');
          err.roomNotFound = true;
          throw err;
        }
        var url = urls.shift();
        return probe(url).then(function (res) {
          if (!res.pres) { try { res.r.mqtt.close(); } catch (e) {} return attempt(); }
          if (!res.pres.online) {
            try { res.r.mqtt.close(); } catch (e) {}
            var err = new Error('房主已离线，对局结束'); err.roomNotFound = true; throw err;
          }
          if (res.pres.broker && res.pres.broker !== res.r.broker) {
            // 房主在另一个 broker：切过去（统一信令通道）
            try { res.r.mqtt.close(); } catch (e) {}
            return connectBroker(res.pres.broker, { clientId: 'sg' + g.cid + rand(3) })
              .then(function (r2) { self._guestUseBroker(r2); });
          }
          self._guestUseBroker(res.r);
        }, function () { return attempt(); });
      }
      return attempt();
    },
    _guestUseBroker: function (r) {
      var self = this, g = self._guest, code = self.code;
      self.mqtt = r.mqtt; self.broker = r.broker;
      r.mqtt.subscribe('sgs1/' + code + '/g/' + g.cid, function (payload) { self._guestSignal(payload); });
      r.mqtt.subscribe('sgs1/' + code + '/presence', function (p) {
        if (p === '0') self._guestHostGone();
      });
      r.mqtt.onclose = function () {
        if (g.dead || (self._dc && self._dc.readyState === 'open')) return;
        self.status('信令连接断开，正在重连…');
        self._guestConnectBroker().then(function () { self._guestAnnounce(); }).catch(function () {});
      };
    },
    _guestAnnounce: function () {
      var g = this._guest;
      if (!g || g.dead || !this.mqtt) return;
      this.mqtt.publish('sgs1/' + this.code + '/h',
        JSON.stringify({ t: 'join', cid: g.cid, name: g.name, token: g.token, att: g.att }));
      // 已有 answer 时一并重发，防 answer 丢包卡死
      if (g.pc && g.pc.localDescription && g.pc.localDescription.type === 'answer' &&
          !(this._dc && this._dc.readyState === 'open')) {
        this.mqtt.publish('sgs1/' + this.code + '/h',
          JSON.stringify({ t: 'answer', cid: g.cid, sdp: g.pc.localDescription, att: g.att }));
      }
    },
    _guestTick: function () {
      var self = this, g = self._guest;
      if (!g || g.dead) return;
      if (self._dc && self._dc.readyState === 'open') return;
      var now = Date.now();
      if (!g.opened && now > g.deadline) {
        g.dead = true; clearInterval(g.timer);
        if (self.onClose) self.onClose('连接超时：没能连上房主。检查网络后点「加入房间」重试，房主也要保持页面打开');
        return;
      }
      if (g.offerAt && now - g.offerAt > DC_TIMEOUT_MS) {
        // offer 收到但通道没开：换 attempt 重连（同 cid，房主返回原座位）
        g.att++; g.offerAt = 0; g.iceQueue = [];
        if (g.pc) { try { g.pc.close(); } catch (e) {} g.pc = null; }
        self.status(g.opened ? '重连中…' : '连接较慢，正在重试…');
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
      if (m.t === 'offer') {
        if (m.att !== undefined && m.att !== g.att) return; // 过期 attempt 的 offer
        if (g.pc) return; // 同 attempt 重复 offer（重发确认），已在建连中
        g.offerAt = Date.now();
        g.token = m.token;
        store('sg_token_' + self.code, m.token);
        if (self.onToken) self.onToken(m.token);
        var pc = g.pc = new RTCPeerConnection({ iceServers: ICE });
        pc.onicecandidate = function (ev) {
          if (ev.candidate && self.mqtt) self.mqtt.publish('sgs1/' + self.code + '/h',
            JSON.stringify({ t: 'ice', cid: g.cid, cand: ev.candidate, att: g.att }));
        };
        pc.ondatachannel = function (ev) {
          var dc = self._dc = ev.channel;
          dc.onopen = function () {
            g.opened = true; g.reconnecting = false; g.offerAt = 0;
            self._sendQueue.forEach(function (s) { try { dc.send(s); } catch (e) {} });
            self._sendQueue = [];
            if (self.onOpen) self.onOpen();
          };
          dc.onmessage = function (e2) { self.deliver(e2.data); };
          dc.onclose = function () { if (self._dc === dc) self._guestReconnect(); };
        };
        pc.onconnectionstatechange = function () {
          if (pc.connectionState === 'failed' && g.pc === pc) {
            g.att++; g.offerAt = 0; g.iceQueue = [];
            try { pc.close(); } catch (e) {}
            g.pc = null;
            self._guestAnnounce();
          }
        };
        pc.setRemoteDescription(m.sdp).then(function () {
          g.iceQueue.forEach(function (c) { pc.addIceCandidate(c).catch(function () {}); });
          g.iceQueue = [];
          return pc.createAnswer();
        }).then(function (ans) { return pc.setLocalDescription(ans); })
          .then(function () {
            if (self.mqtt) self.mqtt.publish('sgs1/' + self.code + '/h',
              JSON.stringify({ t: 'answer', cid: g.cid, sdp: pc.localDescription, att: g.att }));
          }).catch(function () {
            g.att++; g.offerAt = 0; g.pc = null; self._guestAnnounce();
          });
      } else if (m.t === 'ice') {
        if (!m.cand || (m.att !== undefined && m.att !== g.att)) return;
        if (g.pc && g.pc.remoteDescription) g.pc.addIceCandidate(m.cand).catch(function () {});
        else g.iceQueue.push(m.cand); // offer 还没处理完先缓存
      }
    },
    _guestReconnect: function () {
      var self = this, g = self._guest;
      if (!g || g.dead || g.reconnecting) return;
      g.reconnecting = true;
      self.status('连接断开，正在重连…（掉线期间 AI 托管）');
      self._dc = null;
      g.att++; g.offerAt = 0; g.iceQueue = [];
      if (g.pc) { try { g.pc.close(); } catch (e) {} g.pc = null; }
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
      Object.values(this._peers).forEach(function (p) { try { p.pc.close(); } catch (e) {} });
    }
  };
  global.SgTransport = T;
})(window);

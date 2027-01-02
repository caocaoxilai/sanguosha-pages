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
  var VERSION = '2027-01-02.27';
  var BROKERS = global.__SG_BROKERS || [
    'wss://broker-cn.emqx.io:8084/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  // TURN：openrelay 静态凭据 openrelayproject 已失效（官方现要求注册 API key），
  // 改用官方仍公开的 staticauth 共享密钥时限凭据：username=过期时间戳:标签，
  // credential=base64(HMAC-SHA1(secret, username))，浏览器端现算（同步 SHA1 实现）。
  function sha1Bytes(msg) {
    var ml = msg.length, words = [];
    for (var i = 0; i < ml; i++) words[i >> 2] |= msg[i] << (24 - (i % 4) * 8);
    words[ml >> 2] |= 0x80 << (24 - (ml % 4) * 8);
    words[((ml + 8 >> 6) + 1) * 16 - 1] = ml * 8;
    var h = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0], w = new Array(80);
    function rol(x, n) { return (x << n) | (x >>> (32 - n)); }
    for (var b = 0; b < words.length; b += 16) {
      for (var j = 0; j < 16; j++) w[j] = words[b + j] | 0;
      for (j = 16; j < 80; j++) w[j] = rol(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);
      var a = h[0], c = h[1], d = h[2], e = h[3], f = h[4];
      for (j = 0; j < 80; j++) {
        var k = j < 20 ? 0x5A827999 : j < 40 ? 0x6ED9EBA1 : j < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
        var fn = j < 20 ? (c & d) | (~c & e) : j < 40 ? c ^ d ^ e : j < 60 ? (c & d) | (c & e) | (d & e) : c ^ d ^ e;
        var tmp = (rol(a, 5) + fn + f + k + w[j]) | 0;
        f = e; e = d; d = rol(c, 30); c = a; a = tmp;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + c) | 0; h[2] = (h[2] + d) | 0; h[3] = (h[3] + e) | 0; h[4] = (h[4] + f) | 0;
    }
    var out = [];
    h.forEach(function (x) { out.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255); });
    return out;
  }
  function hmacSha1B64(keyStr, msgStr) {
    var enc = function (s) { return Array.from(new TextEncoder().encode(s)); };
    var key = enc(keyStr);
    if (key.length > 64) key = sha1Bytes(key);
    while (key.length < 64) key.push(0);
    var ipad = key.map(function (x) { return x ^ 0x36; });
    var opad = key.map(function (x) { return x ^ 0x5c; });
    var digest = sha1Bytes(opad.concat(sha1Bytes(ipad.concat(enc(msgStr)))));
    return btoa(String.fromCharCode.apply(null, digest));
  }
  function turnCred() {
    var user = (Math.floor(Date.now() / 1000) + 86400) + ':sanguosha';
    return { username: user, credential: hmacSha1B64('openrelayprojectsecret', user) };
  }
  function iceServers() {
    if (global.__SG_ICE) return global.__SG_ICE;
    var tc = turnCred();
    return [
      { urls: 'stun:stun.qq.com:3478' },
      { urls: 'stun:stun.miwifi.com:3478' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turn:staticauth.openrelay.metered.ca:80', username: tc.username, credential: tc.credential },
      { urls: 'turn:staticauth.openrelay.metered.ca:443', username: tc.username, credential: tc.credential },
      { urls: 'turn:staticauth.openrelay.metered.ca:443?transport=tcp', username: tc.username, credential: tc.credential },
      { urls: 'turns:staticauth.openrelay.metered.ca:443?transport=tcp', username: tc.username, credential: tc.credential },
      { urls: 'turn:staticauth.openrelay.metered.ca:3478', username: tc.username, credential: tc.credential },
      { urls: 'turn:openrelay.metered.ca:80', username: tc.username, credential: tc.credential },
      { urls: 'turn:openrelay.metered.ca:443', username: tc.username, credential: tc.credential },
      { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: tc.username, credential: tc.credential }
    ];
  }
  global.__SG_ICE_SERVERS = iceServers;
  var TICK_MS = 1500;           // 信令重发周期
  var JOIN_DEADLINE_MS = 40000; // 首次加入总超时
  var RELAY_AFTER_MS = global.__SG_RELAY_MS || 7000; // 直连未通切中继
  var PRESENCE_WAIT_MS = global.__SG_PRESENCE_MS || 15000; // 找房等待：移动网络 broker 连接慢，不能短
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
  function pcConfig() { return { iceServers: iceServers(), iceCandidatePoolSize: 4 }; }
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
    try { var o = JSON.parse(p); return { online: !!o.online, broker: o.broker || null, v: o.v || null }; }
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
    spectator: false, seat: null, // 客人加入结果：spectator=true 时 seat=-1（观战）
    onMessage: null, onClose: null, onStatus: null, onOpen: null, onToken: null, onVoiceRelay: null,
    _sendQueue: [], _mqtts: [], _dc: null, _peers: {}, _cidSeat: {}, _guest: null, _local: null, _hostTimer: null,

    status: function (s) { if (this.onStatus) this.onStatus(s); },
    publishAll: function (topic, payload, retain) {
      var list = this._mqtts.length ? this._mqtts : (this.mqtt ? [{ mqtt: this.mqtt }] : []);
      list.forEach(function (r) { try { r.mqtt.publish(topic, payload, retain); } catch (e) {} });
    },
    deliver: function (text) {
      if (this._guest) this._guest.gotMsg = true;
      // state 视图是身份权威来源（观战晋升入座后 spectator/seat 随之更新）
      try {
        var o = JSON.parse(text);
        if (o && o.type === 'state') { this.spectator = !!o.spectator; this.seat = o.you; }
      } catch (e) {}
      if (this.onMessage) this.onMessage(text);
    },

    // ---------- 房主 ----------
    hostCreate: function (name, size) {
      var self = this;
      if (self.role === 'host' && self.room) return Promise.resolve({ code: self.code, token: self._local._token, seat: 0, spectator: false });
      return import('./room.js?v=' + VERSION).then(function (mod) {
        self.role = 'host';
        self.code = String(Math.floor(100000 + Math.random() * 900000));
        self._peers = {}; self._cidSeat = {}; self._mqtts = [];
        var presence = 'sgs1/' + self.code + '/presence';
        // 房主挂上所有 broker：客人连上任意一个都能找到房
        var attempts = BROKERS.map(function (url) {
          return connectBroker(url, { clientId: 'sgh' + rand(6), willTopic: presence, willPayload: '0' })
            .then(function (r) { return r; }).catch(function () { return null; });
        });
        return Promise.all(attempts).then(function (rs) {
          var conns = rs.filter(Boolean);
          if (!conns.length) { self.role = null; throw new Error('信令服务器连不上，检查网络后重试'); }
          return new Promise(function (resolve) {
            var collided = false;
            conns.forEach(function (r) {
              r.mqtt.subscribe(presence, function (pl) { if (parsePresence(pl).online) collided = true; });
            });
            setTimeout(function () { resolve(collided); }, 700);
          }).then(function (collided) {
            if (collided) {
              conns.forEach(function (r) { try { r.mqtt.close(); } catch (e) {} });
              self.role = null; return self.hostCreate(name, size);
            }
            self._mqtts = conns; self.mqtt = conns[0].mqtt; self.broker = conns[0].broker;
            self.room = new mod.Room(self.code, size, name);
            var local = {
              _token: self.room.state.seats[0].token,
              send: function (text) { self.deliver(text); },
              close: function () {}
            };
            self._local = local;
            self.room.attach(local, 0);
            conns.forEach(function (r) { self._hostWire(r); });
            self._hostPresence();
            if (self._hostTimer) clearInterval(self._hostTimer);
            var beat = 0;
            self._hostTimer = setInterval(function () {
              Object.values(self._peers).forEach(function (pp) { pp.relayOut.tick(); });
              if (++beat % 6 === 0) self._hostPresence(); // presence 心跳续期
            }, TICK_MS);
            self.seat = 0; self.spectator = false;
            return { code: self.code, token: local._token, seat: 0, spectator: false };
          });
        });
      });
    },
    _hostPresence: function () {
      this.publishAll('sgs1/' + this.code + '/presence',
        JSON.stringify({ online: true, broker: this.broker, v: VERSION }), true);
    },
    _hostWire: function (r) {
      var self = this;
      r.mqtt.subscribe('sgs1/' + self.code + '/h', function (payload) { self._hostSignal(payload); });
      r.mqtt.subscribe('sgs1/' + self.code + '/vr', function (payload) { if (self.onVoiceRelay) self.onVoiceRelay(payload); });
      r.mqtt.onclose = function () { self._hostReconnect(r.broker); };
    },
    _hostReconnect: function (url) {
      var self = this;
      if (self.role !== 'host' || !self.room) return;
      self._mqtts = self._mqtts.filter(function (r) { return r.broker !== url; });
      var presence = 'sgs1/' + self.code + '/presence';
      connectBroker(url, { clientId: 'sgh' + rand(6), willTopic: presence, willPayload: '0' })
        .then(function (r) {
          if (self.role !== 'host') { try { r.mqtt.close(); } catch (e) {} return; }
          self._mqtts.push(r);
          if (!self.mqtt) self.mqtt = r.mqtt;
          self._hostWire(r);
          self._hostPresence();
        })
        .catch(function () { setTimeout(function () { self._hostReconnect(url); }, 5000); });
    },
    // 按 cid/token 去重确认身份；无则新加入（等待未满员入座，满员/已开局观战）。
    // 返回 {seat,token,spectator,spectatorCount} 或 {error}。观战 seat=-1。
    // token 优先于 cid 缓存的座位号：restart 重排/观战晋升后座位会变，凭 token 现查。
    _ensureSeat: function (m) {
      var self = this;
      var known = self._cidSeat[m.cid];
      var token = (known && known.token) || m.token || null;
      var seat = token ? self.room.seatOfToken(token) : -1;
      var spectator = false;
      if (seat >= 0) {
        // 已是玩家（含观战晋升入座）
      } else if (token && self.room.spectatorOfToken(token)) {
        spectator = true;
      } else {
        var r = self.room.join(m.name);
        if (r.error) return { error: r.error };
        seat = r.seat; token = r.token; spectator = !!r.spectator;
      }
      self._cidSeat[m.cid] = { seat: seat, token: token, spectator: spectator };
      return { seat: seat, token: token, spectator: spectator, spectatorCount: self.room.spectatorCount };
    },
    // 按 token 现查身份再 attach：restart 重排/观战晋升后座位会变，不能用建连时的旧 seat
    _attachByToken: function (conn, token) {
      var seat = this.room.seatOfToken(token);
      return this.room.attach(conn, seat >= 0 ? seat : -1);
    },
    _createPeer: function (m, seat, token, reply, spectator) {
      var self = this;
      var existing = self._peers[m.cid];
      if (existing) { try { existing.pc.close(); } catch (e) {} }
      var pc = new RTCPeerConnection(pcConfig());
      var dc = pc.createDataChannel('game');
      var peer = {
        pc: pc, dc: dc, seat: seat, token: token, spectator: !!spectator, att: m.att, offer: null,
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
        self._attachByToken(conn, token);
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
        reply({ t: 'offer', sdp: peer.offer, seat: seat, token: token, spectator: !!spectator,
          spectatorCount: self.room.spectatorCount, att: m.att });
      }).catch(function () {});
      return peer;
    },
    _hostSignal: function (payload) {
      var self = this, m;
      try { m = JSON.parse(payload); } catch (e) { return; }
      if (!m.cid) return;
      var replyTopic = 'sgs1/' + self.code + '/g/' + m.cid;
      function reply(obj) { obj.cid = m.cid; obj.v = VERSION; self.publishAll(replyTopic, JSON.stringify(obj)); }

      if ((m.t === 'join' || m.t === 'relay-on') && m.v !== VERSION) {
        reply({ t: 'error', error: '版本不一致：请房主和朋友都刷新页面到最新版再加入', att: m.att }); return;
      }
      if (m.t === 'join') {
        var s = self._ensureSeat(m);
        if (s.error) { reply({ t: 'error', error: s.error, att: m.att }); return; }
        var existing = self._peers[m.cid];
        if (existing && existing.att === m.att) {
          if (existing.offer) reply({ t: 'offer', sdp: existing.offer, seat: s.seat, token: s.token,
            spectator: s.spectator, spectatorCount: s.spectatorCount, att: m.att });
          if (existing.relayMode) reply({ t: 'relay-ack', seat: s.seat, token: s.token,
            spectator: s.spectator, spectatorCount: s.spectatorCount, att: m.att });
          return;
        }
        self._createPeer(m, s.seat, s.token, reply, s.spectator);
      } else if (m.t === 'relay-on') {
        // 客人直连失败切中继：同座 attach，对局消息走 broker 转发
        var s2 = self._ensureSeat(m);
        if (s2.error) { reply({ t: 'error', error: s2.error, att: m.att }); return; }
        var peer = self._peers[m.cid];
        if (!peer || peer.att !== m.att) peer = self._createPeer(m, s2.seat, s2.token, reply, s2.spectator);
        if (!peer.relayMode) {
          peer.relayMode = true;
          self.status('有朋友以中继模式加入（直连失败，已自动切换）');
        }
        // 每次 relay-on 都重新 attach 发状态：房主侧直连已开、客人侧没开的不对称情况也要靠中继补发
        peer.attached = true; peer.seat = s2.seat; peer.spectator = s2.spectator;
        self._attachByToken(peer.conn, s2.token);
        reply({ t: 'relay-ack', seat: s2.seat, token: s2.token, spectator: s2.spectator,
          spectatorCount: s2.spectatorCount, att: m.att });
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
      self.role = 'guest'; self.code = code; self._dc = null; self.mqtt = null; self._mqtts = [];
      self.spectator = false; self.seat = null;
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
        self.publishAll('sgs1/' + code + '/h', JSON.stringify(obj));
      });
      g.relayIn = makeRelayIn(
        function (id) {
          self.publishAll('sgs1/' + code + '/h',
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

    // 客人同时挂所有 broker 找房：任一 presence 在线或房主回应即锁定
    _guestConnectBroker: function () {
      var self = this, g = self._guest, code = self.code;
      self._mqtts = [];
      return new Promise(function (resolve, reject) {
        var settled = false, sawOffline = false, connected = 0, failed = 0;
        g._found = function () {
          if (settled) return; settled = true; clearTimeout(timer); resolve();
        };
        var timer = setTimeout(finish, PRESENCE_WAIT_MS);
        function finish() {
          if (settled) return;
          settled = true;
          var msg = !connected ? '连不上信令服务器：检查网络后重试'
            : sawOffline ? '房主已离线，对局结束'
            : '没有这个房间：确认房间号没输错、房主页面开着，再重试';
          var err = new Error(msg); err.roomNotFound = !!connected && !sawOffline;
          reject(err);
        }
        BROKERS.forEach(function (url) {
          connectBroker(url, { clientId: 'sg' + g.cid + rand(3) }).then(function (r) {
            if (g.dead) { try { r.mqtt.close(); } catch (e) {} return; }
            connected++;
            self._mqtts.push(r);
            if (!self.mqtt) { self.mqtt = r.mqtt; self.broker = r.broker; }
            self._guestWire(r);
            self._guestAnnounce(); // 连上一个就先发 join，不等其他 broker
          }).catch(function () {
            if (++failed === BROKERS.length) finish();
          });
        });
      });
    },
    _guestWire: function (r) {
      var self = this, g = self._guest, code = self.code;
      r.mqtt.subscribe('sgs1/' + code + '/g/' + g.cid, function (payload) { self._guestSignal(payload); });
      r.mqtt.subscribe('sgs1/' + code + '/vr', function (payload) { if (self.onVoiceRelay) self.onVoiceRelay(payload); });
      r.mqtt.subscribe('sgs1/' + code + '/presence', function (pl) {
        var pres = parsePresence(pl);
        if (pres.online) {
          if (pres.v && pres.v !== VERSION) {
            if (!g.dead) { g.dead = true; clearInterval(g.timer);
              if (self.onClose) self.onClose('版本不一致：请房主和朋友都刷新页面到最新版再加入'); }
            return;
          }
          self.broker = r.broker;
          if (g._found) g._found();
        }
      });
      r.mqtt.onclose = function () {
        self._mqtts = self._mqtts.filter(function (o) { return o !== r; });
        if (g.dead || self.role !== 'guest') return;
        setTimeout(function () {
          if (g.dead || self.role !== 'guest') return;
          connectBroker(r.broker, { clientId: 'sg' + g.cid + rand(3) }).then(function (r2) {
            self._mqtts.push(r2);
            if (!self.mqtt) self.mqtt = r2.mqtt;
            self._guestWire(r2);
            self._guestAnnounce();
          }).catch(function () {});
        }, 3000);
      };
    },
    // 房主回的 offer/relay-ack 带加入结果：spectator=true、seat=-1 即观战
    _noteJoinResult: function (m) {
      var g = this._guest;
      if (m.seat !== undefined) this.seat = m.seat;
      var was = this.spectator;
      this.spectator = !!m.spectator;
      if (g) { g.seat = this.seat; g.spectator = this.spectator; }
      if (this.spectator && !was) this.status('房间已满或对局已开始，你正在观战（可聊天，不能出牌）');
    },
    _guestAnnounce: function () {
      var g = this._guest;
      if (!g || g.dead) return;
      this.publishAll('sgs1/' + this.code + '/h',
        JSON.stringify({ t: 'join', cid: g.cid, name: g.name, token: g.token, att: g.att, v: VERSION }));
      if (g.relayMode) {
        this.publishAll('sgs1/' + this.code + '/h',
          JSON.stringify({ t: 'relay-on', cid: g.cid, name: g.name, token: g.token, att: g.att, v: VERSION }));
      }
      if (g.pc && g.pc.localDescription && g.pc.localDescription.type === 'answer' &&
          !(this._dc && this._dc.readyState === 'open')) {
        this.publishAll('sgs1/' + this.code + '/h',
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
        if (g._found) g._found();
        g.relayAck = true;
        self._noteJoinResult(m);
        if (m.token) {
          g.token = m.token;
          store('sg_token_' + self.code, m.token);
          if (self.onToken) self.onToken(m.token);
        }
        return;
      }
      if (m.t === 'offer') {
        if (m.att !== undefined && m.att !== g.att) return;
        if (g._found) g._found();
        self._noteJoinResult(m);
        if (g.pc) return;
        g.offerAt = Date.now();
        g.token = m.token;
        store('sg_token_' + self.code, m.token);
        if (self.onToken) self.onToken(m.token);
        var pc = g.pc = new RTCPeerConnection(pcConfig());
        pc.onicecandidate = function (ev) {
          if (ev.candidate) self.publishAll('sgs1/' + self.code + '/h',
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
            self.publishAll('sgs1/' + self.code + '/h',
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
    // 语音中继兜底：音频帧经已连通的 MQTT broker 转发（只发一个 broker，收端按 seq 去重）
    voicePub: function (obj) {
      if (!this.code) return;
      var list = this._mqtts.filter(function (r) { return r.mqtt && r.mqtt.connected; });
      var r = list[0] || (this.mqtt ? { mqtt: this.mqtt } : null);
      if (!r) return;
      try { r.mqtt.publish('sgs1/' + this.code + '/vr', JSON.stringify(obj)); } catch (e) {}
    },
    leave: function () {
      try {
        if (this.role === 'host') this.publishAll('sgs1/' + this.code + '/presence', '0', true);
      } catch (e) {}
      this._mqtts.forEach(function (r) { try { r.mqtt.close(); } catch (e) {} });
      try { if (this.mqtt) this.mqtt.close(); } catch (e) {}
      try { if (this._guest && this._guest.pc) this._guest.pc.close(); } catch (e) {}
      if (this._guest) { this._guest.dead = true; clearInterval(this._guest.timer); }
      if (this._hostTimer) clearInterval(this._hostTimer);
      Object.values(this._peers).forEach(function (p) { try { p.pc.close(); } catch (e) {} });
    }
  };
  global.SgTransport = T;
})(window);

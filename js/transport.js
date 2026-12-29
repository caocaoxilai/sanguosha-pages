// P2P 传输层：房主浏览器运行权威引擎（js/room.js），朋友经公共 MQTT broker 信令
// 与房主建立 WebRTC DataChannel，对局消息直连传输，不经任何服务器。
// 信令 topic：sgs1/<房间号>/h（客人→房主）、sgs1/<房间号>/g/<cid>（房主→客人）、
//            sgs1/<房间号>/presence（房主在线 retained + 遗嘱）
(function (global) {
  'use strict';
  var BROKERS = global.__SG_BROKERS || [
    'wss://broker-cn.emqx.io:8084/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  var ICE = global.__SG_ICE || [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' },
             { urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.qq.com:3478' }];

  function rand(n) {
    var a = new Uint8Array(n); crypto.getRandomValues(a);
    return Array.from(a).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function connectMqtt(opts) {
    var i = 0;
    function attempt() {
      var c = new global.SgMqtt();
      return c.connect(BROKERS[i], opts).then(function () { return c; }, function (e) {
        i++;
        if (i >= BROKERS.length) throw e;
        return attempt();
      });
    }
    return attempt();
  }

  var T = {
    role: null, code: null, mqtt: null, room: null,
    onMessage: null, onClose: null, onStatus: null,
    _sendQueue: [], _dc: null, _peers: {}, _guest: null,

    status: function (s) { if (this.onStatus) this.onStatus(s); },
    deliver: function (text) { if (this.onMessage) this.onMessage(text); },

    // ---------- 房主 ----------
    hostCreate: function (name, size) {
      var self = this;
      return import('./room.js').then(function (mod) {
        self.role = 'host';
        self.code = String(Math.floor(100000 + Math.random() * 900000));
        var presence = 'sgs1/' + self.code + '/presence';
        return connectMqtt({ clientId: 'sgh' + rand(6), willTopic: presence, willPayload: '0' }).then(function (mqtt) {
          self.mqtt = mqtt;
          // 房间号撞号检测：presence 已有在线房主则换号重试一次
          return new Promise(function (resolve) {
            var collided = false;
            mqtt.subscribe(presence, function (p) { if (p === '1') collided = true; });
            setTimeout(function () { resolve(collided); }, 1200);
          }).then(function (collided) {
            if (collided) { mqtt.close(); return self.hostCreate(name, size); }
            mqtt.publish(presence, '1', true);
            self.room = new mod.Room(self.code, size, name);
            // 房主本地回环连接（座位 0）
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
      var replyTopic = 'sgs1/' + self.code + '/g/' + m.cid;
      function reply(obj) { obj.cid = m.cid; self.mqtt.publish(replyTopic, JSON.stringify(obj)); }
      if (m.t === 'join') {
        var seat = m.token ? self.room.seatOfToken(m.token) : -1;
        var token = m.token;
        if (seat < 0) {
          var r = self.room.join(m.name);
          if (r.error) { reply({ t: 'error', error: r.error }); return; }
          seat = r.seat; token = r.token;
        }
        // 同一 cid 重复 join 且连接进行中：忽略，避免重置建连
        var existing = self._peers[m.cid];
        if (existing && (existing.dc.readyState === 'open' || existing.dc.readyState === 'connecting')) return;
        var pc = new RTCPeerConnection({ iceServers: ICE });
        var dc = pc.createDataChannel('game');
        var conn = {
          _token: token,
          send: function (text) { if (dc.readyState === 'open') { try { dc.send(text); } catch (e) {} } },
          close: function () { try { pc.close(); } catch (e) {} }
        };
        self._peers[m.cid] = { pc: pc, dc: dc, conn: conn, seat: seat };
        pc.onicecandidate = function (ev) { if (ev.candidate) reply({ t: 'ice', cand: ev.candidate }); };
        dc.onopen = function () { self.room.attach(conn, seat); };
        dc.onmessage = function (ev) { if (conn.onmessage) conn.onmessage(ev.data); };
        dc.onclose = function () { if (conn.onclose) conn.onclose(); };
        pc.onconnectionstatechange = function () {
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { if (conn.onclose) conn.onclose(); }
        };
        pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); }).then(function () {
          reply({ t: 'offer', sdp: pc.localDescription, seat: seat, token: token });
        });
      } else if (m.t === 'answer') {
        var p = self._peers[m.cid];
        if (p) p.pc.setRemoteDescription(m.sdp).catch(function () {});
      } else if (m.t === 'ice') {
        var p2 = self._peers[m.cid];
        if (p2 && m.cand) p2.pc.addIceCandidate(m.cand).catch(function () {});
      }
    },

    // ---------- 客人 ----------
    guestJoin: function (code, name, token) {
      var self = this;
      self.role = 'guest'; self.code = code;
      var cid = 'g' + rand(6);
      var g = self._guest = { cid: cid, name: name, token: token || null, pc: null, tries: 0, dead: false };
      return connectMqtt({ clientId: 'sg' + cid }).then(function (mqtt) {
        self.mqtt = mqtt;
        mqtt.subscribe('sgs1/' + code + '/g/' + cid, function (payload) { self._guestSignal(payload); });
        mqtt.subscribe('sgs1/' + code + '/presence', function (p) {
          if (p === '0' && !g.dead) self._guestHostGone();
        });
        self._guestAnnounce();
        g.timer = setInterval(function () {
          if (self._dc && self._dc.readyState === 'open') { clearInterval(g.timer); return; }
          if (g.gotOffer) return; // 已收到 offer，ICE 建连中，不再重复 join
          g.tries++;
          if (g.tries > 6) { // 约 18 秒无回应：房主不在/房间号错
            clearInterval(g.timer);
            if (!g.dead) { g.dead = true; if (self.onClose) self.onClose('找不到这个房间：房主可能不在线，或房间号不对'); }
            return;
          }
          self._guestAnnounce();
        }, 3000);
        return { code: code };
      });
    },
    _guestAnnounce: function () {
      var g = this._guest;
      this.mqtt.publish('sgs1/' + this.code + '/h',
        JSON.stringify({ t: 'join', cid: g.cid, name: g.name, token: g.token }));
    },
    _guestSignal: function (payload) {
      var self = this, m;
      try { m = JSON.parse(payload); } catch (e) { return; }
      var g = self._guest;
      if (m.t === 'error') {
        g.dead = true; clearInterval(g.timer);
        if (self.onClose) self.onClose(m.error);
        return;
      }
      if (m.t === 'offer') {
        g.gotOffer = true;
        if (g.pc) { try { g.pc.close(); } catch (e) {} }
        g.token = m.token;
        if (self.onToken) self.onToken(m.token);
        var pc = g.pc = new RTCPeerConnection({ iceServers: ICE });
        pc.onicecandidate = function (ev) {
          if (ev.candidate) self.mqtt.publish('sgs1/' + self.code + '/h',
            JSON.stringify({ t: 'ice', cid: g.cid, cand: ev.candidate }));
        };
        pc.ondatachannel = function (ev) {
          var dc = self._dc = ev.channel;
          dc.onopen = function () {
            clearInterval(g.timer); g.tries = 0;
            self._sendQueue.forEach(function (s) { try { dc.send(s); } catch (e) {} });
            self._sendQueue = [];
            if (self.onOpen) self.onOpen();
          };
          dc.onmessage = function (e2) { self.deliver(e2.data); };
          dc.onclose = function () { self._guestReconnect(); };
        };
        pc.onconnectionstatechange = function () {
          if (pc.connectionState === 'failed') self._guestReconnect();
        };
        pc.setRemoteDescription(m.sdp).then(function () { return pc.createAnswer(); })
          .then(function (ans) { return pc.setLocalDescription(ans); })
          .then(function () {
            self.mqtt.publish('sgs1/' + self.code + '/h',
              JSON.stringify({ t: 'answer', cid: g.cid, sdp: pc.localDescription }));
          }).catch(function () {});
      } else if (m.t === 'ice') {
        if (g.pc && m.cand) g.pc.addIceCandidate(m.cand).catch(function () {});
      }
    },
    _guestReconnect: function () {
      var self = this, g = self._guest;
      if (!g || g.dead || g.reconnecting) return;
      g.reconnecting = true; g.tries = 0;
      self.status('连接断开，正在重连…（掉线期间 AI 托管）');
      self._dc = null;
      self._guestAnnounce();
      g.timer = setInterval(function () {
        if (self._dc && self._dc.readyState === 'open') { clearInterval(g.timer); g.reconnecting = false; return; }
        g.tries++;
        if (g.tries > 5) { clearInterval(g.timer); g.reconnecting = false; self._guestHostGone(); return; }
        self._guestAnnounce();
      }, 3000);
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
      Object.values(this._peers).forEach(function (p) { try { p.pc.close(); } catch (e) {} });
    }
  };
  global.SgTransport = T;
})(window);

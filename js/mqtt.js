// 最小 MQTT 3.1.1 客户端（WebSocket 传输，QoS0），无外部依赖。
// 只实现本游戏信令需要的：CONNECT(含遗嘱)/SUBSCRIBE/PUBLISH/PINGREQ/收 PUBLISH。
(function (global) {
  'use strict';
  function encStr(s) {
    var b = new TextEncoder().encode(s);
    var out = new Uint8Array(2 + b.length);
    out[0] = (b.length >> 8) & 255; out[1] = b.length & 255;
    out.set(b, 2); return out;
  }
  function encLen(n) {
    var out = [];
    do { var d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; out.push(d); } while (n > 0);
    return new Uint8Array(out);
  }
  function packet(type, body) {
    var head = new Uint8Array(1 + encLen(body.length).length);
    head[0] = type; head.set(encLen(body.length), 1);
    var out = new Uint8Array(head.length + body.length);
    out.set(head); out.set(body, head.length); return out;
  }
  function concat(parts) {
    var len = parts.reduce(function (a, p) { return a + p.length; }, 0);
    var out = new Uint8Array(len), off = 0;
    parts.forEach(function (p) { out.set(p, off); off += p.length; });
    return out;
  }

  function MqttClient() {
    this.ws = null; this.handlers = {}; this.connected = false;
    this.onclose = null; this._buf = new Uint8Array(0); this._ping = null;
    this._nextId = 1; this._subWaiters = {};
  }
  // opts: {clientId, willTopic, willPayload}
  MqttClient.prototype.connect = function (url, opts) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; try { self.ws.close(); } catch (e) {} reject(new Error('mqtt timeout')); } }, 7000);
      var ws;
      try { ws = new WebSocket(url, 'mqtt'); } catch (e) { clearTimeout(timer); reject(e); return; }
      self.ws = ws; ws.binaryType = 'arraybuffer';
      ws.onopen = function () {
        var flags = 0x02; // clean session
        var parts = [encStr('MQTT'), new Uint8Array([4, 0, 0, 60])];
        if (opts && opts.willTopic) { flags |= 0x04 | 0x20; } // will + will retain
        parts[1][1] = flags;
        parts.push(encStr((opts && opts.clientId) || ('sg' + Math.random().toString(16).slice(2, 12))));
        if (opts && opts.willTopic) { parts.push(encStr(opts.willTopic)); parts.push(encStr(opts.willPayload || '0')); }
        ws.send(packet(0x10, concat(parts)));
      };
      ws.onmessage = function (ev) {
        var data = new Uint8Array(ev.data);
        self._buf = concat([self._buf, data]);
        self._drain(function (type, body) {
          if (type === 2) { // CONNACK
            if (body[1] === 0) {
              self.connected = true;
              self._ping = setInterval(function () { try { ws.send(new Uint8Array([0xC0, 0])); } catch (e) {} }, 30000);
              if (!done) { done = true; clearTimeout(timer); resolve(); }
            } else if (!done) { done = true; clearTimeout(timer); reject(new Error('mqtt connack ' + body[1])); }
          } else if (type === 3) { // PUBLISH QoS0
            var tlen = (body[0] << 8) | body[1];
            var topic = new TextDecoder().decode(body.slice(2, 2 + tlen));
            var payload = new TextDecoder().decode(body.slice(2 + tlen));
            var hs = self.handlers[topic] || [];
            hs.forEach(function (h) { try { h(payload, topic); } catch (e) {} });
          } else if (type === 9) { // SUBACK
            var pid = (body[0] << 8) | body[1];
            var w = self._subWaiters[pid];
            if (w) { delete self._subWaiters[pid]; w(); }
          }
        });
      };
      ws.onclose = function () {
        self.connected = false;
        if (self._ping) clearInterval(self._ping);
        if (!done) { done = true; clearTimeout(timer); reject(new Error('mqtt closed')); }
        else if (self.onclose) self.onclose();
      };
      ws.onerror = function () { if (!done) { done = true; clearTimeout(timer); reject(new Error('mqtt error')); } };
    });
  };
  MqttClient.prototype._drain = function (cb) {
    for (;;) {
      var buf = this._buf;
      if (buf.length < 2) return;
      var mult = 1, len = 0, i = 1, digit;
      do {
        if (i >= buf.length) return;
        digit = buf[i++]; len += (digit & 127) * mult; mult *= 128;
      } while (digit & 128);
      if (buf.length < i + len) return;
      var type = buf[0] >> 4;
      var body = buf.slice(i, i + len);
      this._buf = buf.slice(i + len);
      cb(type, body);
    }
  };
  // 返回 Promise，SUBACK 到达后 resolve（2 秒无确认也 resolve，不阻塞信令）
  MqttClient.prototype.subscribe = function (topic, handler) {
    (this.handlers[topic] = this.handlers[topic] || []).push(handler);
    var id = this._nextId = (this._nextId % 65535) + 1;
    var body = concat([new Uint8Array([(id >> 8) & 255, id & 255]), encStr(topic), new Uint8Array([0])]);
    try { this.ws.send(packet(0x82, body)); } catch (e) {}
    var self = this;
    return new Promise(function (resolve) {
      self._subWaiters[id] = resolve;
      setTimeout(function () { if (self._subWaiters[id]) { delete self._subWaiters[id]; resolve(); } }, 2000);
    });
  };
  MqttClient.prototype.publish = function (topic, payload, retain) {
    if (!this.ws || this.ws.readyState !== 1) return;
    var body = concat([encStr(topic), new TextEncoder().encode(payload)]);
    try { this.ws.send(packet(retain ? 0x31 : 0x30, body)); } catch (e) {}
  };
  MqttClient.prototype.close = function () {
    if (this._ping) clearInterval(this._ping);
    try { this.ws.send(new Uint8Array([0xE0, 0])); } catch (e) {}
    try { this.ws.close(); } catch (e) {}
  };
  global.SgMqtt = MqttClient;
})(window);

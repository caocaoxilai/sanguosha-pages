// 测试专用假 RTCPeerConnection：DataChannel 消息经本地测试服务器 relay 隧道，
// 用于 VM 内 UDP 被挡时验证信令+房间+对局逻辑。生产环境用浏览器真 WebRTC。
(function () {
  var pcs = {};
  function DC(pc) { this.pc = pc; this.readyState = 'connecting'; this.onopen = null; this.onmessage = null; this.onclose = null; }
  DC.prototype.send = function (text) {
    if (window.__SG_NO_DC) return; // 模拟直连不通：消息发不出去
    fetch('/relay/' + this.pc.remoteId, { method: 'POST', body: text }).catch(function () {});
  };
  DC.prototype.close = function () { this.readyState = 'closed'; if (this.onclose) this.onclose(); };
  function FakePC() {
    this.id = 'pc' + Math.random().toString(16).slice(2, 10);
    this.remoteId = null; this._dc = null; this.connectionState = 'new';
    this.onicecandidate = null; this.ondatachannel = null; this.onconnectionstatechange = null;
    this.ontrack = null; this.oniceconnectionstatechange = null; this.iceConnectionState = 'new'; this.remoteDescription = null; this._tracks = []; this.signalingState = 'stable';
    pcs[this.id] = this;
    var self = this;
    this._poll = setInterval(function () {
      fetch('/relay/' + self.id).then(function (r) { return r.json(); }).then(function (msgs) {
        if (!window.__SG_NO_DC) msgs.forEach(function (text) { if (self._dc && self._dc.onmessage) self._dc.onmessage({ data: text }); });
      }).catch(function () {});
    }, 60);
  }
  FakePC.prototype.addTrack = function (t, stream) { this._tracks.push(t); return {}; };
  FakePC.prototype.addTransceiver = function () { return {}; };
  FakePC.prototype.restartIce = function () {};
  FakePC.prototype.createDataChannel = function () { this._dc = new DC(this); return this._dc; };
  FakePC.prototype.createOffer = function () { return Promise.resolve({ type: 'offer', sdp: this.id }); };
  FakePC.prototype.createAnswer = function () { return Promise.resolve({ type: 'answer', sdp: this.id }); };
  FakePC.prototype.setLocalDescription = function (d) { this.localDescription = d; this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; return Promise.resolve(); };
  FakePC.prototype.setRemoteDescription = function (d) {
    this.remoteId = d.sdp; this.connectionState = 'connected'; this.remoteDescription = d; this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable';
    this.iceConnectionState = 'connected';
    if (this.oniceconnectionstatechange) this.oniceconnectionstatechange();
    var self2 = this;
    setTimeout(function () { // 模拟远端音轨到达
      if (self2.ontrack) self2.ontrack({ streams: [new MediaStream()], track: { kind: 'audio' } });
    }, 40);
    if (d.type === 'offer') { // 客人侧
      this._dc = new DC(this);
      if (this.ondatachannel) this.ondatachannel({ channel: this._dc });
      var dc = this._dc;
      if (!window.__SG_NO_DC) setTimeout(function () { dc.readyState = 'open'; if (dc.onopen) dc.onopen(); }, 30);
    } else { // 房主侧收到 answer
      var dc2 = this._dc;
      if (dc2 && !window.__SG_NO_DC) setTimeout(function () { dc2.readyState = 'open'; if (dc2.onopen) dc2.onopen(); }, 30);
    }
    return Promise.resolve();
  };
  FakePC.prototype.addIceCandidate = function () { return Promise.resolve(); };
  FakePC.prototype.close = function () { clearInterval(this._poll); this.connectionState = 'closed'; if (this._dc) this._dc.close(); };
  window.RTCPeerConnection = FakePC;
})();

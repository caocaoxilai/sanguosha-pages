// 测试用迷你 MQTT broker（WS 传输，QoS0，retained + will），仅本地自测信令逻辑。
// 生产用公共 broker（broker-cn.emqx.io 等），见 js/transport.js。
import { createHash } from 'node:crypto';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function attachMiniBroker(server) {
  const subs = new Map();      // topic -> Set<client>
  const retained = new Map();  // topic -> payload(Buffer)
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`);
    const client = { socket, buf: Buffer.alloc(0), topics: new Set(), will: null, dead: false };
    socket.on('data', d => { client.buf = Buffer.concat([client.buf, d]); drainWs(client); });
    const drop = () => {
      if (client.dead) return; client.dead = true;
      for (const t of client.topics) subs.get(t)?.delete(client);
      if (client.will) publish(client.will.topic, client.will.payload, true);
    };
    socket.on('close', drop); socket.on('error', drop);
    client.drop = drop;
  });

  function sendWs(client, payload) {
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x82, len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x82; head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x82; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    try { client.socket.write(Buffer.concat([head, payload])); } catch {}
  }
  function drainWs(client) {
    for (;;) {
      const b = client.buf;
      if (b.length < 2) return;
      const opcode = b[0] & 15, masked = b[1] & 128;
      let len = b[1] & 127, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      let mask = null;
      if (masked) { if (b.length < off + 4) return; mask = b.slice(off, off + 4); off += 4; }
      if (b.length < off + len) return;
      let payload = Buffer.from(b.slice(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      client.buf = b.slice(off + len);
      if (opcode === 8) { client.drop(); try { client.socket.destroy(); } catch {} return; }
      if (opcode === 9) continue;
      if (opcode === 1 || opcode === 2) handleMqtt(client, payload);
    }
  }
  function readStr(buf, off) {
    const len = buf.readUInt16BE(off);
    return [buf.slice(off + 2, off + 2 + len).toString(), off + 2 + len];
  }
  function encStr(s) {
    const b = Buffer.from(s); const h = Buffer.alloc(2); h.writeUInt16BE(b.length);
    return Buffer.concat([h, b]);
  }
  function publish(topic, payload, retain) {
    if (retain) { if (payload.length) retained.set(topic, payload); else retained.delete(topic); }
    const body = Buffer.concat([encStr(topic), payload]);
    const pkt = Buffer.concat([Buffer.from([0x30, body.length < 128 ? body.length : 0]), body]);
    // 变长编码
    let n = body.length; const lenBytes = [];
    do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; lenBytes.push(d); } while (n);
    const full = Buffer.concat([Buffer.from([0x30, ...lenBytes]), body]);
    for (const c of subs.get(topic) || []) sendWs(c, full);
  }
  function handleMqtt(client, buf) {
    let off = 0;
    while (off < buf.length) {
      const type = buf[off] >> 4, flags = buf[off] & 15;
      let mult = 1, len = 0, i = off + 1, digit;
      do { digit = buf[i++]; len += (digit & 127) * mult; mult *= 128; } while (digit & 128);
      const body = buf.slice(i, i + len);
      off = i + len;
      if (type === 1) { // CONNECT
        let p = 0; let proto; [proto, p] = readStr(body, p);
        const cflags = body[p + 1]; p += 4;
        let cid; [cid, p] = readStr(body, p);
        if (cflags & 0x04) {
          let wt, wp; [wt, p] = readStr(body, p); [wp, p] = readStr(body, p);
          client.will = { topic: wt, payload: Buffer.from(wp) };
        }
        sendWs(client, Buffer.from([0x20, 2, 0, 0]));
      } else if (type === 8) { // SUBSCRIBE
        let p = 2; const granted = [];
        while (p < body.length) {
          let topic; [topic, p] = readStr(body, p); p += 1;
          client.topics.add(topic);
          if (!subs.has(topic)) subs.set(topic, new Set());
          subs.get(topic).add(client);
          granted.push(0);
          if (retained.has(topic)) {
            const payload = retained.get(topic);
            const b2 = Buffer.concat([encStr(topic), payload]);
            let n = b2.length; const lb = [];
            do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; lb.push(d); } while (n);
            sendWs(client, Buffer.concat([Buffer.from([0x31, ...lb]), b2]));
          }
        }
        sendWs(client, Buffer.from([0x90, 2 + granted.length, body[0], body[1], ...granted]));
      } else if (type === 3) { // PUBLISH QoS0
        let topic; let p; [topic, p] = readStr(body, 0);
        publish(topic, body.slice(p), !!(flags & 1));
      } else if (type === 12) { // PINGREQ
        sendWs(client, Buffer.from([0xD0, 0]));
      } else if (type === 14) { // DISCONNECT（正常断开不触发遗嘱）
        client.will = null; client.drop();
      }
    }
  }
}

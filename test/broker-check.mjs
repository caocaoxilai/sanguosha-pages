// 公共 MQTT broker 实测：wss 升级 + MQTT CONNECT/SUBSCRIBE/PUBLISH 往返。
// VM 内经 https_proxy 的 HTTP CONNECT 隧道；无代理环境直连。
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes, createHash } from 'node:crypto';

const HOST = process.argv[2] || 'broker-cn.emqx.io';
const PORT = 8084;

function tunnel() {
  return new Promise((resolve, reject) => {
    const proxy = process.env.https_proxy;
    if (!proxy) return resolve(net.connect(PORT, HOST));
    const u = new URL(proxy);
    const sock = net.connect(+u.port, u.hostname, () => {
      const auth = Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password)).toString('base64');
      sock.write(`CONNECT ${HOST}:${PORT} HTTP/1.1\r\nHost: ${HOST}:${PORT}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
    });
    let buf = Buffer.alloc(0);
    sock.on('data', function onData(d) {
      buf = Buffer.concat([buf, d]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx < 0) return;
      sock.off('data', onData);
      if (!buf.slice(0, idx).includes('200')) return reject(new Error('proxy CONNECT failed: ' + buf.slice(0, idx)));
      resolve(sock);
    });
    sock.on('error', reject);
  });
}
const encStr = s => { const b = Buffer.from(s); const h = Buffer.alloc(2); h.writeUInt16BE(b.length); return Buffer.concat([h, b]); };
function mqttPkt(type, body) {
  let n = body.length; const lb = [];
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; lb.push(d); } while (n);
  return Buffer.concat([Buffer.from([type, ...lb]), body]);
}
function wsFrame(payload) {
  const mask = randomBytes(4);
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x82, 0x80 | len]);
  else { head = Buffer.alloc(4); head[0] = 0x82; head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, masked]);
}

const raw = await tunnel();
const sock = tls.connect({ socket: raw, servername: HOST });
await new Promise((res, rej) => { sock.on('secureConnect', res); sock.on('error', rej); });
const key = randomBytes(16).toString('base64');
sock.write(`GET /mqtt HTTP/1.1\r\nHost: ${HOST}:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`);
let buf = Buffer.alloc(0), upgraded = false;
const topic = 'sgs1/brokercheck/' + randomBytes(4).toString('hex');
const result = await new Promise((resolve) => {
  const timer = setTimeout(() => resolve('timeout'), 15000);
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const idx = buf.indexOf('\r\n\r\n');
      if (idx < 0) return;
      const head = buf.slice(0, idx).toString();
      if (!head.includes('101')) { clearTimeout(timer); return resolve('upgrade failed: ' + head.split('\r\n')[0]); }
      upgraded = true; buf = buf.slice(idx + 4);
      console.log('wss upgrade 101 ok');
      const body = Buffer.concat([encStr('MQTT'), Buffer.from([4, 2, 0, 60]), encStr('sgcheck' + randomBytes(3).toString('hex'))]);
      sock.write(wsFrame(mqttPkt(0x10, body)));
    }
    // 解析 WS 帧
    for (;;) {
      if (buf.length < 2) break;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + len) break;
      const payload = buf.slice(off, off + len); buf = buf.slice(off + len);
      const type = payload[0] >> 4;
      if (type === 2) {
        console.log('MQTT CONNACK rc=' + payload[3]);
        const sub = Buffer.concat([Buffer.from([0, 1]), encStr(topic), Buffer.from([0])]);
        sock.write(wsFrame(mqttPkt(0x82, sub)));
        setTimeout(() => {
          const pub = Buffer.concat([encStr(topic), Buffer.from('hello-sgs')]);
          sock.write(wsFrame(mqttPkt(0x30, pub)));
        }, 500);
      } else if (type === 3) {
        const tlen = payload.readUInt16BE(2);
        const t = payload.slice(4, 4 + tlen).toString();
        // 跳过变长长度字节
        let i = 1; while (payload[i] & 128) i++;
        const tt = payload.slice(i + 1 + 2, i + 1 + 2 + payload.readUInt16BE(i + 1)).toString();
        const msg = payload.slice(i + 1 + 2 + payload.readUInt16BE(i + 1)).toString();
        console.log('PUBLISH received topic=' + tt + ' payload=' + msg);
        clearTimeout(timer);
        resolve(msg === 'hello-sgs' ? 'PASS' : 'payload mismatch');
      }
    }
  });
  sock.on('error', e => { clearTimeout(timer); resolve('error ' + e.message); });
});
console.log(HOST, result);
sock.destroy();
process.exit(result === 'PASS' ? 0 : 1);

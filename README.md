# 三国杀联机版（GitHub Pages + 房主浏览器 P2P 版）

纯静态站点，无服务器、无绑卡。房主浏览器运行权威引擎，朋友经公共 MQTT broker 信令与房主建立 WebRTC 直连。

## 架构
- `index.html` — 游戏前端（豪华版 57 将 160 牌、横屏围桌、中央出牌区飞牌、长按简洁版+全部简介、×关闭、回合高亮、低沉男声只播牌名、语音聊天 mesh）
- `js/engine.js` / `js/data.js` — 规则引擎与数据（与 Cloudflare 版一致）
- `js/room.js` — 房间逻辑（房主浏览器内运行，视图按座位过滤，手牌/身份不泄露）
- `js/transport.js` — P2P 传输：房主建房生成 6 位房间号；客人输号加入；信令走 MQTT，对局走 RTCDataChannel
- `js/mqtt.js` — 手写最小 MQTT 3.1.1 客户端（无 CDN 依赖）
- `voice/*.mp3` — 49 条预录播报（43 牌名 + 固定短语），相对路径加载
- `CNAME` — 自定义域名 caocaoxilai.cloud-ip.cc

信令 broker（依次尝试）：`wss://broker-cn.emqx.io:8084/mqtt`、`wss://broker.emqx.io:8084/mqtt`、`wss://broker.hivemq.com:8884/mqtt`
信令 topic：`sgs1/<房间号>/h`（客人→房主）、`sgs1/<房间号>/g/<cid>`（房主→客人）、`sgs1/<房间号>/presence`（房主在线 retained + 遗嘱，房主掉线客人收到提示对局结束）。

## 部署（GitHub Pages）
1. 把本目录推到 GitHub 仓库（如 caocaoxilai/sanguosha 的 pages 分支或独立仓库）。
2. 仓库 Settings → Pages → Source 选对应分支根目录。
3. 自定义域名：仓库含 CNAME 文件（caocaoxilai.cloud-ip.cc）；在 ClouDNS 给该域名加 CNAME 记录指向 `<用户名>.github.io`，Pages 设置里填自定义域名并等 HTTPS 证书签发后勾 Enforce HTTPS。
   注意：caocaoxilai.cloud-ip.cc 是子域名，CNAME 指向 github.io 即可，不要用 A 记录。

## 玩法
- 房主打开页面选 5-8 人间创建房间，把 6 位房间号发给朋友；**房主页面必须保持打开**，关掉/刷新对局结束。AI 速度可在大厅/等待房间选慢（默认，约 1200ms/步）/正常（约 900ms）/快（约 650ms），选择会被记住。
- 朋友打开同一链接输房间号加入；AI 自动补位；语音聊天点「语音」开启（默认静音）。
- 客人掉线自动重连（凭 token 回原座位），掉线期间 AI 托管。

## 已知限制
- 无 TURN 中继：严格 NAT / 部分移动网络下 WebRTC 可能连不上（对局和语音都会受影响），换 WiFi 或流量重试。STUN 用 Google/Cloudflare/QQ 公共服务。
- 房主是权威端：房主设备性能/网络决定全场流畅度；房主能看到全部信息（朋友间娱乐局可接受）。
- 信令依赖公共 MQTT broker 可用性；broker 挂了新朋友进不来，已进房对局不受影响。
- 房间号 6 位数字，理论上可被猜中蹭房；开局后不能再加入。
- 语音 mesh 5-8 人全互联，人数多时上行带宽压力大。

## 自测
- `node test/p2p-test.mjs` — 本地静态服务器 + 本地迷你 MQTT broker + 双页面（房主+朋友）建房/加入/AI补位/开局/同步全流程，截图在 test/。
  注：VM 内 UDP 与浏览器代理受限，测试用假 RTC 经本地 relay 隧道（test/fake-rtc.js）；真机 WebRTC 需实测。
- `node test/broker-check.mjs broker-cn.emqx.io` — 公共 broker wss+MQTT 往返实测（2026-12-29：broker-cn.emqx.io 与 broker.emqx.io 均 PASS；hivemq 未测通）。

## 牌面图来源（v2026-12-29.9）
武将牌图 55/57、游戏牌面图 36/43 取自 Fandom 三国杀 Wiki（sanguosha.fandom.com/zh）各条目 pageimages，压缩为 webp 存于 `img/gen/`、`img/card/`，仅供朋友小圈子非商用游玩。缺失保留原创自绘牌面：武将 颜良文丑、张昭张纮；游戏牌 杀、火杀、雷杀、闪、桃、酒、铁索连环。牌桌背景为原创 CSS 木纹渐变，非官方背景图。

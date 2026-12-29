// v.17 升级验收：语音容错 / 战绩 / iPhone 横屏长按 / 台词气泡 / 攻击受击特效
// 运行：node test/upgrade-ui-test.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); console.log('ok -', m); };

// 静态检查
const html = await readFile(join(ROOT, 'index.html'), 'utf8');
for (const [needle, label] of [
  ['viewport-fit=cover', 'viewport-fit=cover'],
  ['env(safe-area-inset-top', 'safe-area-inset 安全区'],
  ['-webkit-touch-callout:none', '-webkit-touch-callout:none'],
  ['user-select:none', 'user-select none'],
  ['js/lines.js?v=2026-12-30.17', 'lines.js 脚本标签带版本'],
  ["SG_VERSION='2026-12-30.17'", '版本号 2026-12-30.17'],
  ['sg_stats', '战绩 localStorage'], ['sg_lines', '台词开关 localStorage'], ['sg_fx', '特效开关 localStorage'],
  ['restartIce', 'ICE restart'], ['visibilitychange', '后台回来恢复'],
]) assert(html.includes(needle), '静态: ' + label);
assert(!html.includes('2026-12-29.16'), '静态: 无旧版本号残留');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mp3': 'audio/mpeg', '.webp': 'image/webp' };
const relay = new Map();
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/relay/')) {
    const id = req.url.slice(7);
    if (req.method === 'POST') { let b = ''; req.on('data', c => b += c); req.on('end', () => { (relay.get(id) || relay.set(id, []).get(id)).push(b); res.end('ok'); }); }
    else { const m = relay.get(id) || []; relay.set(id, []); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(m)); }
    return;
  }
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/index.html';
    const data = await readFile(join(ROOT, normalize(p).replace(/^(\.\.[/\\])+/, '')));
    res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' }); res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
const { attachMiniBroker } = await import('./mini-broker.mjs');
attachMiniBroker(server);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = await import(process.env.HOME + '/workspace/tools/guanmo-studio/node_modules/playwright/index.mjs')); }
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 } });
const page = await ctx.newPage();
page.on('pageerror', e => console.log('[pageerror]', e.message));
await page.addInitScript((port) => { window.__AI_DELAY_MS = 150; window.__SG_BROKERS = ['ws://127.0.0.1:' + port + '/mqtt']; window.__SG_ICE = []; }, server.address().port);
await page.addInitScript({ path: join(ROOT, 'test', 'fake-rtc.js') });
await page.goto(base);

// 大厅：战绩入口 + 开关
assert(await page.locator('#statsbtn').isVisible(), '大厅有战绩入口');
await page.click('#statsbtn');
assert(await page.locator('#statsmodal').isVisible(), '战绩弹窗打开');
assert((await page.locator('#statsbody').textContent()).includes('还没有战绩'), '空战绩提示');
await page.click('#statsok');
await page.click('#lobby [data-toggle="fx"]');
assert(await page.evaluate(() => localStorage.getItem('sg_fx')) === '0', '特效开关关存 sg_fx=0');
await page.click('#lobby [data-toggle="fx"]');
assert(await page.evaluate(() => localStorage.getItem('sg_fx')) === '1', '特效开关开存 sg_fx=1');
await page.click('#lobby [data-toggle="lines"]');
assert(await page.evaluate(() => localStorage.getItem('sg_lines')) === '0', '台词开关关存 sg_lines=0');
await page.click('#lobby [data-toggle="lines"]');
assert(await page.evaluate(() => localStorage.getItem('sg_lines')) === '1', '台词开关开存 sg_lines=1');
const bodyStyle = await page.evaluate(() => {
  const cs = getComputedStyle(document.body);
  return { userSelect: cs.userSelect, touchCallout: cs.webkitTouchCallout };
});
assert(bodyStyle.userSelect === 'none', 'body user-select none: ' + JSON.stringify(bodyStyle));

// 开局
await page.fill('#name', '房主');
await page.click('.sizebtn[data-size="5"]');
await page.click('#create');
await page.waitForFunction(() => window.S && S.code, null, { timeout: 20000 });
await page.click('#start');
await page.waitForFunction(() => S.started, null, { timeout: 10000 });
await page.evaluate(() => send({ type: 'auto', value: true }));
await page.waitForFunction(() => S.game && S.game.phase === 'playing', null, { timeout: 60000 });
await page.waitForTimeout(800);
assert(await page.evaluate(() => document.querySelectorAll('.hpdots').length) >= 5, '体力点渲染');

// 台词气泡 + 攻击/受击特效（注入 SG_LINES 与合成事件）
const fxInfo = await page.evaluate(async () => {
  const g = S.game, seat = 1, p = g.players[seat];
  const skillName = (p.skills && p.skills[0] && p.skills[0].name) || '测试技能';
  window.SG_LINES = {};
  window.SG_LINES[p.general] = { skills: {}, death: '阵亡台词测试' };
  window.SG_LINES[p.general].skills[skillName] = '技能台词测试';
  let seq = (g.eventSeq || 0) + 5000;
  const evs = [
    { seq: ++seq, kind: 'skill', seat, text: skillName },
    { seq: ++seq, kind: 'show', seat: 0, cards: [{ type: 'shan' }], targets: [] },
    { seq: ++seq, kind: 'show', seat: 0, cards: [{ type: 'wuxie' }], targets: [seat] },
    { seq: ++seq, kind: 'show', seat: 0, cards: [{ type: 'nanman' }], targets: [] },
    { seq: ++seq, kind: 'show', seat: 0, cards: [{ type: 'juedou' }], targets: [seat] },
    { seq: ++seq, kind: 'show', seat: 0, cards: [{ type: 'tiesuo' }], targets: [seat, 2] },
    { seq: ++seq, kind: 'show', seat: 0, cards: [{ type: 'tao' }], targets: [seat] },
    { seq: ++seq, kind: 'fx', seat, amount: -2, nature: 'normal' },
    { seq: ++seq, kind: 'fx', seat, amount: -1, nature: 'fire' },
    { seq: ++seq, kind: 'fx', seat, amount: -1, nature: 'thunder' },
    { seq: ++seq, kind: 'fx', seat, amount: 1, nature: 'normal' },
  ];
  const g2 = Object.assign({}, g, { events: evs, eventSeq: seq });
  processFxLineEvents(g2);
  await new Promise(r => setTimeout(r, 450)); // 等箭雨延迟生成
  const layer = document.querySelector('#fxlayer');
  const classes = [...layer.children].map(el => el.className);
  const bubble = document.querySelector('#bubblelayer .linebubble');
  const out = {
    bubbleText: bubble ? bubble.textContent : '',
    bubblePointer: bubble ? getComputedStyle(bubble).pointerEvents : '',
    layerPointer: getComputedStyle(layer).pointerEvents,
    classes, nums: [...layer.querySelectorAll('.fx-num')].map(el => el.textContent),
  };
  // 阵亡台词 + 灰化类
  const g3 = Object.assign({}, g, { events: [{ seq: ++seq, kind: 'death', seat }], eventSeq: seq });
  processFxLineEvents(g3);
  const seatEl = document.querySelector('.pl[data-seat="' + seat + '"]');
  out.deathBubble = (document.querySelector('#bubblelayer .linebubble.death') || {}).textContent || '';
  out.justDied = seatEl.classList.contains('justdied');
  out.roleFlip = !!seatEl.querySelector('.roleq.roleflip');
  SGLINES.lastSeq = S.game.eventSeq; // 恢复真实事件序号
  return out;
});
console.log('fx', JSON.stringify(fxInfo));
assert(fxInfo.bubbleText === '技能台词测试', '技能台词气泡');
assert(fxInfo.deathBubble === '阵亡台词测试', '阵亡台词气泡');
assert(fxInfo.bubblePointer === 'none' && fxInfo.layerPointer === 'none', '气泡/特效层 pointer-events none');
for (const cls of ['fx-ring', 'fx-arrow', 'fx-swords', 'fx-arc', 'fx-heal', 'fx-slash', 'fx-fire', 'fx-bolt', 'fx-blood'])
  assert(fxInfo.classes.some(c => c.includes(cls)), '特效存在 ' + cls);
assert(fxInfo.nums.includes('-2') && fxInfo.nums.includes('+1'), '伤害/回血放大飘字 ' + fxInfo.nums.join(','));
assert(fxInfo.justDied && fxInfo.roleFlip, '阵亡灰化倒下+身份翻开动画类');

// 濒死红边
const dying = await page.evaluate(() => {
  renderDying({ pending: { kind: 'dying', target: 1 }, players: S.game.players });
  const on = document.querySelector('#dyingedge').classList.contains('on')
    && document.querySelector('#dyingtip').textContent.includes('濒死求桃');
  renderDying(null);
  return on && !document.querySelector('#dyingedge').classList.contains('on');
});
assert(dying, '濒死红边呼吸+求桃提示开关');

// 战绩记录防重复
const stats = await page.evaluate(() => {
  localStorage.removeItem('sg_stats');
  const g = S.game, meP = g.players[S.you];
  const winner = (meP.role === 'lord' || meP.role === 'loyal') ? 'lord' : meP.role;
  const over = Object.assign({}, g, { phase: 'over', winner, eventSeq: 999001 });
  statsRecordIfOver(over); statsRecordIfOver(over); statsRecordIfOver(over);
  const d1 = statsLoad();
  const over2 = Object.assign({}, over, { eventSeq: 999777, log: (g.log || []).concat(['第二局']) });
  statsRecordIfOver(over2);
  const d2 = statsLoad();
  return { g1: d1.games, w1: d1.wins, g2: d2.games,
           role: d2.roles[meP.role === 'renegade' ? 'spy' : meP.role],
           gen: d2.generals[meP.general] };
});
console.log('stats', JSON.stringify(stats));
assert(stats.g1 === 1 && stats.w1 === 1, '同一局只记一次且胜场正确');
assert(stats.g2 === 2, '第二局正常记录');
assert(stats.role && stats.role.games === 2 && stats.role.wins === 2, '身份胜率记录');
assert(stats.gen && stats.gen.games === 2 && stats.gen.wins === 2, '武将使用/胜场记录');

// 长按不触发系统菜单/选择
const lp = await page.evaluate(() => {
  const el = document.querySelector('.pl[data-seat="1"]');
  const cm = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  el.dispatchEvent(cm);
  const ss = new Event('selectstart', { bubbles: true, cancelable: true });
  el.dispatchEvent(ss);
  const input = document.querySelector('#chatinput');
  const cm2 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  input.dispatchEvent(cm2);
  lpHide();
  return { cm: cm.defaultPrevented, ss: ss.defaultPrevented, inputCm: cm2.defaultPrevented };
});
assert(lp.cm && lp.ss, '长按 contextmenu/selectstart 被拦截');
assert(!lp.inputCm, '输入框保留系统菜单');

// 竖屏提示
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(300);
assert(await page.evaluate(() => getComputedStyle(document.querySelector('#rotateTip')).display) === 'flex', '竖屏对局显示横屏提示');
await page.setViewportSize({ width: 844, height: 390 });
await page.waitForTimeout(300);
assert(await page.evaluate(() => getComputedStyle(document.querySelector('#rotateTip')).display) === 'none', '横屏提示消失');

// 日志结构化 + 中间提示字号
const logInfo = await page.evaluate(() => {
  const g = S.game;
  const meP = g.players[S.you];
  const desc = (meP.skills && meP.skills[0] && meP.skills[0].desc) || '';
  const skillName = (meP.skills && meP.skills[0] && meP.skills[0].name) || '奸雄';
  const samples = [
    '房主 对 AI·子龙 使用【杀】。',
    'AI·子龙 打出【闪】。',
    '房主（' + meP.generalName + '）' + skillName + '摸一张牌。',
    'AI·子龙 受到 2 点火焰伤害，体力 1/4。',
    '【' + skillName + '】' + desc,
    desc,
  ];
  const htmls = samples.map(l => logEntryHTML(l, g));
  const selfinfo = document.querySelector('#selfinfo').textContent;
  const fs = sel => parseFloat(getComputedStyle(document.querySelector(sel)).fontSize);
  return {
    htmls, selfinfoHasDesc: desc.length >= 10 && selfinfo.includes(desc.slice(0, 14)),
    selfinfoHasSkillName: selfinfo.includes(skillName),
    warHtml: document.querySelector('#warreport').innerHTML,
    turnFs: fs('#turnbanner'), capFs: fs('#stagecap'), bigFs: fs('#bigname'),
  };
});
console.log('log', JSON.stringify(logInfo));
assert(logInfo.htmls[0].includes('lg-actor') && logInfo.htmls[0].includes('→')
  && logInfo.htmls[0].includes('lg-target') && logInfo.htmls[0].includes('lg-card'), '日志 谁→谁：牌名 结构化');
assert(logInfo.htmls[1].includes('lg-card'), '日志打出牌高亮');
assert(logInfo.htmls[2].includes('lg-skill'), '日志技能名高亮');
assert(logInfo.htmls[3].includes('-2'), '日志伤害一行式');
assert(logInfo.htmls[4] === null && logInfo.htmls[5] === null, '自己技能介绍冗长条目被过滤');
assert(!logInfo.selfinfoHasDesc && logInfo.selfinfoHasSkillName, '日志抽屉自己信息只列技能名无介绍');
assert(logInfo.turnFs <= 13 && logInfo.capFs <= 12 && logInfo.bigFs <= 38,
  `中间提示字号调小 turn=${logInfo.turnFs} cap=${logInfo.capFs} big=${logInfo.bigFs}`);

// 回合火焰框：红焰/蓝紫焰/自己更旺/随 sg_fx
const flame = await page.evaluate(() => {
  const mk = cls => {
    const d = document.createElement('div');
    d.className = 'pl ' + cls; d.style.left = '50%'; d.style.top = '50%';
    document.querySelector('#players').appendChild(d);
    const cs = getComputedStyle(d);
    const out = { anim: cs.animationName, dur: parseFloat(cs.animationDuration), shadow: cs.boxShadow };
    d.remove(); return out;
  };
  const turn = mk('turn'), actor = mk('actor'), selfTurn = mk('selfseat turn');
  SGFX.on = false; syncToggleBtns();
  const off = mk('turn');
  const bodyOff = document.body.classList.contains('fx-off');
  SGFX.on = true; syncToggleBtns();
  return { turn, actor, selfTurn, off, bodyOff };
});
console.log('flame', JSON.stringify(flame));
assert(flame.turn.anim === 'flameTurn', '当前回合红色火焰框动画');
assert(flame.actor.anim === 'flameActor', '响应中蓝紫火焰框动画');
assert(flame.selfTurn.anim === 'flameTurnSelf' && flame.selfTurn.dur < flame.turn.dur, '自己回合火焰更旺更快');
assert(flame.bodyOff && flame.off.anim !== 'flameTurn', '火焰随 sg_fx 关闭');

// 语音容错：disconnected 宽限 / failed 重连 / 权限中文提示 / 后台恢复 / 诊断
const voice = await page.evaluate(async () => {
  const out = {};
  V.joined = true;
  const peer = voiceNewPeer(1);
  peer.pc.iceConnectionState = 'disconnected';
  peer.pc.oniceconnectionstatechange();
  out.grace = peer.reconnecting === true && !!peer.discTimer;
  peer.pc.iceConnectionState = 'connected';
  peer.pc.oniceconnectionstatechange();
  out.recovered = !peer.reconnecting && !peer.discTimer && peer.retries === 0;
  peer.pc.iceConnectionState = 'failed';
  peer.pc.oniceconnectionstatechange();
  out.retryScheduled = peer.retries >= 1;
  await new Promise(r => setTimeout(r, 150));
  voiceClosePeer(1);
  out.closed = !V.peers[1];
  // 麦克风权限拒绝中文提示
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  V.stream = null;
  const ok = await voiceGetMic();
  out.micDenied = ok === false && document.querySelector('#voicestatus').textContent.includes('麦克风权限被拒绝');
  navigator.mediaDevices.getUserMedia = orig;
  // 后台回来恢复（不抛错 + 诊断刷新）
  voiceResumeAudio('回到前台');
  document.dispatchEvent(new Event('visibilitychange'));
  voiceDiagTick();
  out.diag = document.querySelector('#voicediagbody').textContent;
  V.joined = false;
  return out;
});
console.log('voice', JSON.stringify(voice));
assert(voice.grace, 'ICE disconnected 宽限重连');
assert(voice.recovered, 'ICE 恢复清定时器/重试计数');
assert(voice.retryScheduled, 'ICE failed 排队 ICE restart 重连');
assert(voice.closed, '关闭 peer 清理');
assert(voice.micDenied, '麦克风权限拒绝中文提示');
assert(voice.diag.includes('连接状态') && voice.diag.includes('2026-12-30.17'), '诊断面板含连接状态与版本');

await browser.close(); server.close();
console.log('UPGRADE UI TEST PASS');

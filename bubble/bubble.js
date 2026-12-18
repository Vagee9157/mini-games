/* 泡泡龙 · 单人积分与轮流对战 */
(() => {
'use strict';

const COLS = 8;            // 偶数行的列数，奇数行少一列（往右错半格）
const ROWS = 13;           // 逻辑总行数
const DEAD_ROW = 11;       // 压到这行就输
const SPEED = 1050;        // 泡泡飞行速度 px/秒
const SQ3 = Math.sqrt(3);

const COLORS = ['#00cfff', '#ffcb09', '#b060ff', '#ff3857', '#44e537'];

const BEST_KEY = 'bubble.best.v2';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

const isPop  = (b) => !!b && b.t === 'n';          // 能参与同色消除的
const isHard = (b) => !!b && (b.t === 's' || b.t === 'g');

// ── 状态 ──
let grid = [];
let R = 24, W = 0, H = 0;
let MODE = 'arcade', lv = null;
const ROUNDS = 12;
const bots = [
  { name:'新手', samples:9, spread:.72, error:.095, tip:'只打直线，偶尔瞄偏' },
  { name:'进阶', samples:23, spread:1.04, error:.065, tip:'会换球，能借墙反弹' },
  { name:'高手', samples:91, spread:1.35, error:0, tip:'会计算整串掉落的得分' }
];
let selected = 1, difficulty = 1, botScore = 0, botTurn = false, botWait = 0;
let menu = true, humanAim = -Math.PI / 2;
let best = 0, wave = 0;             // 竞技模式：历史最高分 / 已经压下来几行
let cur = null, next = null;        // { c } 或 { power:'bomb'|'rainbow'|'laser' }
let shot = null;
let aim = -Math.PI / 2, aiming = false;
let score = 0, fired = 0, combo = 0, rescued = 0;
let powers = [];                    // 手上的道具，最多 3 个
let over = false, won = false, started = false;
let pops = [], floats = [];         // 消除动画 / 飘字
let staticDirty = true, needsDraw = true;
let aimPath = [];
let rafId = 0, lastT = 0;


const canvas = $('board');
const ctx = canvas.getContext('2d');
const bg = document.createElement('canvas');
const bgCtx = bg.getContext('2d');

function muzzleY(){ return H - R * 3.55; }

// ── 网格坐标（沿用原来那套，已经验过是精确贴合的）──
const colsIn = (r) => r % 2 ? COLS - 1 : COLS;
function cellX(r, c){ return R + c * R * 2 + (r % 2 ? R : 0); }
function cellY(r){ return R + r * R * SQ3; }

function neighbours(r, c){
  const odd = r % 2;
  const d = odd
    ? [[-1,0],[1,0],[0,-1],[1,-1],[0,1],[1,1]]
    : [[-1,0],[1,0],[-1,-1],[0,-1],[-1,1],[0,1]];
  const out = [];
  for (const [dc, dr] of d){
    const nr = r + dr, nc = c + dc;
    if (nr >= 0 && nr < ROWS && nc >= 0 && nc < colsIn(nr)) out.push([nr, nc]);
  }
  return out;
}

// 以某格为中心、半径 n 圈内的所有格（炸弹用）
function ring(r0, c0, n){
  const seen = new Set([r0 + ',' + c0]);
  let front = [[r0, c0]];
  for (let i = 0; i < n; i++){
    const nxt = [];
    for (const [r, c] of front)
      for (const [nr, nc] of neighbours(r, c)){
        const k = nr + ',' + nc;
        if (seen.has(k)) continue;
        seen.add(k); nxt.push([nr, nc]);
      }
    front = nxt;
  }
  return [...seen].map(k => k.split(',').map(Number));
}

const ARC_PUSH0 = 8;        // 开局每 8 发压一行
const ARC_PUSH_MIN = 3;     // 间隔压到 3 发就不再缩
function arcadeTune(){
  const f = fired;
  lv.colors = f < 25 ? 3 : f < 70 ? 4 : 5;
  lv.push = Math.max(ARC_PUSH_MIN, ARC_PUSH0 - Math.floor(f / 26));
  // 障碍从第 35 发开始掺进新压下来的行里，越往后越多
  lv.stone = f < 35 ? 0 : Math.min(.26, (f - 35) * .0022);
  lv.ice   = f < 50 ? 0 : Math.min(.30, (f - 50) * .0028);
  // 上面三条都有天花板，到 180 发左右难度就成了水平线，
  // 够强的人可以无限打下去（bot 实测 400 发不死）。
  // 所以再加一条没有上限的：过了 170 发开始一次压两行，之后每 70 发再多一行。
  lv.pushRows = 1 + Math.max(0, Math.floor((f - 170) / 70) + (f >= 170 ? 1 : 0));
}

// 竞技模式新压一行时按当前难度掺障碍
function arcadeCell(){
  if (MODE === 'arcade'){
    if (Math.random() < lv.stone) return { t:'s', c:-1 };
    if (Math.random() < lv.ice)   return { t:'i', c: Math.floor(Math.random()*lv.colors), hp:1 };
  }
  return { t:'n', c: Math.floor(Math.random()*lv.colors) };
}

function begin(duel = false){
  MODE = duel ? 'duel' : 'arcade';
  difficulty = selected;
  botScore = 0; botTurn = false; botWait = 0;
  aiming = false; aim = humanAim = -Math.PI / 2;
  menu = false;
  $('toast').classList.remove('show');
  lv = { name:'竞技', colors:3, shots:Infinity, push:ARC_PUSH0, goal:'arcade', stone:0, ice:0 };
  grid = [];
  for (let r = 0; r < ROWS; r++) grid.push(new Array(colsIn(r)).fill(null));
  score = 0; fired = 0; combo = 0; rescued = 0; wave = 0;
  powers = [];
  over = false; won = false; started = true;
  shot = null; pops = []; floats = [];
  if (duel){
    lv.colors = 4; lv.push = 0;
    fillDuel();
  } else {
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < colsIn(r); c++)
        grid[r][c] = { t:'n', c: (Math.random() * 3) | 0 };
  }
  cur = { c: pickColor() }; next = { c: pickColor() };
  $('overlay').classList.remove('show');
  layout();
  staticDirty = true; needsDraw = true;
  if (!duel) arcadeTune();
  traceAim(); syncHud();
  lastT = performance.now();
  if (!rafId) rafId = requestAnimationFrame(tick);
}

// 只发盘面上还有的颜色，免得给一颗根本凑不出三连的死球
function pickColor(){
  const live = new Set();
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < colsIn(r); c++){
    const b = grid[r][c];
    if (b && (b.t === 'n' || b.t === 'i')) live.add(b.c);
  }
  const pool = live.size ? [...live] : Array.from({ length: lv.colors }, (_, i) => i);
  return pool[(Math.random() * pool.length) | 0];
}

// ── 发射 ──
function fire(robot = false){
  if (menu || robot !== botTurn) return;
  if (over || shot || !started) return;
  const a = clamp(aim, -Math.PI * 0.94, -Math.PI * 0.06);
  shot = { x: W / 2, y: muzzleY(), vx: Math.cos(a) * SPEED, vy: Math.sin(a) * SPEED,
           c: cur.c, power: cur.power || null };
  cur = next; next = { c: pickColor() };
  if (!botTurn) humanAim = aim;
  fired++;
  sfx(shot.power ? 'power' : 'shoot');
  syncHud();
  needsDraw = true;
}

function swap(){
  if (menu || botTurn) return;
  if (over || shot || !started) return;
  const t = cur; cur = next; next = t;
  traceAim(); sfx('swap'); syncHud(); needsDraw = true;
}

// 点道具栏：把道具装到手上（原来手里那颗退回去当下一颗）
function armPower(i){
  if (menu || MODE === 'duel') return;
  if (over || shot || !started) return;
  const p = powers[i];
  if (!p) return;
  powers.splice(i, 1);
  if (!cur.power) next = cur;
  cur = { c: -1, power: p };
  traceAim(); sfx('swap'); syncHud(); needsDraw = true;
}

function grantPower(){
  if (powers.length >= 3) return;
  const pool = ['bomb', 'rainbow', 'laser'];
  powers.push(pool[(Math.random() * pool.length) | 0]);
  sfx('grant');
  syncHud();
}

function step(dt){
  if (!shot) return;
  // 瞄准线和实际飞行使用相同步长，避免不同帧率下反弹位置偏移。
  const stride = R * .25;
  shot.travel = (shot.travel || 0) + SPEED * dt / 1000;
  while (shot && shot.travel >= stride){
    shot.travel -= stride;
    substep(stride / SPEED);
  }
  needsDraw = true;
}

function substep(s){
  shot.x += shot.vx * s;
  shot.y += shot.vy * s;

  if (shot.x < R){ shot.x = R; shot.vx = Math.abs(shot.vx); }
  if (shot.x > W - R){ shot.x = W - R; shot.vx = -Math.abs(shot.vx); }

  // 激光：不落地，一路穿过去，碰到什么消什么
  if (shot.power === 'laser'){
    const rr = (R * 1.55) ** 2;
    let hit = 0;
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < colsIn(r); c++){
        if (!grid[r][c]) continue;
        const dx = shot.x - cellX(r, c), dy = shot.y - cellY(r);
        if (dx * dx + dy * dy < rr){ killCell(r, c); hit++; }
      }
    if (hit){ score += hit * 15; staticDirty = true; }
    if (shot.y <= R){ shot = null; afterShot(hit, 0); }
    return;
  }

  if (shot.y <= R){ land(); return; }

  const rr = (R * 1.86) ** 2;
  for (let r = 0; r < ROWS; r++){
    for (let c = 0; c < colsIn(r); c++){
      if (!grid[r][c]) continue;
      const dx = shot.x - cellX(r, c), dy = shot.y - cellY(r);
      if (dx * dx + dy * dy < rr){ land(); return; }
    }
  }
}

function killCell(r, c, fall){
  const b = grid[r][c];
  if (!b) return;
  addPop(r, c, colorOf(b), fall, b.t);
  if (b.t === 'g'){ rescued++; score += 300; addFloat(r, c, '救出!'); }
  grid[r][c] = null;
}
const colorOf = (b) => b.t === 's' ? '#8a97ad' : b.t === 'g' ? '#facc15' : COLORS[b.c];

// 落到最近的空格（必须挨着已有泡泡或在第一行，不然会浮着）
function landing(x, y){
  const b = { r: -1, c: -1, d: Infinity };
  for (let r = 0; r < ROWS; r++){
    for (let c = 0; c < colsIn(r); c++){
      if (grid[r][c]) continue;
      if (r > 0 && !neighbours(r, c).some(([nr, nc]) => grid[nr][nc])) continue;
      const dx = cellX(r, c) - x, dy = cellY(r) - y;
      const d = dx * dx + dy * dy;
      if (d < b.d){ b.d = d; b.r = r; b.c = c; }
    }
  }
  return b;
}
function land(){
  const b = landing(shot.x, shot.y);
  const sh = shot;
  shot = null;
  if (b.r < 0){ afterShot(0, 0); return; }

  // 炸弹：不留在盘上，直接把周围两圈端掉
  if (sh.power === 'bomb'){
    let n = 0;
    for (const [r, c] of ring(b.r, b.c, 2)) if (grid[r][c]){ killCell(r, c); n++; }
    score += n * 20;
    staticDirty = true;
    sfx('boom');
    const loose = dropFloating();
    afterShot(n, loose);
    return;
  }

  // 彩虹：落点周围哪种颜色多就变成哪种
  let color = sh.c;
  if (sh.power === 'rainbow'){
    const cnt = {};
    for (const [nr, nc] of neighbours(b.r, b.c)){
      const nb = grid[nr][nc];
      if (nb && nb.t === 'n') cnt[nb.c] = (cnt[nb.c] || 0) + 1;
    }
    const keys = Object.keys(cnt);
    color = keys.length ? +keys.sort((x, y) => cnt[y] - cnt[x])[0] : pickColor();
  }

  grid[b.r][b.c] = { t:'n', c: color };
  staticDirty = true;

  const same = sameGroup(b.r, b.c);
  let popped = 0, loose = 0;
  if (same.length >= 3){
    crackAround(same);                       // 先震裂贴着的冰
    same.forEach(([r, c]) => killCell(r, c));
    popped = same.length;
    loose = dropFloating();
    sfx(popped >= 5 ? 'big' : 'pop');
  } else {
    sfx('stick');
  }
  afterShot(popped, loose);
}

// 消除会震裂紧挨着的冰冻泡，两次就化开
function crackAround(group){
  const seen = new Set();
  for (const [r, c] of group)
    for (const [nr, nc] of neighbours(r, c)){
      const k = nr + ',' + nc;
      if (seen.has(k)) continue;
      seen.add(k);
      const b = grid[nr][nc];
      if (!b || b.t !== 'i') continue;
      b.hp--;
      if (b.hp <= 0) grid[nr][nc] = { t:'n', c: b.c };
      staticDirty = true;
    }
}

// 一杆打完的结算：连击、计分、压行、胜负
function afterShot(popped, loose){
  if (MODE === 'duel') return endTurn(popped, loose);
  if (popped > 0){
    combo++;
    const mul = Math.min(5, combo);
    const gain = (popped * 10 + loose * 25) * mul;
    score += gain;
    if (popped >= 5) grantPower();
    if (combo >= 2) toast(`${combo} 连击 ×${mul}`);
    else if (loose >= 3) toast(`掉了 ${loose} 颗！`);
  } else {
    combo = 0;
  }
  arcadeTune();
  if (lv.push && fired % lv.push === 0) pushDown();
  checkEnd();
  traceAim(); syncHud();
}

// 同色连通块（只算普通泡，石头/冰/目标不参与）
function sameGroup(r0, c0){
  const base = grid[r0][c0];
  if (!isPop(base)) return [];
  const seen = new Set([r0 + ',' + c0]);
  const out = [[r0, c0]], q = [[r0, c0]];
  while (q.length){
    const [r, c] = q.pop();
    for (const [nr, nc] of neighbours(r, c)){
      const k = nr + ',' + nc;
      const nb = grid[nr][nc];
      if (seen.has(k) || !isPop(nb) || nb.c !== base.c) continue;
      seen.add(k); out.push([nr, nc]); q.push([nr, nc]);
    }
  }
  return out;
}

// 从顶行灌一遍，灌不到的就是悬空的，整串掉下来
function dropFloating(countOnly = false){
  const safe = new Set(), q = [];
  for (let c = 0; c < colsIn(0); c++) if (grid[0][c]){ safe.add('0,' + c); q.push([0, c]); }
  while (q.length){
    const [r, c] = q.pop();
    for (const [nr, nc] of neighbours(r, c)){
      const k = nr + ',' + nc;
      if (safe.has(k) || !grid[nr][nc]) continue;
      safe.add(k); q.push([nr, nc]);
    }
  }
  let n = 0;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < colsIn(r); c++)
      if (grid[r][c] && !safe.has(r + ',' + c)){ if (!countOnly) killCell(r, c, true); n++; }
  if (n && !countOnly) staticDirty = true;
  return n;
}

// 整体往下压一行。
// 奇偶行列数不一样（8 / 7），下移时最右那颗装不下会被丢掉，
// 原本挂在它下面的可能就断了 —— 所以压完必须再跑一次悬空检查。
function pushDown(){
  const times = MODE === 'arcade' ? (lv.pushRows || 1) : 1;
  for (let i = 0; i < times; i++) pushOneRow();
  dropFloating();
  staticDirty = true;
  toast(times > 1 ? `压下来 ${times} 行！` : '压下来一行');
}

function pushOneRow(){
  for (let r = ROWS - 1; r > 0; r--){
    const src = grid[r - 1], dst = grid[r];
    for (let c = 0; c < dst.length; c++) dst[c] = c < src.length ? src[c] : null;
  }
  grid[0] = new Array(colsIn(0)).fill(null);
  for (let c = 0; c < colsIn(0); c++) grid[0][c] = arcadeCell();
  wave++;
}

// ── 胜负 ──
function checkEnd(){
  if (over) return;
  let anyPop = false, deep = false;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < colsIn(r); c++){
      const b = grid[r][c];
      if (!b) continue;
      if (b.t === 'n' || b.t === 'i') anyPop = true;
      if (r >= DEAD_ROW) deep = true;
    }
  if (MODE === 'arcade'){
    // 竞技模式没有赢，只有活多久；盘面清空了就再铺两行接着来
    if (!anyPop && !deep){ refillArcade(); return; }
    if (deep){ finish(false, '压到底线了'); return; }
    return;
  }
}

// 全清了给一笔奖励再续上，别让人因为打得太好反而没得打
function refillArcade(){
  score += 500;
  toast('全清 +500');
  for (let r = 0; r < 2; r++)
    for (let c = 0; c < colsIn(r); c++) grid[r][c] = arcadeCell();
  staticDirty = true; needsDraw = true;
  syncHud();
}

function finish(win, why){
  over = true; won = win; aiming = false;
  const duel = MODE === 'duel';
  if (!duel && score > best){
    best = score;
    try { localStorage.setItem(BEST_KEY, String(best)); } catch {}
  }
  $('verdict').textContent = !duel ? '本局结束' : win ? '你赢了！' : score === botScore ? '平局' : '机器人获胜';
  $('reason').textContent = why;
  $('endScore').textContent = score.toLocaleString();
  $('otherScore').textContent = (duel ? botScore : best).toLocaleString();
  $('otherLabel').textContent = duel ? bots[difficulty].name + '机器人' : '个人最高';
  $('lobby').hidden = true; $('result').hidden = false;
  $('overlay').classList.add('show');
  sfx(win ? 'win' : 'over');
  syncHud(); needsDraw = true;
}

function fillDuel(){
  for (let r = 0; r < ROWS; r++)
    grid[r] = Array.from({length:colsIn(r)}, () => r < 5 ? {t:'n',c:Math.floor(Math.random()*4)} : null);
  staticDirty = true;
}

function endTurn(popped, loose){
  const gain = popped * 10 + loose * 25;
  if (botTurn) botScore += gain;
  else score += gain;
  if (gain) toast((botTurn ? '机器人' : '你') + ' +' + gain);
  if (fired >= ROUNDS * 2){
    finish(score > botScore, '双方各发射 ' + ROUNDS + ' 颗 · ' + bots[difficulty].name + '对战');
    return;
  }
  // 盘面过浅时补球，保持双方都有目标。触线时重铺，双方仍有相同出手机会。
  if (topRow() >= DEAD_ROW || !grid.some(row => row.some(Boolean))) fillDuel();
  else if (topRow() < 2) { pushOneRow(); pushOneRow(); dropFloating(); staticDirty = true; }
  // 上一手可能清掉了某种颜色，避免双方拿到无法配对的球。
  const available = new Set(grid.flat().filter(Boolean).map(b => b.c));
  for (const hand of [cur,next]) if (!available.has(hand.c)) hand.c = pickColor();
  botTurn = !botTurn;
  aim = humanAim;
  if (botTurn){
    planBot();
    botWait = 850;
  }
  traceAim(); syncHud(); needsDraw = true;
}

// 以真实瞄准轨迹的终点试放，不修改手牌、分数或特效。
function evaluateCell(r,c,color,expert){
  if (r < 0) return -Infinity;
  grid[r][c] = {t:'n',c:color};
  const group = sameGroup(r,c);
  let value = group.length === 2 ? 5 : 0;
  if (group.length >= 3){
    value = group.length * 10;
    if (expert){
      const saved = group.map(([y,x]) => grid[y][x]);
      for (const [y,x] of group) grid[y][x] = null;
      value += dropFloating(true) * 25;
      group.forEach(([y,x],i) => { grid[y][x] = saved[i]; });
    }
  }
  grid[r][c] = null;
  return value - r * .12;
}

function planBot(){
  const bot = bots[difficulty];
  let bestValue = -Infinity, chosen = -Math.PI/2, exchange = false;
  const hands = difficulty && cur.c !== next.c ? [cur,next] : [cur];
  const cache = new Map();
  for (let i=0; i<bot.samples; i++){
    aim = -Math.PI/2 + bot.spread * (2*i/(bot.samples-1)-1);
    traceAim();
    if (!difficulty && aimPath.length > 2) continue;
    const end = aimPath[aimPath.length-1];
    const {r,c} = landing(end.x,end.y);
    for (const hand of hands){
      const key = [r,c,hand.c].join(',');
      if (!cache.has(key)) cache.set(key,evaluateCell(r,c,hand.c,difficulty === 2));
      const value = cache.get(key) + Math.random() * [45,6,.15][difficulty] - aimPath.length * .08;
      if (value > bestValue){ bestValue = value; chosen = aim; exchange = hand === next; }
    }
  }
  if (exchange) [cur,next] = [next,cur];
  aim = chosen + bot.error * (Math.random()*2-1);
}

// ── 飘字 / 消除动画 ──
let toastT = 0;
function toast(text){
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), 1000);
}
function addFloat(r, c, text){
  floats.push({ x: cellX(r, c), y: cellY(r), text, t: 0 });
}
function addPop(r, c, color, fall, type){
  pops.push({
    x: cellX(r, c), y: cellY(r), color, t: 0, fall: !!fall, type,
    vx: fall ? (Math.random() - .5) * 120 : 0,
    vy: fall ? 40 + Math.random() * 80 : 0,
  });
}
function stepPops(dt){
  const s = dt / 1000;
  for (let i = pops.length - 1; i >= 0; i--){
    const p = pops[i];
    p.t += dt;
    if (p.fall){
      p.vy += 1500 * s;
      p.x += p.vx * s; p.y += p.vy * s;
      // 撞到边就弹回来，比直上直下的掉落有质感
      if (p.x < R){ p.x = R; p.vx = Math.abs(p.vx) * .7; }
      if (p.x > W - R){ p.x = W - R; p.vx = -Math.abs(p.vx) * .7; }
    }
    if (p.t > (p.fall ? 1100 : 260) || p.y > H + R) pops.splice(i, 1);
  }
  for (let i = floats.length - 1; i >= 0; i--){
    const f = floats[i];
    f.t += dt; f.y -= 34 * s;
    if (f.t > 900) floats.splice(i, 1);
  }
  if (pops.length || floats.length) needsDraw = true;
}

// 瞄准线走一遍，撞墙折回来，碰到泡泡或顶就停。只在角度变了时算，不是每帧。
function traceAim(){
  const a = clamp(aim, -Math.PI * 0.94, -Math.PI * 0.06);
  const pts = [{ x: W / 2, y: muzzleY() }];
  let x = W / 2, y = muzzleY();
  let vx = Math.cos(a), vy = Math.sin(a);
  const stepLen = R * .25, hitR2 = (R * 1.86) ** 2;
  let bounces = 0;
  for (let i = 0; i < 640; i++){
    x += vx * stepLen; y += vy * stepLen;
    if (x < R){ x = R; vx = -vx; pts.push({ x, y }); if (++bounces > 10) break; }
    else if (x > W - R){ x = W - R; vx = -vx; pts.push({ x, y }); if (++bounces > 10) break; }
    if (y <= R){ pts.push({ x, y }); break; }
    let hit = false;
    for (let r = 0; r < ROWS && !hit; r++)
      for (let c = 0; c < grid[r].length; c++){
        if (!grid[r][c]) continue;
        const dx = x - cellX(r, c), dy = y - cellY(r);
        if (dx * dx + dy * dy < hitR2){ hit = true; break; }
      }
    if (hit) break;
  }
  pts.push({ x, y });
  aimPath = pts;
}

// ── 画面 ──
function layout(){
  const wrap = $('boardWrap');
  const availW = wrap.clientWidth, availH = wrap.clientHeight;
  if (!availW || !availH) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  let r = availW / (COLS * 2);
  const needH = (rr) => rr + (DEAD_ROW + 0.6) * rr * SQ3 + rr * 4.0;
  if (needH(r) > availH) r *= availH / needH(r);
  const oldR = R;
  R = Math.max(1,Math.floor(r));
  if (shot){ shot.x *= R/oldR; shot.y *= R/oldR; }
  W = R * COLS * 2;
  H = Math.round(needH(R));
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bg.width = canvas.width; bg.height = canvas.height;
  bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  staticDirty = true; needsDraw = true;
  traceAim();
}

// 同一套玻璃球用于棋盘、手牌和预览。预绘高分辨率球面，飞行时只缩放贴图。
const marbleArt = new Map();
function marble(color){
  if (marbleArt.has(color)) return marbleArt.get(color);
  const tile = document.createElement('canvas');
  tile.width = tile.height = 160;
  const c = tile.getContext('2d');
  c.translate(80,80);
  const ink = mix(color,'#06082e',.68), light = mix(color,'#ffffff',.52);
  const disc = (r,paint) => {
    c.fillStyle = paint;
    c.beginPath(); c.arc(0,0,r,0,Math.PI*2); c.fill();
  };
  disc(79,'#071024');
  const rim = c.createLinearGradient(0,-76,0,76);
  rim.addColorStop(0,light); rim.addColorStop(.5,ink); rim.addColorStop(1,color);
  disc(76,rim);
  const body = c.createRadialGradient(-14,-23,4,0,0,74);
  body.addColorStop(0,mix(color,'#fff',.23));
  body.addColorStop(.46,color);
  body.addColorStop(.84,mix(color,'#200448',.52));
  body.addColorStop(1,ink);
  disc(72,body);
  // 透过球底的折射光和上缘反光分开画。
  c.save(); c.clip();
  const bounce = c.createRadialGradient(10,66,0,10,66,64);
  bounce.addColorStop(0,light); bounce.addColorStop(.32,color); bounce.addColorStop(1,'transparent');
  c.scale(1,.93); disc(80,bounce);
  c.restore();
  const gloss = c.createLinearGradient(0,-68,0,-3);
  gloss.addColorStop(0,'#ffffffdc'); gloss.addColorStop(.65,'#ffffff38'); gloss.addColorStop(1,'#ffffff00');
  c.fillStyle = gloss;
  c.beginPath(); c.ellipse(-6,-29,57,37,-.19,0,Math.PI*2); c.fill();
  c.fillStyle = '#fff';
  c.beginPath(); c.ellipse(-32,-43,18,9,-.62,0,Math.PI*2); c.fill();
  c.beginPath(); c.arc(-49,-23,5,0,Math.PI*2); c.fill();
  c.strokeStyle = '#ffffff9c'; c.lineWidth = 4; c.lineCap = 'round';
  c.beginPath(); c.arc(0,0,63,.63,1.19); c.stroke();
  marbleArt.set(color,tile);
  return tile;
}
function ball(c,x,y,color,scale=1,alpha=1){
  const radius = R*scale;
  c.save(); c.globalAlpha *= alpha;
  c.imageSmoothingQuality = "high";
  c.drawImage(marble(color),x-radius,y-radius,radius*2,radius*2);
  c.restore();
}

// 石头：灰麻面 + 几道裂纹，一眼看出打不动
function stoneBall(c, x, y, scale = 1, alpha = 1){
  const rr = R * scale;
  c.save();
  c.globalAlpha = alpha;
  const g = c.createRadialGradient(x - rr * .3, y - rr * .35, rr * .1, x, y, rr);
  g.addColorStop(0, '#9aa7bd'); g.addColorStop(.6, '#67738a'); g.addColorStop(1, '#3b4557');
  c.fillStyle = g;
  c.beginPath(); c.arc(x, y, rr * .94, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(20,26,38,.7)'; c.lineWidth = Math.max(1, rr * .08); c.stroke();
  c.strokeStyle = 'rgba(30,38,54,.55)'; c.lineWidth = Math.max(1, rr * .09);
  c.beginPath();
  c.moveTo(x - rr * .5, y - rr * .12); c.lineTo(x - rr * .06, y + rr * .16); c.lineTo(x + rr * .42, y - rr * .3);
  c.stroke();
  c.restore();
}

// 冰冻：底下那颗颜色透出来，外面罩一层带棱的冰壳；裂了一次的冰壳更薄
function iceBall(c, x, y, color, hp, scale = 1, alpha = 1){
  ball(c, x, y, color, scale, alpha * (hp >= 2 ? .5 : .75));
  const rr = R * scale;
  c.save();
  c.globalAlpha = alpha * (hp >= 2 ? .92 : .6);
  const g = c.createRadialGradient(x - rr * .3, y - rr * .4, rr * .1, x, y, rr);
  g.addColorStop(0, 'rgba(235,250,255,.85)');
  g.addColorStop(.6, 'rgba(150,215,240,.45)');
  g.addColorStop(1, 'rgba(90,150,190,.55)');
  c.fillStyle = g;
  c.beginPath(); c.arc(x, y, rr * .94, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(225,248,255,.9)'; c.lineWidth = Math.max(1, rr * .09); c.stroke();
  c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = Math.max(1, rr * .07);
  c.beginPath();
  if (hp >= 2){ c.moveTo(x - rr * .45, y - rr * .2); c.lineTo(x + rr * .1, y + rr * .45); }
  c.moveTo(x + rr * .12, y - rr * .5); c.lineTo(x - rr * .2, y + rr * .1); c.lineTo(x + rr * .45, y + rr * .35);
  c.stroke();
  c.restore();
}

// 目标物：一颗要救出去的星星
function goalBall(c, x, y, scale = 1, alpha = 1){
  const rr = R * scale;
  c.save();
  c.globalAlpha = alpha;
  const g = c.createRadialGradient(x - rr * .3, y - rr * .35, rr * .1, x, y, rr);
  g.addColorStop(0, '#fff6cc'); g.addColorStop(.6, '#facc15'); g.addColorStop(1, '#b45309');
  c.fillStyle = g;
  c.beginPath(); c.arc(x, y, rr * .94, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(120,70,10,.7)'; c.lineWidth = Math.max(1, rr * .08); c.stroke();
  c.fillStyle = '#7c4a03';
  c.beginPath();
  for (let i = 0; i < 10; i++){
    const a = -Math.PI / 2 + i * Math.PI / 5;
    const k = i % 2 ? rr * .26 : rr * .58;
    const px = x + Math.cos(a) * k, py = y + Math.sin(a) * k;
    i ? c.lineTo(px, py) : c.moveTo(px, py);
  }
  c.closePath(); c.fill();
  c.restore();
}

function drawCell(c, r, col, b, scale = 1, alpha = 1){
  const x = cellX(r, col), y = cellY(r);
  if (b.t === 's') stoneBall(c, x, y, scale, alpha);
  else if (b.t === 'i') iceBall(c, x, y, COLORS[b.c], b.hp, scale, alpha);
  else if (b.t === 'g') goalBall(c, x, y, scale, alpha);
  else ball(c, x, y, COLORS[b.c], scale, alpha);
}

// 原创三角龙幼崽。头盾包住脸颊，两侧短角托住发射球。
function drawDino(c,cx,cy,a,r=R){
  const look = Math.cos(a);
  c.save();
  c.translate(cx,cy+r*.81);
  c.scale(r*.026,r*.026);
  c.lineJoin = c.lineCap = 'round';
  const outline = '#08243d';
  function paint(path,fill,line=outline,width=4){
    if (fill){ c.fillStyle=fill; c.fill(path); }
    if (line){ c.strokeStyle=line; c.lineWidth=width; c.stroke(path); }
  }
  function shape(d,...style){ paint(new Path2D(d),...style); }
  function oval(x,y,w,h,...style){
    const p=new Path2D();
    p.ellipse(x,y,w,h,0,0,Math.PI*2); paint(p,...style);
  }
  const jade=c.createLinearGradient(0,8,0,91);
  jade.addColorStop(0,'#adff80'); jade.addColorStop(.5,'#30e79a'); jade.addColorStop(1,'#00978c');
  const cream='#fff1b3';
  oval(-4,95,57,6,'#030a18',null);
  shape('M-18 91 Q-66 98 -78 60 Q-64 72 -49 63 L-20 64Z','#10ba95');
  shape('M-65 67 L-59 54 L-48 65 L-44 49 L-30 68Z','#ff9646');
  oval(0,72,36,26,jade);
  oval(0,79,22,17,cream,null);
  for (const side of [-1,1]){
    c.save(); c.scale(side,1);
    oval(29,89,16,11,'#14ba92');
    oval(35,91,5,4,cream,null);
    oval(25,91,4,4,cream,null);
    c.restore();
  }
  c.save();
  c.translate(look*5,0); c.rotate(look*.065);
  shape('M0 19 Q-29 -6 -43 9 Q-55 11 -52 25 Q-71 38 -52 52 Q-52 73 -22 65 H22 Q52 73 52 52 Q71 38 52 25 Q55 11 43 9 Q29 -6 0 19Z','#087d89');
  for (const side of [-1,1]){
    c.save(); c.scale(side,1);
    shape('M27 22 Q34 5 43 0 Q48 16 41 30Z','#ffbf43',outline,3);
    shape('M39 33 Q51 26 54 35 Q52 42 41 43Z','#4ffac3',null);
    c.restore();
  }
  shape('M-43 47 C-46 20 -20 10 0 14 C20 10 46 20 43 47 Q48 72 0 74 Q-48 72 -43 47Z',jade);
  for (const side of [-1,1]){
    const x=side*21;
    oval(x,38,13,16,'#fff',outline,2.6);
    oval(x+look*4,36,8.8,12,'#112341',null);
    oval(x+look*4-3,31,3.8,4,'#fff',null);
    oval(x+look*4+3,41,1.8,2,'#7ceaff',null);
    oval(side*34,54,6,3.5,'#ff947a',null);
  }
  oval(0,60,28,15,cream,outline,2.5);
  for (const side of [-1,1]) oval(side*8,53,2,2.6,'#8d5a35',null);
  shape('M-14 60 Q0 65 14 60 Q1 82 -14 60Z','#9b284b',outline,2.4);
  shape('M-6 67 Q0 63 6 67 Q0 72 -6 67Z','#ff8390',null);
  c.restore();
  for (const side of [-1,1]){
    c.save(); c.scale(side,1);
    oval(31,73,11,9,'#48e9a5',outline,3);
    c.restore();
  }
  c.restore();
}

function drawStatic(){
  bgCtx.clearRect(0, 0, W, H);
  const near = DEAD_ROW - topRow();
  const hot = near <= 2;
  const dy = cellY(DEAD_ROW) - R * .9;
  bgCtx.save();
  bgCtx.strokeStyle = hot ? 'rgba(244,63,94,.85)' : 'rgba(244,63,94,.34)';
  bgCtx.lineWidth = hot ? 2.5 : 1.5;
  bgCtx.setLineDash([6, 6]);
  bgCtx.beginPath(); bgCtx.moveTo(0, dy); bgCtx.lineTo(W, dy); bgCtx.stroke();
  if (hot){
    const grd = bgCtx.createLinearGradient(0, dy - R * 2.2, 0, dy);
    grd.addColorStop(0, 'rgba(244,63,94,0)');
    grd.addColorStop(1, 'rgba(244,63,94,.16)');
    bgCtx.fillStyle = grd;
    bgCtx.fillRect(0, dy - R * 2.2, W, R * 2.2);
  }
  bgCtx.restore();
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < colsIn(r); c++)
      if (grid[r][c]) drawCell(bgCtx, r, c, grid[r][c]);
  staticDirty = false;
}

// 手里/下一颗的画法：道具有自己的样子
function handBall(c, x, y, item, rr){
  const keep = R; R = rr;
  if (item && item.power) powerBall(c, x, y, item.power, 1);
  else ball(c, x, y, COLORS[item && item.c >= 0 ? item.c : 0]);
  R = keep;
}
function powerBall(c, x, y, kind, scale = 1){
  const rr = R * scale;
  const tint = kind === 'bomb' ? '#f97316' : kind === 'laser' ? '#38bdf8' : '#e879f9';
  ball(c, x, y, tint, scale);
  c.save();
  c.translate(x, y);
  c.strokeStyle = '#fff'; c.fillStyle = '#fff';
  c.lineWidth = Math.max(1.5, rr * .12);
  c.lineCap = 'round'; c.lineJoin = 'round';
  if (kind === 'bomb'){
    c.beginPath(); c.arc(0, rr * .1, rr * .36, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.moveTo(rr * .2, -rr * .26); c.quadraticCurveTo(rr * .55, -rr * .6, rr * .3, -rr * .72); c.stroke();
  } else if (kind === 'laser'){
    c.beginPath(); c.moveTo(0, -rr * .55); c.lineTo(0, rr * .55); c.stroke();
    c.beginPath(); c.moveTo(-rr * .28, -rr * .2); c.lineTo(0, -rr * .55); c.lineTo(rr * .28, -rr * .2); c.stroke();
  } else {
    for (let i = 0; i < 3; i++){
      c.globalAlpha = .55 + i * .15;
      c.beginPath(); c.arc(0, rr * .35, rr * (.28 + i * .17), Math.PI * 1.08, Math.PI * 1.92); c.stroke();
    }
  }
  c.restore();
}

function draw(){
  if (!W || !H) return;
  ctx.clearRect(0, 0, W, H);
  if (staticDirty) drawStatic();
  ctx.drawImage(bg, 0, 0, W, H);

  for (const p of pops){
    const a = p.fall ? Math.max(0, 1 - p.t / 1100) : Math.max(0, 1 - p.t / 260);
    const sc = p.fall ? 1 : 1 + (p.t / 260) * .5;
    const keep = R;
    ctx.save(); ctx.globalAlpha = a;
    if (p.type === 's') stoneBall(ctx, p.x, p.y, sc, 1);
    else if (p.type === 'g') goalBall(ctx, p.x, p.y, sc, 1);
    else ball(ctx, p.x, p.y, p.color, sc, 1);
    ctx.restore();
    R = keep;
  }

  for (const f of floats){
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - f.t / 900);
    ctx.fillStyle = '#facc15';
    ctx.font = `600 ${Math.round(R * .78)}px "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(f.text, f.x, f.y);
    ctx.restore();
  }

  if (!over && !shot && started && aimPath.length > 1){
    ctx.save();
    ctx.strokeStyle = 'rgba(190,220,255,.32)';
    ctx.lineWidth = 2; ctx.setLineDash([5, 8]);
    ctx.beginPath();
    ctx.moveTo(aimPath[0].x, aimPath[0].y);
    for (let i = 1; i < aimPath.length; i++) ctx.lineTo(aimPath[i].x, aimPath[i].y);
    ctx.stroke(); ctx.setLineDash([]);
    const e = aimPath[aimPath.length - 1];
    ctx.globalAlpha = .5;
    ctx.strokeStyle = cur.power ? '#e879f9' : COLORS[cur.c];
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(e.x, e.y, R * .9, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  if (shot){
    if (shot.power === 'laser'){
      ctx.save();
      ctx.strokeStyle = 'rgba(120,210,255,.75)';
      ctx.lineWidth = R * .5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(shot.x, shot.y); ctx.lineTo(shot.x - shot.vx * .05, shot.y - shot.vy * .05);
      ctx.stroke(); ctx.restore();
    }
    if (shot.power) powerBall(ctx, shot.x, shot.y, shot.power);
    else ball(ctx, shot.x, shot.y, COLORS[shot.c]);
  }

  if (!over){
    drawDino(ctx, W / 2, muzzleY(), clamp(aim, -Math.PI * 0.94, -Math.PI * 0.06));
    if (!shot) handBall(ctx, W / 2, muzzleY(), cur, R);
    const n = nextSpot();
    ctx.save();
    ctx.globalAlpha = .9;
    ctx.strokeStyle = 'rgba(150,180,230,.30)';
    ctx.lineWidth = 1.5; ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 1.35, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    handBall(ctx, n.x, n.y, next, n.r);
  }
}

function nextSpot(){ return { x: W / 2 + R * 2.6, y: muzzleY() + R * 2.1, r: R * .62 }; }

function mix(a, b, t){
  const A = hex(a), B = hex(b);
  return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(',')})`;
}
function hex(h){
  return h.length === 4 ? h.slice(1).split('').map(x => parseInt(x + x, 16))
                        : [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
}
function topRow(){
  for (let r = ROWS - 1; r >= 0; r--)
    for (let c = 0; c < colsIn(r); c++) if (grid[r][c]) return r;
  return 0;
}

// ── HUD / 选关 ──
function syncHud(){
  $('score').textContent = score.toLocaleString();
  const lvCell = $('lvCell'), goalCell = $('goalCell'), shotsCell = $('shotsCell');
  if (MODE === 'arcade'){
    // 竞技模式看的是：最高分、离底线还有几行、连击
    lvCell.querySelector('span').textContent = '最高';
    $('lvName').textContent = best.toLocaleString();
    goalCell.querySelector('span').textContent = '连击';
    $('goal').textContent = combo > 0 ? `×${Math.min(5, combo)}` : '—';
    shotsCell.querySelector('span').textContent = '离底线';
    const left = Math.max(0, DEAD_ROW - topRow());
    $('shots').textContent = left;
    shotsCell.classList.toggle('warn', left <= 2);
  } else {
    lvCell.querySelector('span').textContent = bots[difficulty].name + '机器人';
    $('lvName').textContent = botScore;
    goalCell.querySelector('span').textContent = '回合';
    $('goal').textContent = Math.min(ROUNDS,Math.floor((fired - (shot ? 1 : 0))/2)+1) + '/' + ROUNDS;
    shotsCell.querySelector('span').textContent = '出手';
    $('shots').textContent = botTurn ? '对手' : '你';
    shotsCell.classList.remove('warn');
  }
  const duel = MODE === 'duel';
  $('score').previousElementSibling.textContent = duel ? '你' : '得分';
  $('fireBtn').textContent = duel && botTurn ? '对手出手中' : '发射';
  $('fireBtn').disabled = $('swapBtn').disabled = !!shot || botTurn || menu || over;
  $('hint').textContent = duel ? '轮流发射 · 消除每颗 10 分 · 掉落每颗 25 分' : '拖动瞄准，松手发射 · 一次消除 5 颗可获得道具';
  if (duel) $('powerBar').replaceChildren();
  else renderPowers();
  drawNextMini();
}

function renderPowers(){
  const bar = $('powerBar');
  bar.innerHTML = '';
  for (let i = 0; i < 3; i++){
    const b = document.createElement('button');
    b.className = 'pw' + (powers[i] ? ' has' : '');
    b.disabled = !powers[i];
    b.setAttribute('aria-label', powers[i] ? '使用道具' : '空道具位');
    if (powers[i]){
      const cv = document.createElement('canvas');
      const d = 34, dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = d * dpr; cv.height = d * dpr;
      cv.style.width = cv.style.height = d + 'px';
      const c = cv.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const keep = R; R = d * .44;
      powerBall(c, d / 2, d / 2, powers[i]);
      R = keep;
      b.appendChild(cv);
      b.addEventListener('click', () => armPower(i));
    }
    bar.appendChild(b);
  }
}

function drawNextMini(){
  const cv = $('nextCv'), c = cv.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h || !next) return;
  cv.width = w * dpr; cv.height = h * dpr;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  handBall(c, w / 2, h / 2, next, Math.min(w, h) * .42);
}

function tick(now){
  rafId = requestAnimationFrame(tick);
  const dt = Math.min(now - lastT, 60);
  lastT = now;
  if (menu || document.hidden) return;
  if (!over && botTurn && !shot && (botWait -= dt) <= 0) fire(true);
  if (over){ if (needsDraw){ draw(); needsDraw = false; } return; }
  if (shot) step(dt);
  if (pops.length || floats.length) stepPops(dt);
  if (needsDraw || shot || pops.length || floats.length){ draw(); needsDraw = false; }
}

// ── 输入：拖着瞄，松手发 ──
function bindAim(){
  const point = (e) => {
    const t = e.touches ? e.touches[0] : e;
    const box = canvas.getBoundingClientRect();
    return { x: t.clientX - box.left, y: t.clientY - box.top };
  };
  const setAim = (p) => {
    const dx = p.x - W / 2, dy = p.y - muzzleY();
    if (dy > -R * .4) return;
    aim = Math.atan2(dy, dx);
    traceAim(); needsDraw = true;
  };
  const start = (e) => {
    if (menu || botTurn || over || shot || !started) return;
    const p = point(e), n = nextSpot();
    if (Math.hypot(p.x - n.x, p.y - n.y) < n.r * 1.9){ swap(); return; }
    aiming = true; setAim(p);
  };
  const move = (e) => { if (!aiming) return; setAim(point(e)); };
  const end = () => { if (!aiming) return; aiming = false; fire(); };

  canvas.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    start(e);
  });
  canvas.addEventListener('pointermove', e => { if (e.isPrimary) move(e); });
  canvas.addEventListener('pointerup', e => { if (e.isPrimary) end(); });
  canvas.addEventListener('pointercancel', () => { aiming = false; });

  window.addEventListener('keydown', (e) => {
    if (menu || over || botTurn || !started || shot) return;
    if (e.code === 'ArrowLeft'){ aim -= .06; needsDraw = true; }
    if (e.code === 'ArrowRight'){ aim += .06; needsDraw = true; }
    if (e.code === 'Space'){ e.preventDefault(); fire(); }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'ArrowDown'){ e.preventDefault(); swap(); }
    if (e.code === 'KeyR') restart();
    if (e.code === 'Digit1') armPower(0);
    if (e.code === 'Digit2') armPower(1);
    if (e.code === 'Digit3') armPower(2);
    aim = clamp(aim, -Math.PI * 0.94, -Math.PI * 0.06);
    traceAim();
  });
}

// ── 音效 ──
let actx = null, muted = false;

// new AudioContext() 要起音频线程，实测 240ms。懒到「第一次出声时」才建，
// 那一下就是肉眼可见的卡顿，所以挪到加载后的空闲期建好，手势里只做 resume()。
function primeAudio(){
  if (actx) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    actx = new AC({ latencyHint: 'interactive' });
  } catch { /* 不给就算了 */ }
}
if (window.requestIdleCallback) requestIdleCallback(primeAudio, { timeout: 2500 });
else setTimeout(primeAudio, 700);

function unlockAudio(){
  try {
    primeAudio();
    if (actx && actx.state === 'suspended') actx.resume();
  } catch { /* 不给就算了 */ }
}
for (const ev of ['pointerdown', 'touchstart', 'keydown']){
  window.addEventListener(ev, unlockAudio, { passive: true });
}

const SPECS = {
  shoot: { f: 520, to: 700,  d: .05, v: .024, type: 'sine' },
  swap:  { f: 400, to: 560,  d: .06, v: .026, type: 'triangle' },
  stick: { f: 300, to: 240,  d: .05, v: .022, type: 'triangle' },
  pop:   { f: 620, to: 900,  d: .12, v: .04,  type: 'sine' },
  big:   { f: 520, to: 1180, d: .26, v: .055, type: 'triangle' },
  boom:  { f: 220, to: 70,   d: .32, v: .07,  type: 'triangle' },
  power: { f: 760, to: 1500, d: .18, v: .05,  type: 'square' },
  grant: { f: 880, to: 1320, d: .16, v: .045, type: 'sine' },
  win:   { f: 560, to: 1120, d: .34, v: .055, type: 'sine' },
  over:  { f: 280, to: 62,   d: .55, v: .06,  type: 'triangle' },
};
function sfx(k){
  if (muted) return;
  const s = SPECS[k]; if (!s) return;
  try {
    unlockAudio();
    if (!actx || actx.state === 'closed') return;
    const t = actx.currentTime;
    const o = actx.createOscillator(), g = actx.createGain();
    o.connect(g); g.connect(actx.destination);
    o.type = s.type;
    o.frequency.setValueAtTime(s.f, t);
    o.frequency.exponentialRampToValueAtTime(s.to, t + s.d);
    g.gain.setValueAtTime(s.v, t);
    g.gain.exponentialRampToValueAtTime(.0001, t + s.d);
    o.start(t); o.stop(t + s.d + .02);
  } catch { /* 没声音就算了 */ }
}

// ── 启动 ──
function selectBot(i){
  selected = i;
  document.querySelectorAll('[data-bot]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.bot === i)));
  $('botInfo').textContent = bots[i].tip + '。同盘轮流，各 12 发，分高者胜。';
}
function lobby(){
  menu = true; aiming = false;
  $('resumeBtn').hidden = !started || over;
  $('startBest').textContent = best.toLocaleString();
  $('lobby').hidden = false; $('result').hidden = true;
  $('overlay').classList.add('show');
  $('overlay').scrollTop = 0;
  selectBot(selected);
}
function restart(){
  selected = difficulty;
  begin(MODE === 'duel');
}
function init(){
  try {
    muted = localStorage.getItem('bubble.muted.v1') === '1';
    best = +localStorage.getItem(BEST_KEY) || 0;
  } catch { /* 忽略 */ }

  for (let r = 0; r < ROWS; r++) grid.push(new Array(colsIn(r)).fill(null));
  layout();
  const logo = $('mascot').getContext('2d');
  logo.scale(2,2);
  logo.imageSmoothingQuality = "high";
  drawDino(logo,90,23,-Math.PI/2,22);
  for (const [i,x,y,size] of [[0,34,26,13],[2,149,37,15],[3,135,14,8],[1,90,23,22]])
    logo.drawImage(marble(COLORS[i]),x-size,y-size,size*2,size*2);
  bindAim();
  syncMute();

  $('startBtn').onclick = () => begin();
  $('vsBtn').onclick = () => begin(true);
  document.querySelectorAll('[data-bot]').forEach(b => b.onclick = () => selectBot(+b.dataset.bot));
  $('modeBtn').onclick = $('pickBtn').onclick = lobby;
  $('restartBtn').onclick = () => { if (started && !menu) restart(); };
  $('againBtn').onclick = restart;
  $('resumeBtn').onclick = () => {
    menu = false; $('overlay').classList.remove('show');
    layout(); syncHud(); lastT = performance.now();
  };
  $('fireBtn').onclick = () => fire();
  $('swapBtn').onclick = swap;
  $('muteBtn').addEventListener('click', () => {
    muted = !muted;
    try { localStorage.setItem('bubble.muted.v1', muted ? '1' : '0'); } catch { /* 忽略 */ }
    syncMute();
  });

  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', () => { setTimeout(layout, 120); setTimeout(layout, 450); });
  if (window.ResizeObserver) new ResizeObserver(layout).observe($('boardWrap'));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(layout);

  lv = { name:'竞技', colors:3, shots:Infinity, push:ARC_PUSH0, goal:'arcade', stone:0, ice:0 };
  lobby();
  syncHud();
}
function syncMute(){
  $('muteBtn').classList.toggle('muted', muted);
  $('muteBtn').setAttribute('aria-label', muted ? '音效已关' : '音效已开');
}

window.__bubble = {
  get grid(){ return grid; },
  get state(){ return {MODE,best,wave,score,botScore,botTurn,difficulty,menu,fired,combo,over,won,started,R,W,H,cur,next,shot:!!shot}; },
  fire, swap, armPower,
  get lv(){ return lv; }, set fired(v){ fired = v; }, grantPower, dropFloating, checkEnd,
  land: () => land(), pushDown,
  setAim: (a) => { aim = a; traceAim(); needsDraw = true; },
  give: (p) => { powers.push(p); syncHud(); },
  colsIn, neighbours, cellX, cellY, muzzleY, sameGroup, COLORS, DEAD_ROW, ROWS, COLS,
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

})();

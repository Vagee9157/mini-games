/* 泡泡龙 · 单人积分与双盘对战 */
(() => {
'use strict';

const COLS = 12;            // 偶数行的列数，奇数行少一列（往右错半格）
const ROWS = 13;           // 逻辑总行数
const DEAD_ROW = 10;       // 压到这行就输
const SPEED = 1050;        // 泡泡飞行速度 px/秒
const SQ3 = Math.sqrt(3);

// 球心、肩部、透光边缘、外轮廓
const glass = [
  ['#226471','#43bfd8','#80ffff','#4599ae'],
  ['#eb6720','#ffa43f','#ffff75','#db9b32'],
  ['#8a180e','#d13420','#ff9077','#9e2415'],
  ['#770d62','#bc15af','#ff6bff','#9c179b'],
  ['#236610','#54be2a','#9dff75','#41922b'],
  ['#100694','#2727eb','#89caff','#2331eb']
];
const COLORS = glass.map(row => row[1]);
const TURN_MS = 15000;
let timeLeft = TURN_MS, lastClock = -1, keyboardAim = false;

const BEST_KEY = 'bubble.best.v2';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

const isPop  = (b) => !!b && b.t === 'n';          // 能参与同色消除的
const isHard = (b) => !!b && (b.t === 's' || b.t === 'g');

// ── 状态 ──

let R = 24, W = 0, H = 0;
let MODE = 'arcade', lv = null;

const bots = [
  { name:'新手', samples:9, spread:.72, error:.095, tip:'只打直线，偶尔瞄偏' },
  { name:'进阶', samples:23, spread:1.04, error:.065, tip:'会换球，能借墙反弹' },
  { name:'高手', samples:91, spread:1.35, error:0, tip:'会计算整串掉落的得分' }
];
let selected = 1, difficulty = 1, botWait = 0, planned = false;
let menu = true;
let best = 0, wave = 0;             // 竞技模式：历史最高分 / 已经压下来几行
let aiming = false, combo = 0, rescued = 0;
let powers = [];
let over = false, won = false, started = false;
let rafId = 0, lastT = 0;
const canvas = $('board');
function resetField(side){
  Object.assign(side, {
    grid: [], cur:null, next:null, shot:null, aim:-Math.PI/2, aimPath:[],
    score:0, fired:0, sent:0, incoming:0, pops:[], floats:[],
    staticDirty:true, needsDraw:true
  });
  return side;
}
function makeField(surface){
  const bg = document.createElement('canvas');
  return resetField({surface,ctx:surface.getContext('2d'),bg,bgCtx:bg.getContext('2d')});
}
const player = makeField(canvas), cpu = makeField($('cpuBoard'));
// 两块盘共用碰撞、消除、绘制逻辑。每次只同步推进一个盘，外部输入始终操作玩家盘。
let field = player;
function onField(side, run){
  const previous = field;
  field = side;
  try { return run(); } finally { field = previous; }
}

function muzzleY(){ return H * 955 / 1050; }

// ── 网格坐标（沿用原来那套，已经验过是精确贴合的）──
const colsIn = (r) => r % 2 ? COLS - 1 : COLS;
function cellX(r, c){ return R + c * R * 2 + (r % 2 ? R : 0); }
function cellY(r){ return R + r * R * SQ3; }

// 交错网格的邻接关系固定，连消和试算共用。
const adjacency = Array.from({length:ROWS}, (_,r) =>
  Array.from({length:colsIn(r)}, (_,c) => buildNeighbours(r,c)));
function neighbours(r,c){ return adjacency[r][c]; }
function buildNeighbours(r, c){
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
  const f = field.fired;
  lv.colors = f < 25 ? 4 : f < 70 ? 5 : 6;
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
  resetField(player); resetField(cpu);
  planned = false; botWait = 2400;
  keyboardAim = aiming = false;
  document.querySelector('.arena').classList.toggle('duel',duel);
  menu = false; timeLeft = TURN_MS; lastClock = -1;
  $('toast').classList.remove('show');
  lv = { name:'竞技', colors:3, shots:Infinity, push:ARC_PUSH0, goal:'arcade', stone:0, ice:0 };
  for (let r = 0; r < ROWS; r++) field.grid.push(new Array(colsIn(r)).fill(null));
  combo = 0; rescued = 0; wave = 0;
  powers = [];
  over = false; won = false; started = true;

  if (duel){
    lv.colors = 6; lv.push = 0;
    fillDuel();
  } else {
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < colsIn(r); c++)
        field.grid[r][c] = { t:'n', c: (Math.random() * 4) | 0 };
  }
  field.cur = { c: pickColor() }; field.next = { c: pickColor() };
  if (duel){
    cpu.grid = player.grid.map(row => row.map(b => b && {...b}));
    cpu.cur = {...player.cur}; cpu.next = {...player.next};
  }
  $('overlay').classList.remove('show');
  layout();
  field.staticDirty = true; field.needsDraw = true;
  if (!duel) arcadeTune();
  traceAim(); syncHud();
  lastT = performance.now();
  if (!rafId) rafId = requestAnimationFrame(tick);
}

// 只发盘面上还有的颜色，免得给一颗根本凑不出三连的死球
function pickColor(){
  const live = new Set();
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < colsIn(r); c++){
    const b = field.grid[r][c];
    if (b && (b.t === 'n' || b.t === 'i')) live.add(b.c);
  }
  const pool = live.size ? [...live] : Array.from({ length: lv.colors }, (_, i) => i);
  return pool[(Math.random() * pool.length) | 0];
}

// ── 发射 ──
function fire(){
  if (menu) return;
  if (over || field.shot || !started) return;
  const a = clamp(field.aim, -Math.PI * 0.94, -Math.PI * 0.06);
  if (field === player) keyboardAim = aiming = false;
  field.shot = { x: W / 2, y: muzzleY(), vx: Math.cos(a) * SPEED, vy: Math.sin(a) * SPEED,
           c: field.cur.c, power: field.cur.power || null };
  field.cur = field.next; field.next = { c: pickColor() };
  field.fired++;
  sfx(field.shot.power ? 'power' : 'shoot');
  syncHud();
  field.needsDraw = true;
}

function swap(){
  if (menu) return;
  if (over || field.shot || !started) return;
  const t = field.cur; field.cur = field.next; field.next = t;
  traceAim(); sfx('swap'); syncHud(); field.needsDraw = true;
}

// 点道具栏：把道具装到手上（原来手里那颗退回去当下一颗）
function armPower(i){
  if (menu || MODE === 'duel') return;
  if (over || field.shot || !started) return;
  const p = powers[i];
  if (!p) return;
  powers.splice(i, 1);
  if (!field.cur.power) field.next = field.cur;
  field.cur = { c: -1, power: p };
  traceAim(); sfx('swap'); syncHud(); field.needsDraw = true;
}

function grantPower(){
  if (powers.length >= 3) return;
  const pool = ['bomb', 'rainbow', 'laser'];
  powers.push(pool[(Math.random() * pool.length) | 0]);
  sfx('grant');
  syncHud();
}

function step(dt){
  if (!field.shot) return;
  // 瞄准线和实际飞行使用相同步长，避免不同帧率下反弹位置偏移。
  const stride = R * .25;
  field.shot.travel = (field.shot.travel || 0) + SPEED * dt / 1000;
  while (field.shot && field.shot.travel >= stride){
    field.shot.travel -= stride;
    substep(stride / SPEED);
  }
  field.needsDraw = true;
}

function substep(s){
  field.shot.x += field.shot.vx * s;
  field.shot.y += field.shot.vy * s;

  if (field.shot.x < R){ field.shot.x = R; field.shot.vx = Math.abs(field.shot.vx); }
  if (field.shot.x > W - R){ field.shot.x = W - R; field.shot.vx = -Math.abs(field.shot.vx); }

  // 激光：不落地，一路穿过去，碰到什么消什么
  if (field.shot.power === 'laser'){
    const rr = (R * 1.55) ** 2;
    let hit = 0;
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < colsIn(r); c++){
        if (!field.grid[r][c]) continue;
        const dx = field.shot.x - cellX(r, c), dy = field.shot.y - cellY(r);
        if (dx * dx + dy * dy < rr){ killCell(r, c); hit++; }
      }
    if (hit){ field.score += hit * 15; field.staticDirty = true; }
    if (field.shot.y <= R){ field.shot = null; afterShot(hit, 0); }
    return;
  }

  if (field.shot.y <= R || hitsGrid(field.shot.x,field.shot.y)) land();
}

// 瞄准和飞行共用碰撞检测，只查距离小于碰撞半径的行列。
function hitsGrid(x,y){
  const radius = R * 1.86, rowHeight = R * SQ3;
  const first = Math.max(0,Math.ceil((y - radius - R) / rowHeight));
  const last = Math.min(ROWS-1,Math.floor((y + radius - R) / rowHeight));
  for (let r=first; r<=last; r++){
    const offset = x - cellX(r,0);
    const left = Math.max(0,Math.ceil((offset-radius)/(2*R)));
    const right = Math.min(field.grid[r].length-1,Math.floor((offset+radius)/(2*R)));
    for (let col=left; col<=right; col++){
      if (!field.grid[r][col]) continue;
      const dx=x-cellX(r,col), dy=y-cellY(r);
      if (dx*dx+dy*dy < radius*radius) return true;
    }
  }
  return false;
}

function killCell(r, c, fall){
  const b = field.grid[r][c];
  if (!b) return;
  addPop(r, c, colorOf(b), fall, b.t);
  if (b.t === 'g'){ rescued++; field.score += 300; addFloat(r, c, '救出!'); }
  field.grid[r][c] = null;
}
const colorOf = (b) => b.t === 'w' ? '#ffffff' : b.t === 's' ? '#8a97ad' : b.t === 'g' ? '#facc15' : COLORS[b.c];

// 落到最近的空格（必须挨着已有泡泡或在第一行，不然会浮着）
function landingSpots(){
  const spots = [];
  for (let r=0; r<ROWS; r++){
    for (let c=0; c<field.grid[r].length; c++){
      if (field.grid[r][c]) continue;
      if (r && !neighbours(r,c).some(([nr,nc])=>field.grid[nr][nc])) continue;
      spots.push({r,c,x:cellX(r,c),y:cellY(r)});
    }
  }
  return spots;
}
function landing(x,y,spots=landingSpots()){
  let closest = {r:-1,c:-1}, distance = Infinity;
  for (const spot of spots){
    const dx = spot.x-x, dy = spot.y-y;
    const d = dx*dx+dy*dy;
    if (d < distance){ closest = spot; distance = d; }
  }
  return closest;
}
// 只染落点的直接邻格。试算时保留原球，结束后恢复。
function colorContacts(r,c,color){
  const changed = [];
  for (const [y,x] of neighbours(r,c)){
    const ball = field.grid[y][x];
    if (ball?.t !== 'w') continue;
    changed.push([y,x,ball]);
    field.grid[y][x] = {t:'n',c:color};
  }
  return changed;
}

function land(){
  const b = landing(field.shot.x, field.shot.y);
  const sh = field.shot;
  field.shot = null;
  if (b.r < 0){ afterShot(0, 0); return; }

  // 炸弹：不留在盘上，直接把周围两圈端掉
  if (sh.power === 'bomb'){
    let n = 0;
    for (const [r, c] of ring(b.r, b.c, 2)) if (field.grid[r][c]){ killCell(r, c); n++; }
    field.score += n * 20;
    field.staticDirty = true;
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
      const nb = field.grid[nr][nc];
      if (nb && nb.t === 'n') cnt[nb.c] = (cnt[nb.c] || 0) + 1;
    }
    const keys = Object.keys(cnt);
    color = keys.length ? +keys.sort((x, y) => cnt[y] - cnt[x])[0] : pickColor();
  }

  field.grid[b.r][b.c] = { t:'n', c: color };
  field.staticDirty = true;

  if (MODE === 'duel') colorContacts(b.r,b.c,color);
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
      const b = field.grid[nr][nc];
      if (!b || b.t !== 'i') continue;
      b.hp--;
      if (b.hp <= 0) field.grid[nr][nc] = { t:'n', c: b.c };
      field.staticDirty = true;
    }
}

// 一杆打完的结算：连击、计分、压行、胜负
function afterShot(popped, loose){
  if (field === player) timeLeft = TURN_MS;
  if (MODE === 'duel') return endTurn(popped, loose);
  if (popped > 0){
    combo++;
    const mul = Math.min(5, combo);
    const gain = (popped * 10 + loose * 25) * mul;
    field.score += gain;
    if (popped >= 5) grantPower();
    if (combo >= 2) toast(`${combo} 连击 ×${mul}`);
    else if (loose >= 3) toast(`掉了 ${loose} 颗！`);
  } else {
    combo = 0;
  }
  arcadeTune();
  if (lv.push && field.fired % lv.push === 0) pushDown();
  checkEnd();
  traceAim(); syncHud();
}

// 同色连通块（只算普通泡，石头/冰/目标不参与）
function sameGroup(r0, c0){
  const base = field.grid[r0][c0];
  if (!isPop(base)) return [];
  const seen = new Set([r0 + ',' + c0]);
  const out = [[r0, c0]], q = [[r0, c0]];
  while (q.length){
    const [r, c] = q.pop();
    for (const [nr, nc] of neighbours(r, c)){
      const k = nr + ',' + nc;
      const nb = field.grid[nr][nc];
      if (seen.has(k) || !isPop(nb) || nb.c !== base.c) continue;
      seen.add(k); out.push([nr, nc]); q.push([nr, nc]);
    }
  }
  return out;
}

// 从顶行灌一遍，灌不到的就是悬空的，整串掉下来
function dropFloating(countOnly = false){
  const safe = new Set(), q = [];
  for (let c = 0; c < colsIn(0); c++) if (field.grid[0][c]){ safe.add('0,' + c); q.push([0, c]); }
  while (q.length){
    const [r, c] = q.pop();
    for (const [nr, nc] of neighbours(r, c)){
      const k = nr + ',' + nc;
      if (safe.has(k) || !field.grid[nr][nc]) continue;
      safe.add(k); q.push([nr, nc]);
    }
  }
  let n = 0;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < colsIn(r); c++)
      if (field.grid[r][c] && !safe.has(r + ',' + c)){ // 白球也会掉落，但不计入反击。
        if (field.grid[r][c].t !== 'w') n++;
        if (!countOnly) killCell(r,c,true); }
  if (n && !countOnly) field.staticDirty = true;
  return n;
}

// 整体往下压一行。
// 奇偶行列数不一样（8 / 7），下移时最右那颗装不下会被丢掉，
// 原本挂在它下面的可能就断了 —— 所以压完必须再跑一次悬空检查。
function pushDown(){
  const times = MODE === 'arcade' ? (lv.pushRows || 1) : 1;
  for (let i = 0; i < times; i++) pushOneRow();
  dropFloating();
  field.staticDirty = true;
  toast(times > 1 ? `压下来 ${times} 行！` : '压下来一行');
}

function pushOneRow(){
  for (let r = ROWS - 1; r > 0; r--){
    const src = field.grid[r - 1], dst = field.grid[r];
    for (let c = 0; c < dst.length; c++) dst[c] = c < src.length ? src[c] : null;
  }
  field.grid[0] = new Array(colsIn(0)).fill(null);
  for (let c = 0; c < colsIn(0); c++) field.grid[0][c] = arcadeCell();
  wave++;
}

// ── 胜负 ──
function checkEnd(){
  if (over) return;
  let anyPop = false, deep = false;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < colsIn(r); c++){
      const b = field.grid[r][c];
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
  field.score += 500;
  toast('全清 +500');
  for (let r = 0; r < 2; r++)
    for (let c = 0; c < colsIn(r); c++) field.grid[r][c] = arcadeCell();
  field.staticDirty = true; field.needsDraw = true;
  syncHud();
}

function finish(win, why){
  over = true; won = win; aiming = false;
  const duel = MODE === 'duel';
  if (!duel && field.score > best){
    best = field.score;
    try { localStorage.setItem(BEST_KEY, String(best)); } catch {}
  }
  $('verdict').textContent = !duel ? '本局结束' : win ? '你赢了！' : '机器人获胜';
  $('reason').textContent = why;
  $('endScore').textContent = player.score.toLocaleString();
  $('otherScore').textContent = (duel ? cpu.score : best).toLocaleString();
  $('otherLabel').textContent = duel ? bots[difficulty].name + '机器人' : '个人最高';
  $('lobby').hidden = true; $('result').hidden = false;
  $('overlay').classList.add('show');
  sfx(win ? 'win' : 'over');
  syncHud(); field.needsDraw = true;
}

function fillDuel(){
  for (let r = 0; r < ROWS; r++)
    field.grid[r] = Array.from({length:colsIn(r)}, () => r < 4 ? {t:'n',c:Math.floor(Math.random()*6)} : null);
  field.grid[4][10] = {t:"n",c:Math.floor(Math.random()*6)};
  field.staticDirty = true;
}

// 对方有球在空中时，攻击等待落点结算，避免半途改变碰撞路径。
function receiveWhite(){
  if (!field.incoming || field.shot || over) return;
  const amount = field.incoming;
  field.incoming = 0;
  for (let i=0; i<amount; i++){
    const edge = [];
    for (let c=0; c<COLS; c++){
      let r=DEAD_ROW;
      while (r>=0 && !field.grid[r][c]) r--;
      if (r<0) continue;
      const col = Math.min(c,colsIn(r+1)-1);
      if (!field.grid[r+1][col]) edge.push([r+1,col]);
    }
    if (!edge.length) break;
    const [r,c] = edge[Math.floor(Math.random()*edge.length)];
    field.grid[r][c] = {t:'w',c:-1};
    field.staticDirty = field.needsDraw = true;
    if (r>=DEAD_ROW){
      finish(field===cpu,field===cpu ? '白球把对方压到了底线' : '白球压到了你的底线');
      return;
    }
  }
  if (field===cpu) planned=false;
  else toast('收到白球 ×'+amount);
  traceAim();
}

function endTurn(popped, loose){
  const opponent = field===player ? cpu : player;
  field.score += popped*10 + loose*25;
  field.sent += loose;
  opponent.incoming += loose;
  if (topRow() >= DEAD_ROW){
    finish(field===cpu,field===cpu ? '机器人触底' : '你的泡泡触底');
    return;
  }
  const colors = new Set(field.grid.flat().filter(isPop).map(b=>b.c));
  if (!colors.size){
    finish(field===player,field===player ? '你先清空了彩球' : '机器人先清空了彩球');
    return;
  }
  for (const hand of [field.cur,field.next]) if (!colors.has(hand.c)) hand.c = pickColor();
  if (field===cpu){
    planned=false; botWait=[3400,2600,1950][difficulty];
  } else if (loose) toast('送出白球 ×'+loose);
  receiveWhite();
  if (!over && loose) onField(opponent,receiveWhite);
  if (!over){ traceAim(); syncHud(); }
}

// 以真实瞄准轨迹的终点试放，不修改手牌、分数或特效。
function evaluateCell(r,c,color,expert){
  if (r < 0) return -Infinity;
  field.grid[r][c] = {t:'n',c:color};
  const changed = colorContacts(r,c,color);
  const group = sameGroup(r,c);
  let value = group.length === 2 ? 5 : 0;
  if (group.length >= 3){
    value = group.length * 10;
    if (expert){
      const saved = group.map(([y,x]) => field.grid[y][x]);
      for (const [y,x] of group) field.grid[y][x] = null;
      value += dropFloating(true) * 25;
      group.forEach(([y,x],i) => { field.grid[y][x] = saved[i]; });
    }
  }
  for (const [y,x,ball] of changed) field.grid[y][x] = ball;
  field.grid[r][c] = null;
  return value - r * .12;
}

function planBot(){
  const bot = bots[difficulty];
  let bestValue = -Infinity, chosen = -Math.PI/2, exchange = false;
  const hands = difficulty && field.cur.c !== field.next.c ? [field.cur,field.next] : [field.cur];
  const cache = new Map();
  const spots = landingSpots();
  for (let i=0; i<bot.samples; i++){
    field.aim = -Math.PI/2 + bot.spread * (2*i/(bot.samples-1)-1);
    traceAim();
    if (!difficulty && field.aimPath.length > 2) continue;
    const end = field.aimPath[field.aimPath.length-1];
    const {r,c} = landing(end.x,end.y,spots);
    for (const hand of hands){
      const key = [r,c,hand.c].join(',');
      if (!cache.has(key)) cache.set(key,evaluateCell(r,c,hand.c,difficulty === 2));
      const value = cache.get(key) + Math.random() * [45,6,.15][difficulty] - field.aimPath.length * .08;
      if (value > bestValue){ bestValue = value; chosen = field.aim; exchange = hand === field.next; }
    }
  }
  if (exchange) [field.cur,field.next] = [field.next,field.cur];
  field.aim = chosen + bot.error * (Math.random()*2-1);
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
  field.floats.push({ x: cellX(r, c), y: cellY(r), text, t: 0 });
}
function addPop(r, c, color, fall, type){
  field.pops.push({
    x: cellX(r, c), y: cellY(r), color, t: 0, fall: !!fall, type,
    vx: fall ? (Math.random() - .5) * 120 : 0,
    vy: fall ? 40 + Math.random() * 80 : 0,
  });
}
function stepPops(dt){
  const s = dt / 1000;
  for (let i = field.pops.length - 1; i >= 0; i--){
    const p = field.pops[i];
    p.t += dt;
    if (p.fall){
      p.vy += 1500 * s;
      p.x += p.vx * s; p.y += p.vy * s;
      // 撞到边就弹回来，比直上直下的掉落有质感
      if (p.x < R){ p.x = R; p.vx = Math.abs(p.vx) * .7; }
      if (p.x > W - R){ p.x = W - R; p.vx = -Math.abs(p.vx) * .7; }
    }
    if (p.t > (p.fall ? 1100 : 260) || p.y > H + R) field.pops.splice(i, 1);
  }
  for (let i = field.floats.length - 1; i >= 0; i--){
    const f = field.floats[i];
    f.t += dt; f.y -= 34 * s;
    if (f.t > 900) field.floats.splice(i, 1);
  }
  field.needsDraw = true; // 最后一帧也要擦掉残影
}

// 瞄准线走一遍，撞墙折回来，碰到泡泡或顶就停。只在角度变了时算，不是每帧。
function traceAim(){
  const a = clamp(field.aim, -Math.PI * 0.94, -Math.PI * 0.06);
  const pts = [{ x: W / 2, y: muzzleY() }];
  let x = W / 2, y = muzzleY();
  let vx = Math.cos(a), vy = Math.sin(a);
  const stepLen = R * .25;
  let bounces = 0;
  for (let i = 0; i < 640; i++){
    x += vx * stepLen; y += vy * stepLen;
    if (x < R){ x = R; vx = -vx; pts.push({ x, y }); if (++bounces > 10) break; }
    else if (x > W - R){ x = W - R; vx = -vx; pts.push({ x, y }); if (++bounces > 10) break; }
    if (y <= R){ pts.push({ x, y }); break; }
    if (hitsGrid(x,y)) break;
  }
  pts.push({ x, y });
  field.aimPath = pts;
}

// ── 画面 ──
function layout(){
  if (menu || over) return;
  const wrap = $('boardWrap');
  const availW = wrap.clientWidth, availH = wrap.clientHeight;
  if (!availW || !availH) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  let r = availW / (COLS * 2);
  const needH = rr => rr * 24 * 1050 / 1032;
  r = Math.min(r,availH/needH(1));
  const oldR = R;
  R = Math.max(1,r);
  const fields = MODE==='duel' ? [player,cpu] : [player];
  if (R !== oldR){
    const ratio = R/oldR;
    for (const side of fields){
      if (side.shot){side.shot.x *= ratio; side.shot.y *= ratio; side.shot.travel = (side.shot.travel || 0)*ratio;}
      for (const item of [...side.pops,...side.floats]){item.x *= ratio; item.y *= ratio;}
    }
  }
  W = R * COLS * 2;
  H = needH(R);
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  for (const side of fields) onField(side,()=>{
    const density = side===cpu ? Math.min(1.5,dpr) : dpr;
    side.surface.width = Math.round(W*density);
    side.surface.height = Math.round(H*density);
    side.ctx.setTransform(density,0,0,density,0,0);
    side.bg.width=side.surface.width; side.bg.height=side.surface.height;
    side.bgCtx.setTransform(density,0,0,density,0,0);
    side.staticDirty = side.needsDraw = true;
    traceAim();
  });
}

// 同一套玻璃球用于棋盘、手牌和预览。预绘高分辨率球面，飞行时只缩放贴图。
const marbleArt = new Map();
const skinNames = new Map([
  ['glass','经典玻璃'], ['velvet','丝绒哑光'], ['star','双星琉璃'],
  ['jelly','蜜糖果冻'], ['halo','极光水晶']
]);
const SKIN_KEY = 'bubble.skin.v1';
let skin = 'glass';

function marble(color, style = skin){
  const key = style + color;
  if (marbleArt.has(key)) return marbleArt.get(key);
  const tile = document.createElement('canvas');
  tile.width = tile.height = 160;
  const c = tile.getContext('2d');
  c.translate(80,80);
  const [core,mid,edge,rim] = glass[COLORS.indexOf(color)] ||
    [mix(color,'#250c32',.52),color,mix(color,'#fff',.52),color];
  function disk(r,fill){
    c.fillStyle=fill; c.beginPath(); c.arc(0,0,r,0,Math.PI*2); c.fill();
  }
  function glow(x,y,stops){
    const g = c.createRadialGradient(x,y,3,0,0,76);
    for (const [at,paint] of stops) g.addColorStop(at,paint);
    disk(75,g);
  }
  function gleam(x,y,w,h,paint){
    c.fillStyle=paint;c.beginPath();c.ellipse(x,y,w,h,-.56,0,Math.PI*2);c.fill();
  }
  function star(x,y,size){
    c.save(); c.translate(x,y); c.scale(size,size); c.fillStyle='#fff';
    c.fill(new Path2D('M0 -1 Q.13 -.14 .88 0 Q.13 .14 0 1 Q-.13 .14 -.88 0 Q-.13 -.14 0 -1'));
    c.restore();
  }
  const base = ['#25cced','#ffb529','#fb4641','#d254ef','#68d943','#495bff'][COLORS.indexOf(color)] || color;
  const pale = mix(base,'#fff',.5);
  disk(79,rim);
  if (style === 'velvet'){
    glow(-23,-32,[[0,pale],[.55,base],[1,mix(base,core,.78)]]);
    gleam(-32,-40,14,6,'#fff6');
  } else if (style === 'jelly'){
    glow(0,27,[[0,pale],[.62,base],[1,core]]);
    const cap=c.createLinearGradient(0,-68,0,0);
    cap.addColorStop(0,'#ffffffdf'); cap.addColorStop(1,'#ffffff00');
    c.fillStyle=cap;c.beginPath();c.ellipse(0,-36,54,31,0,0,2*Math.PI);c.fill();
    gleam(-31,-45,12,7,'#fffd');
  } else if (style === 'halo'){
    disk(78,pale);
    glow(-2,0,[[0,mix(core,'#100720',.6)],[.6,core],[.9,base],[1,edge]]);
    c.lineCap='round';c.lineWidth=6;c.strokeStyle='#fff';
    c.beginPath();c.arc(0,0,59,3.68,4.48);c.stroke();
    gleam(-55,-16,5,5,'#fffa');
  } else {
    const body=c.createRadialGradient(-9,-9,6,0,0,75);
    body.addColorStop(0,core); body.addColorStop(.29,core);
    body.addColorStop(.77,mid); body.addColorStop(1,edge);
    disk(74,body);
    c.save(); c.clip();
    const light=c.createLinearGradient(-12,-13,23,61);
    light.addColorStop(0,glass[COLORS.indexOf(color)] ? edge+'00' : 'transparent'); light.addColorStop(1,edge);
    c.fillStyle=light; c.fillRect(-80,-80,160,160);
    c.restore();
    if (style === 'star'){
      star(-29,-35,24); star(-4,-49,10);
    } else {
      const shine=c.createLinearGradient(-35,-59,-18,-27);
      shine.addColorStop(0,'#ffffffdf'); shine.addColorStop(1,'#ffffff45');
      gleam(-27,-42,22,14,shine);
    }
  }
  marbleArt.set(key,tile);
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

function whiteBall(c,x,y,scale=1,alpha=1){
  c.save();
  c.globalAlpha *= alpha;
  const r=R*scale;
  const g=c.createRadialGradient(x-r*.28,y-r*.35,0,x,y,r);
  g.addColorStop(0,'#fff');g.addColorStop(.54,'#f4f6ff');g.addColorStop(.88,'#b5c1de');g.addColorStop(1,'#7181a3');
  c.fillStyle=g;c.beginPath();c.arc(x,y,r*.98,0,Math.PI*2);c.fill();c.restore();
}
function drawCell(c, r, col, b, scale = 1, alpha = 1){
  const x = cellX(r, col), y = cellY(r);
  if (b.t === 'w') whiteBall(c,x,y,scale,alpha);
  else if (b.t === 's') stoneBall(c, x, y, scale, alpha);
  else if (b.t === 'i') iceBall(c, x, y, COLORS[b.c], b.hp, scale, alpha);
  else if (b.t === 'g') goalBall(c, x, y, scale, alpha);
  else ball(c, x, y, COLORS[b.c], scale, alpha);
}

// 参考图的小龙以胸前球心为原点，待发球与实际出射点重合。
function drawDino(c,cx,cy,a,r=R){
  c.save(); c.translate(cx,cy); c.scale(r/43,r/43);
  const blue='#7bdcf3', border='#489cac', cream='#fff8be', gold='#ffe961';
  const look=Math.cos(a);
  c.lineJoin=c.lineCap='round';
  function paint(path,fill,line=border,w=3){
    if(fill){c.fillStyle=fill;c.fill(path)}
    if(line){c.strokeStyle=line;c.lineWidth=w;c.stroke(path)}
  }
  function P(d,...args){paint(new Path2D(d),...args)}
  function E(x,y,w,h,...args){const p=new Path2D();p.ellipse(x,y,w,h,0,0,Math.PI*2);paint(p,...args)}
  E(3,48,80,11,'#180e4538',null);
  for(let y=-73;y<29;y+=30)
    P('M44 '+y+' q47 0 1 26Z',gold,'#a88a35');
  P('M30 -43 Q58 -36 56 11 Q62 40 90 46 Q60 51 36 42 Q15 55 -43 42 Q-71 0 -38 -46Z',blue);
  E(0,6,48,43,cream,null);
  c.save();c.translate(look*6,-67);c.rotate(.21+look*.12);
  P('M-49 -29 L-61 -40 Q-62 -45 -56 -44 L-51 -41 L-54 -51 Q-49 -58 -45 -50 L-37 -32Z','#cf8b3c','#755120');
  P('M-9 -44 Q-4 -84 10 -48 L34 -41 Q63 -64 47 -24Z',gold,'#a78b35');
  P('M-59 6 C-58 -43 -17 -60 22 -49 Q64 -37 57 23 L55 42 Q14 52 -27 39Z',blue);
  P('M33 -41 L49 -53 Q56 -52 51 -46 L46 -42 Q62 -44 54 -35 L43 -32Z','#e1a143','#775025');
  for(const [x,y] of [[-26,-24],[14,-23]]){
    E(x,y,19,23,'white'); E(x+look*5,y-4,10.5,12,'#532d1d',null);
    E(x+look*5-2,y-11,2.4,3,'white',null);
  }
  E(-9,18,57,31,cream,'#b5ccd0',1.5);
  for(const x of [-23,-12]) E(x,0,2,3,'#a69c63',null);
  P('M-40 9 Q-34 17 -19 12 Q-8 20 5 13',null,'#a69c63',3);
  for(const x of [-54,39]){
    E(x,4,8,6,'#ff9799',null);P('M'+(x-3)+' 5 l3 -5 m1 8 l3 -5',null,'#fff6e1',1.8);
  }
  c.restore();
  for(const side of [-1,1]){
    c.save();c.scale(side,1);
    E(46,1,12,23,blue);
    for(let j=0;j<3;j++)E(45,0+j*7,6,7,'white','#87999b',2);
    E(48,35,15,18,blue);
    E(48,38,9,9,'#f3b1a7',null);
    for(let j=-1;j<=1;j++)E(48+j*7,24+Math.abs(j)*3,3,3,'#f3b1a7',null);
    c.restore();
  }
  c.restore();
}

function drawSky(c){
  c.save();c.scale(W/1032,H/1050);
  const sky=c.createLinearGradient(0,0,0,1050);
  sky.addColorStop(0,'#100725');sky.addColorStop(.42,'#1b102f');sky.addColorStop(1,'#40217f');
  c.fillStyle=sky;c.fillRect(0,0,1032,1050);
  for(const [x,y,r,n,color] of [[205,596,64,5,'#10042066'],[795,548,74,5,'#ffffff0b'],[530,313,58,5,'#0002'],[583,718,32,4,'#ffffff20'],[154,328,22,4,'#fff1']]){
    c.save();c.translate(x,y);c.rotate(n===4?0:.2);c.beginPath();
    for(let j=0;j<2*n;j++){
      const a=j*Math.PI/n, d=j%2?r*(n===4?.25:.56):r;
      c.lineTo(Math.sin(a)*d,-Math.cos(a)*d);
    }
    c.closePath();c.lineJoin='round';c.lineWidth=8;c.strokeStyle=c.fillStyle=color;c.fill();c.stroke();c.restore();
  }
  c.fillStyle='#d9ccf050';c.beginPath();c.ellipse(516,1070,740,128,0,0,Math.PI*2);c.fill();
  c.restore();
}

function drawStatic(){
  field.bgCtx.clearRect(0, 0, W, H);
  drawSky(field.bgCtx);
  const near = DEAD_ROW - topRow();
  const hot = near <= 2;
  const dy = H * 761 / 1050;
  field.bgCtx.save();
  field.bgCtx.strokeStyle = hot ? 'rgba(244,63,94,.85)' : '#d5c2db66';
  field.bgCtx.lineWidth = R*.13; field.bgCtx.lineCap='round';
  field.bgCtx.setLineDash([.01,R*.27]);
  field.bgCtx.beginPath(); field.bgCtx.moveTo(0, dy); field.bgCtx.lineTo(W, dy); field.bgCtx.stroke();
  if (hot){
    const grd = field.bgCtx.createLinearGradient(0, dy - R * 2.2, 0, dy);
    grd.addColorStop(0, 'rgba(244,63,94,0)');
    grd.addColorStop(1, 'rgba(244,63,94,.16)');
    field.bgCtx.fillStyle = grd;
    field.bgCtx.fillRect(0, dy - R * 2.2, W, R * 2.2);
  }
  field.bgCtx.restore();
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < colsIn(r); c++)
      if (field.grid[r][c]) drawCell(field.bgCtx, r, c, field.grid[r][c]);
  field.staticDirty = false;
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
  field.ctx.clearRect(0, 0, W, H);
  if (field.staticDirty) drawStatic();
  field.ctx.drawImage(field.bg, 0, 0, W, H);

  for (const p of field.pops){
    const a = p.fall ? Math.max(0, 1 - p.t / 1100) : Math.max(0, 1 - p.t / 260);
    const sc = p.fall ? 1 : 1 + (p.t / 260) * .5;
    field.ctx.save(); field.ctx.globalAlpha = a;
    if (p.type === 'w') whiteBall(field.ctx,p.x,p.y,sc);
    else if (p.type === 's') stoneBall(field.ctx, p.x, p.y, sc, 1);
    else if (p.type === 'g') goalBall(field.ctx, p.x, p.y, sc, 1);
    else ball(field.ctx, p.x, p.y, p.color, sc, 1);
    field.ctx.restore();
  }

  for (const f of field.floats){
    field.ctx.save();
    field.ctx.globalAlpha = Math.max(0, 1 - f.t / 900);
    field.ctx.fillStyle = '#facc15';
    field.ctx.font = `600 ${Math.round(R * .78)}px "Noto Sans SC", sans-serif`;
    field.ctx.textAlign = 'center';
    field.ctx.fillText(f.text, f.x, f.y);
    field.ctx.restore();
  }

  if (!over && !field.shot && started && (field===cpu ? planned : aiming || keyboardAim) && field.aimPath.length > 1){
    field.ctx.save();
    field.ctx.strokeStyle = 'rgba(190,220,255,.32)';
    field.ctx.lineWidth = 2; field.ctx.setLineDash([5, 8]);
    field.ctx.beginPath();
    field.ctx.moveTo(field.aimPath[0].x, field.aimPath[0].y);
    for (let i = 1; i < field.aimPath.length; i++) field.ctx.lineTo(field.aimPath[i].x, field.aimPath[i].y);
    field.ctx.stroke(); field.ctx.setLineDash([]);
    const e = field.aimPath[field.aimPath.length - 1];
    field.ctx.globalAlpha = .5;
    field.ctx.strokeStyle = field.cur.power ? '#e879f9' : COLORS[field.cur.c];
    field.ctx.lineWidth = 2;
    field.ctx.beginPath(); field.ctx.arc(e.x, e.y, R * .9, 0, Math.PI * 2); field.ctx.stroke();
    field.ctx.restore();
  }

  if (!over) drawDino(field.ctx,W/2,muzzleY(),field.aim);
  if (field.shot){
    if (field.shot.power === 'laser'){
      field.ctx.save();
      field.ctx.strokeStyle = 'rgba(120,210,255,.75)';
      field.ctx.lineWidth = R * .5; field.ctx.lineCap = 'round';
      field.ctx.beginPath(); field.ctx.moveTo(field.shot.x, field.shot.y); field.ctx.lineTo(field.shot.x - field.shot.vx * .05, field.shot.y - field.shot.vy * .05);
      field.ctx.stroke(); field.ctx.restore();
    }
    if (field.shot.power) powerBall(field.ctx, field.shot.x, field.shot.y, field.shot.power);
    else ball(field.ctx, field.shot.x, field.shot.y, COLORS[field.shot.c]);
  }

  if (!over){

    if (!field.shot) handBall(field.ctx, W / 2, muzzleY(), field.cur, R);
    const n = nextSpot();
    handBall(field.ctx, n.x, n.y, field.next, n.r);
  }
}

function nextSpot(){ return {x:W*.378,y:H*.922,r:R*.74}; }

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
    for (let c = 0; c < colsIn(r); c++) if (field.grid[r][c]) return r;
  return 0;
}

// ── HUD / 选关 ──
function syncHud(){
  if (field!==player) return onField(player,syncHud);
  updateClock();
  document.querySelector('.arena').classList.toggle('duel',MODE==='duel');
  $('score').textContent = field.score.toLocaleString();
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
    $('lvName').textContent = cpu.score;
    goalCell.querySelector('span').textContent = '送出白球';
    $('goal').textContent = player.sent;
    shotsCell.querySelector('span').textContent = '对方送出';
    $('shots').textContent = cpu.sent;
    shotsCell.classList.remove('warn');
    $('cpuName').textContent = bots[difficulty].name + '机器人';
    $('cpuLeft').textContent = Math.max(0,DEAD_ROW-onField(cpu,topRow))+' 行触底';
  }
  const duel = MODE === 'duel';
  $('score').previousElementSibling.textContent = duel ? '你' : '得分';
  $('fireBtn').disabled = $('swapBtn').disabled = !!player.shot || menu || over;
  $('hint').textContent = duel ? '打落彩球送白球 · 先清空彩球获胜，触底即败' : '拖动瞄准，松手发射 · 一次消除 5 颗可获得道具';
  if (duel) $('powerBar').replaceChildren();
  else renderPowers();
  drawNextMini();
}

function renderPowers(){
  const bar = $('powerBar');
  const signature = skin + ':' + powers.join(',');
  if (bar.childElementCount && bar.dataset.signature === signature) return;
  bar.dataset.signature = signature;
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
  if (!w || !h || !field.next) return;
  cv.width = w * dpr; cv.height = h * dpr;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  handBall(c, w / 2, h / 2, field.next, Math.min(w, h) * .42);
}

function updateClock(){
  const tenth = Math.ceil(timeLeft/100);
  if (lastClock === tenth) return;
  lastClock = tenth;
  const label = String(Math.ceil(timeLeft/1000));
  if ($('clock').textContent !== label) $('clock').textContent = label;
  $('countdown').style.setProperty('--sweep', (timeLeft/TURN_MS*360)+'deg');
}
function tick(now){
  rafId = requestAnimationFrame(tick);
  const elapsed = Math.max(0, now - lastT);
  const dt = Math.min(elapsed, 60);
  lastT = now;
  if (menu || document.hidden) return;
  if (over) return;
  if (!player.shot){
    timeLeft = Math.max(0,timeLeft - elapsed);
    if (!timeLeft) fire();
  }
  updateClock();
  advanceBoard(dt);
  if (!over && MODE==='duel') onField(cpu,()=>{
    if (!cpu.shot){
      botWait -= elapsed;
      if (!planned && botWait<=650){
        planBot(); traceAim(); planned=true; cpu.needsDraw=true;
      }
      if (botWait<=0) fire();
    }
    advanceBoard(dt);
  });
}

function advanceBoard(dt){
  if (field.shot) step(dt);
  if (field.pops.length || field.floats.length) stepPops(dt);
  if (field.needsDraw){ draw(); field.needsDraw = false; }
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
    field.aim = Math.atan2(dy, dx);
    traceAim(); field.needsDraw = true;
  };
  const start = (e) => {
    if (menu || over || field.shot || !started) return;
    const p = point(e), n = nextSpot();
    if (Math.hypot(p.x - n.x, p.y - n.y) < n.r * 1.9){ swap(); return; }
    aiming = true; setAim(p);
  };
  const move = (e) => { if (!aiming) return; setAim(point(e)); };
  const end = e => { if (!aiming) return; setAim(point(e)); aiming = false; fire(); };

  canvas.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    start(e);
  });
  canvas.addEventListener('pointermove', e => { if (e.isPrimary) move(e); });
  canvas.addEventListener('pointerup', e => { if (e.isPrimary) end(e); });
  canvas.addEventListener('pointercancel', e => { if (e.isPrimary){ aiming = false; field.needsDraw = true; } });

  window.addEventListener('keydown', (e) => {
    if (menu || over || !started || field.shot) return;
    if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') keyboardAim = true;
    if (e.code === 'ArrowLeft'){ field.aim -= .06; field.needsDraw = true; }
    if (e.code === 'ArrowRight'){ field.aim += .06; field.needsDraw = true; }
    if (e.code === 'Space'){ e.preventDefault(); fire(); }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'ArrowDown'){ e.preventDefault(); swap(); }
    if (e.code === 'KeyR') restart();
    if (e.code === 'Digit1') armPower(0);
    if (e.code === 'Digit2') armPower(1);
    if (e.code === 'Digit3') armPower(2);
    field.aim = clamp(field.aim, -Math.PI * 0.94, -Math.PI * 0.06);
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
  $('botInfo').textContent = bots[i].tip + '。双方同时打，掉落一颗彩球就给对方加一颗白球。先清空彩球赢，先触底输。';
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
function syncSkin(){
  $('skinName').textContent = skinNames.get(skin);
  for (const button of $('skinList').children)
    button.setAttribute('aria-pressed', String(button.value === skin));
  field.staticDirty = field.needsDraw = true;
  const logo = $('mascot').getContext('2d');
  logo.setTransform(2,0,0,2,0,0);
  logo.clearRect(0,0,180,100);
  logo.imageSmoothingQuality = "high";
  drawDino(logo,90,69,-Math.PI/2,21);
  for (const [i,x,y,size] of [[0,34,26,13],[2,149,37,15],[3,135,14,8],[2,90,69,21]])
    logo.drawImage(marble(COLORS[i]),x-size,y-size,size*2,size*2);
}
function initSkins(){
  try {
    const saved = localStorage.getItem(SKIN_KEY);
    if (skinNames.has(saved)) skin = saved;
  } catch {}
  for (const [key,name] of skinNames){
    const button = document.createElement('button');
    button.value = key;
    button.textContent = name;
    const preview = document.createElement('canvas');
    preview.width = 600; preview.height = 96;
    const pen = preview.getContext('2d');
    pen.imageSmoothingQuality = 'high';
    COLORS.forEach((color,i)=>pen.drawImage(marble(color,key),100*i+2,0,96,96));
    button.appendChild(preview);
    button.onclick = () => {
      skin = key;
      try { localStorage.setItem(SKIN_KEY,key); } catch {}
      syncSkin();
    };
    $('skinList').appendChild(button);
  }
  $('openSkins').onclick = () => $('skins').showModal();
  syncSkin();
}
function init(){
  try {
    muted = localStorage.getItem('bubble.muted.v1') === '1';
    best = +localStorage.getItem(BEST_KEY) || 0;
  } catch { /* 忽略 */ }

  for (let r = 0; r < ROWS; r++) field.grid.push(new Array(colsIn(r)).fill(null));
  layout();
  initSkins();
  const face = document.createElement('canvas');
  face.width = face.height = 120;
  drawDino(face.getContext('2d'),60,125,-Math.PI/2,39);
  document.querySelector('.arena').style.setProperty('--portrait','url('+face.toDataURL()+')');
  $('arenaMenu').onclick = lobby;
  document.addEventListener('visibilitychange',()=>{lastT=performance.now();aiming=false;});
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
  get grid(){ return player.grid; },
  get cpuGrid(){ return cpu.grid; },
  get state(){ return {MODE,best,wave,score:player.score,botScore:cpu.score,difficulty,menu,fired:player.fired,botFired:cpu.fired,sent:player.sent,received:cpu.sent,combo,over,won,started,R,W,H,cur:player.cur,next:player.next,shot:!!player.shot}; },
  fire, swap, armPower,
  get lv(){ return lv; }, set fired(v){ player.fired = v; }, grantPower, dropFloating, checkEnd,
  land: () => land(), pushDown,
  setAim: (a) => { player.aim = a; traceAim(); player.needsDraw = true; },
  give: (p) => { powers.push(p); syncHud(); },
  colsIn, neighbours, cellX, cellY, muzzleY, sameGroup, COLORS, DEAD_ROW, ROWS, COLS,
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

})();

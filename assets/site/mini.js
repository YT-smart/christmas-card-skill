/* 照片小人：给一张白底、全身、正面的人物图（最好是双臂平伸的 T 字姿势），
   1) 自动抠图；2) 从轮廓里找出肩、肘、手、胯、膝、脚、脖子；3) "充气"成有厚度的 3D 网格并贴上照片；
   4) 搭一副骨架（身体、头、左右大臂/小臂、左右大腿/小腿），每块网格按部位绑到骨头上，关节处平滑过渡；
   5) 用骨骼做动作：站立时手自然垂下、跳舞、挥手、被拎起来乱蹬、掉下来弹两下。
   用法：
     const mini = await createMini(THREE, {src, height, position, camera, dom, onSound});
     parent.add(mini.group);  每帧 mini.update(t, dt);  mini.setDance(true)
   将来接入"用户上传 + 姿势检测"时，把检测到的关节点传给 opt.joints（同样的字段，图片坐标 0~1）即可跳过第 2 步。 */

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------- 标准小人模板：用户上传图片时，让他把人物对准这个虚线小人（Q 版大头、双臂平伸） ----------
   坐标都是 0~1：x 相对宽度，y 相对高度，画布比例 3:4。关节直接取模板上的点，不用再猜。 */
export const TEMPLATE = {
  aspect:.75,
  joints:{neck:.505, armTop:.495, armBot:.6, crotch:.82,
    shL:{x:.3, y:.548}, shR:{x:.7, y:.548}, handL:{x:.035, y:.548}, handR:{x:.965, y:.548},
    hipL:{x:.39, y:.82}, hipR:{x:.61, y:.82}, footL:{x:.39, y:.975}, footR:{x:.61, y:.975}},
  path(x, W, H) {   // 轮廓（头 + 手臂 + 身体 + 两条腿）
    const rr = (x0, y0, x1, y1, r) => x.roundRect(x0 * W, y0 * H, (x1 - x0) * W, (y1 - y0) * H, r * W);
    x.beginPath();
    x.ellipse(.5 * W, .29 * H, .3 * W, .255 * H, 0, 0, Math.PI * 2);
    rr(.02, .505, .98, .592, .04); rr(.285, .49, .715, .83, .06); rr(.3, .79, .485, .985, .04); rr(.515, .79, .7, .985, .04);
  },
};

function loadImg(src) {
  if (src && (src instanceof HTMLCanvasElement || (src instanceof HTMLImageElement && src.complete))) return Promise.resolve(src);
  return new Promise((res, rej) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = rej; im.src = src; });
}

/* ---------- 1. 抠图：从四周往里灌水，接近白色/透明的连通区域就是背景（衣服里的白毛不会被抠掉） ---------- */
function cutout(img, GW, tpl) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, GH = Math.round(GW * ih / iw);
  const c = document.createElement('canvas'); c.width = GW; c.height = GH; const x = c.getContext('2d', {willReadFrequently:true});
  x.drawImage(img, 0, 0, GW, GH); const d = x.getImageData(0, 0, GW, GH).data;
  const bgLike = new Uint8Array(GW * GH);
  for (let i = 0; i < GW * GH; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], a = d[i * 4 + 3], mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    bgLike[i] = a < 128 || (mn > 236 && mx - mn < 16) ? 1 : 0;
  }
  const bg = new Uint8Array(GW * GH), st = [];
  const push = i => { if (!bg[i] && bgLike[i]) { bg[i] = 1; st.push(i); } };
  for (let i = 0; i < GW; i++) { push(i); push((GH - 1) * GW + i); }
  for (let j = 0; j < GH; j++) { push(j * GW); push(j * GW + GW - 1); }
  while (st.length) { const i = st.pop(), u = i % GW, v = (i / GW) | 0;
    if (u > 0) push(i - 1); if (u < GW - 1) push(i + 1); if (v > 0) push(i - GW); if (v < GH - 1) push(i + GW); }
  let m = new Uint8Array(GW * GH); for (let i = 0; i < m.length; i++) m[i] = bg[i] ? 0 : 1;
  if (tpl) {   // 对准过模板：只保留模板轮廓附近；背景不是白色（抠不出来）时，就直接按模板轮廓裁
    const tc = document.createElement('canvas'); tc.width = GW; tc.height = GH; const tx = tc.getContext('2d', {willReadFrequently:true});
    tx.fillStyle = '#fff'; tx.strokeStyle = '#fff'; tx.lineJoin = 'round';
    TEMPLATE.path(tx, GW, GH); tx.fill(); tx.lineWidth = GW * .07; tx.stroke();
    const td = tx.getImageData(0, 0, GW, GH).data; let bgN = 0; for (let i = 0; i < bg.length; i++) bgN += bg[i];
    const plain = bgN / bg.length < .18;
    if (plain) { tx.clearRect(0, 0, GW, GH); TEMPLATE.path(tx, GW, GH); tx.fill(); tx.lineWidth = GW * .02; tx.stroke(); }
    const td2 = plain ? tx.getImageData(0, 0, GW, GH).data : td;
    for (let i = 0; i < m.length; i++) { const inT = td2[i * 4 + 3] > 128; m[i] = plain ? (inT ? 1 : 0) : (m[i] && inT ? 1 : 0); }
  }
  const e = new Uint8Array(m.length);   // 腐蚀 1 格，去掉白色毛边
  for (let v = 1; v < GH - 1; v++) for (let u = 1; u < GW - 1; u++) { const i = v * GW + u; e[i] = m[i] & m[i - 1] & m[i + 1] & m[i - GW] & m[i + GW]; }
  m = e;
  const lab = new Int32Array(m.length); let best = 0, bestN = 0, id = 0;   // 只留最大的一块
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || lab[s]) continue; id++; let n = 0; const q = [s]; lab[s] = id;
    while (q.length) { const i = q.pop(); n++; const u = i % GW;
      for (const k of [u > 0 ? i - 1 : -1, u < GW - 1 ? i + 1 : -1, i - GW, i + GW]) if (k >= 0 && k < m.length && m[k] && !lab[k]) { lab[k] = id; q.push(k); } }
    if (n > bestN) { bestN = n; best = id; }
  }
  for (let i = 0; i < m.length; i++) m[i] = lab[i] === best ? 1 : 0;
  return {mask:m, GW, GH};
}

/* ---------- 2. 距离场：离轮廓越远鼓得越高 ---------- */
function distance(m, GW, GH) {
  const D = new Float32Array(GW * GH), INF = 1e9;
  for (let i = 0; i < D.length; i++) D[i] = m[i] ? INF : 0;
  const at = (u, v) => (u < 0 || v < 0 || u >= GW || v >= GH) ? 0 : D[v * GW + u];
  for (let v = 0; v < GH; v++) for (let u = 0; u < GW; u++) { const i = v * GW + u; if (!D[i]) continue;
    D[i] = Math.min(D[i], at(u - 1, v) + 1, at(u, v - 1) + 1, at(u - 1, v - 1) + 1.414, at(u + 1, v - 1) + 1.414); }
  for (let v = GH - 1; v >= 0; v--) for (let u = GW - 1; u >= 0; u--) { const i = v * GW + u; if (!D[i]) continue;
    D[i] = Math.min(D[i], at(u + 1, v) + 1, at(u, v + 1) + 1, at(u + 1, v + 1) + 1.414, at(u - 1, v + 1) + 1.414); }
  return D;
}

/* ---------- 3. 姿势：从轮廓里找关节（网格坐标 u 向右、v 向下） ---------- */
function detectPose(m, GW, GH, tpl) {
  const M = (u, v) => u >= 0 && v >= 0 && u < GW && v < GH && m[v * GW + u] === 1;
  let top = GH, bot = 0;
  for (let v = 0; v < GH; v++) for (let u = 0; u < GW; u++) if (M(u, v)) { top = Math.min(top, v); bot = Math.max(bot, v); }
  const Hc = bot - top + 1;
  if (tpl) {   // 关节直接来自模板
    const T = TEMPLATE.joints, P = q => ({u:q.x * GW, v:q.y * GH}), cx = GW / 2;
    const J = {top, bot, cx, tw:(.715 - .285) * GW, crotch:T.crotch * GH, Hc, tpose:true, neck:T.neck * GH, armTop:T.armTop * GH, armBot:T.armBot * GH,
      shL:P(T.shL), shR:P(T.shR), handL:P(T.handL), handR:P(T.handR), hipL:P(T.hipL), hipR:P(T.hipR), footL:P(T.footL), footR:P(T.footR)};
    J.waist = lerp(J.neck, J.crotch, .62); return J;
  }
  const span = v => { let a = GW, b = -1; for (let u = 0; u < GW; u++) if (M(u, v)) { a = Math.min(a, u); b = Math.max(b, u); } return [a, b]; };
  // 身体中线与躯干宽度：取下半身（腿/下摆）那一行
  const [l1, r1] = span(Math.round(top + Hc * .86)), cx = (l1 + r1) / 2, tw = r1 - l1;
  // 胯：从脚底沿中线往上找，第一次碰到身体的位置（两腿之间的缝）
  let crotch = top + Math.round(Hc * .84);
  for (let v = bot; v > top + Hc * .5; v--) if (M(Math.round(cx), v)) { crotch = v; break; }
  if (bot - crotch < Hc * .06) crotch = top + Math.round(Hc * .84);
  // 两只脚的横向位置：脚底附近左右两半的平均列
  const footX = side => { let s = 0, n = 0; for (let v = bot - Math.round(Hc * .08); v <= bot; v++) for (let u = 0; u < GW; u++) if (M(u, v) && (u - cx) * side > 0) { s += u; n++; } return n ? s / n : cx + side * tw * .25; };
  const fL = footX(-1), fR = footX(1);
  // 手臂：中段里明显比躯干宽的行 = 张开的手臂
  // 张开的手臂一定是全身最宽的地方：只认宽度接近最宽那行、且左右都伸出去的连续几行（帽子、毛球不会被误认）
  let wmax = 0, vmax = -1;
  for (let v = Math.round(top + Hc * .25); v < top + Hc * .82; v++) { const [a, b] = span(v); if (b - a > wmax) { wmax = b - a; vmax = v; } }
  const wide = [];
  if (wmax > tw * 1.8) {
    const ok = v => { const [a, b] = span(v); return b - a > wmax * .82 && cx - a > tw * .8 && b - cx > tw * .8; };
    let v0 = vmax, v1 = vmax; while (v0 > top && ok(v0 - 1)) v0--; while (v1 < bot && ok(v1 + 1)) v1++;
    for (let v = v0; v <= v1; v++) wide.push(v);
  }
  const J = {top, bot, cx, tw, crotch, Hc, footL:{u:fL, v:bot}, footR:{u:fR, v:bot}, hipL:{u:lerp(cx, fL, .85), v:crotch}, hipR:{u:lerp(cx, fR, .85), v:crotch}};
  if (wide.length > Hc * .03) {
    const aT = wide[0], aB = wide[wide.length - 1], k = Math.max(2, Math.round(Hc * .03));
    const inBand = u => { for (let v = aT; v <= aB; v++) if (M(u, v)) return true; return false; };
    const colMid = u => { let s = 0, n = 0; for (let v = aT - 2; v <= aB + 2; v++) if (M(u, v)) { s += v; n++; } return n ? s / n : (aT + aB) / 2; };
    for (const side of [-1, 1]) {
      // 肩：从中线往外，第一列"正上方和正下方都是空的"——从这里开始才是露在外面的手臂（不会把脸、身体算进来）
      let sh = null, tip = null;
      for (let u = Math.round(cx); u >= 0 && u < GW; u += side) {
        if (!inBand(u)) { if (sh !== null) break; continue; }
        if (sh === null && !M(u, aT - k) && !M(u, aB + k)) sh = u;
        if (sh !== null) tip = u;
      }
      if (sh === null) { sh = cx + side * tw * .5; tip = cx + side * tw * .9; }
      // 手臂中线：在外侧 25%~90% 几列上取中点，拟合直线，再推回肩膀处（避免肩膀那一列混进脸的像素）
      const xs = [], ys = [];
      for (const f of [.25, .4, .55, .7, .85]) { const u = Math.round(lerp(sh, tip, f)); xs.push(u); ys.push(colMid(u)); }
      const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
      let num = 0, den = 0; xs.forEach((x0, i) => { num += (x0 - mx) * (ys[i] - my); den += (x0 - mx) ** 2; });
      const slope = den ? num / den : 0, at = u => my + slope * (u - mx);
      const shIn = sh - side * Math.abs(tip - sh) * .15;   // 肩关节略往里收，藏在脸/胡子后面
      const S = {u:shIn, v:at(shIn)}, H = {u:tip, v:at(tip)};
      J[side < 0 ? 'shL' : 'shR'] = S; J[side < 0 ? 'handL' : 'handR'] = H;
    }
    J.armTop = aT - Math.round(k * .6); J.armBot = aB + Math.round(k * .6); J.tpose = true;
    J.neck = aT + (aB - aT) * .35;
  } else {   // 双手下垂：用比例估计
    for (const side of [-1, 1]) {
      J[side < 0 ? 'shL' : 'shR'] = {u:cx + side * tw * .42, v:top + Hc * .6};
      J[side < 0 ? 'handL' : 'handR'] = {u:cx + side * tw * .55, v:top + Hc * .82};
    }
    J.armTop = top + Hc * .56; J.armBot = top + Hc * .86; J.tpose = false; J.neck = top + Hc * .58;
  }
  J.waist = lerp(J.neck, crotch, .62);
  return J;
}

/* ---------- 4. 网格 + 蒙皮权重 ---------- */
const B = {root:0, spine:1, head:2, uaL:3, faL:4, uaR:5, faR:6, thL:7, shinL:8, thR:9, shinR:10};
function buildGeometry(THREE, cut, height, tpl) {
  const {mask:m, GW, GH} = cut, D = distance(m, GW, GH), J = detectPose(m, GW, GH, tpl);
  let dmax = 1; for (let i = 0; i < D.length; i++) dmax = Math.max(dmax, D[i]);
  const {top, bot, cx, Hc} = J, s = height / Hc;
  const X = u => (u - cx) * s, Y = v => (bot - v) * s;
  const P = q => ({x:X(q.u), y:Y(q.v)});
  // 关节（模型坐标，脚底 y=0）
  const jt = {neck:{x:0, y:Y(J.neck)}, waist:{x:0, y:Y(J.waist)}, shL:P(J.shL), shR:P(J.shR), handL:P(J.handL), handR:P(J.handR),
    hipL:P(J.hipL), hipR:P(J.hipR), footL:P(J.footL), footR:P(J.footR), tpose:J.tpose, H:height};
  for (const sd of ['L', 'R']) {
    jt['elbow' + sd] = {x:lerp(jt['sh' + sd].x, jt['hand' + sd].x, .5), y:lerp(jt['sh' + sd].y, jt['hand' + sd].y, .5)};
    jt['knee' + sd] = {x:lerp(jt['hip' + sd].x, jt['foot' + sd].x, .5), y:lerp(jt['hip' + sd].y, jt['foot' + sd].y, .5)};
    // 手臂静止时的"抬起角"（0 = 垂直向下，π/2 = 平举）
    const dx = Math.abs(jt['hand' + sd].x - jt['sh' + sd].x), dy = jt['hand' + sd].y - jt['sh' + sd].y;
    jt['rest' + sd] = Math.atan2(dx, -dy);
  }
  const armLen = sd => Math.hypot(jt['hand' + sd].x - jt['sh' + sd].x, jt['hand' + sd].y - jt['sh' + sd].y) || 1;
  const idx = new Int32Array(GW * GH).fill(-1), pos = [], uv = [], si = [], sw = [];
  const zOf = i => { const d = Math.max(0, D[i] - 1); return s * Math.min(d * 1.5, Math.sqrt(d * dmax) * .72); };
  const weightsAt = (u, v) => {
    const x = X(u), y = Y(v);
    // 手臂：在手臂带里、并且在肩膀外侧
    for (const sd of ['L', 'R']) {
      const sh = jt['sh' + sd], hd = jt['hand' + sd], side = sd === 'L' ? -1 : 1;
      const inBand = v >= J.armTop && v <= J.armBot;
      const out = (x - sh.x) * side;
      if (inBand && out > -s * 1.5) {
        const L = armLen(sd), t = clamp(((x - sh.x) * (hd.x - sh.x) + (y - sh.y) * (hd.y - sh.y)) / (L * L));
        const wBody = 1 - sstep(-.02, .12, t), wFore = sstep(.4, .6, t);
        const ua = sd === 'L' ? B.uaL : B.uaR, fa = sd === 'L' ? B.faL : B.faR;
        return [[B.spine, wBody], [ua, (1 - wBody) * (1 - wFore)], [fa, (1 - wBody) * wFore]];
      }
    }
    // 腿：胯以下，按左右分
    const legW = sstep(J.crotch - Hc * .05, J.crotch + Hc * .02, v);
    if (legW > 0) {
      const sd = u < cx ? 'L' : 'R', hp = jt['hip' + sd], ft = jt['foot' + sd];
      const t = clamp((hp.y - y) / Math.max(.01, hp.y - ft.y)), wShin = sstep(.4, .6, t);
      const th = sd === 'L' ? B.thL : B.thR, sh = sd === 'L' ? B.shinL : B.shinR;
      return [[B.root, 1 - legW], [th, legW * (1 - wShin)], [sh, legW * wShin]];
    }
    // 身体：头 / 上身（绕腰摆） / 胯
    const wHead = 1 - sstep(J.neck - Hc * .04, J.neck + Hc * .05, v);
    const wSpine = (1 - wHead) * (1 - sstep(J.waist - Hc * .05, J.waist + Hc * .05, v));
    return [[B.head, wHead], [B.spine, wSpine], [B.root, 1 - wHead - wSpine]];
  };
  const addV = (u, v, z) => {
    pos.push(X(u), Y(v), z); uv.push((u + .5) / GW, 1 - (v + .5) / GH);
    const w = weightsAt(u, v).filter(a => a[1] > 1e-4); let tot = 0; for (const a of w) tot += a[1];
    for (let k = 0; k < 4; k++) { si.push(w[k] ? w[k][0] : 0); sw.push(w[k] ? w[k][1] / tot : 0); }
  };
  for (let v = 0; v < GH; v++) for (let u = 0; u < GW; u++) { const i = v * GW + u; if (m[i]) { idx[i] = pos.length / 3; addV(u, v, zOf(i)); } }
  const nF = pos.length / 3;
  for (let v = 0; v < GH; v++) for (let u = 0; u < GW; u++) { const i = v * GW + u; if (m[i]) addV(u, v, -zOf(i) * .8); }
  const ind = [];
  for (let v = 0; v < GH - 1; v++) for (let u = 0; u < GW - 1; u++) {
    const a = idx[v * GW + u], b = idx[v * GW + u + 1], c = idx[(v + 1) * GW + u], d = idx[(v + 1) * GW + u + 1];
    const tri = (p, q, r) => { if (p < 0 || q < 0 || r < 0) return; ind.push(p, r, q); ind.push(p + nF, q + nF, r + nF); };
    if (a >= 0 && b >= 0 && c >= 0 && d >= 0) { tri(a, b, c); tri(b, d, c); }
    else { tri(a, b, d); tri(a, d, c); tri(a, b, c); tri(b, d, c); }
  }
  const inM = (u, v) => u >= 0 && v >= 0 && u < GW && v < GH && m[v * GW + u];
  for (let v = 0; v < GH; v++) for (let u = 0; u < GW; u++) {   // 侧面：把正反面缝起来
    if (!inM(u, v)) continue; const a = idx[v * GW + u];
    if (inM(u + 1, v) && (!inM(u, v - 1) || !inM(u + 1, v - 1))) { const b = idx[v * GW + u + 1]; ind.push(a, b, a + nF, b, b + nF, a + nF); }
    if (inM(u + 1, v) && (!inM(u, v + 1) || !inM(u + 1, v + 1))) { const b = idx[v * GW + u + 1]; ind.push(a, a + nF, b, b, a + nF, b + nF); }
    if (inM(u, v + 1) && (!inM(u - 1, v) || !inM(u - 1, v + 1))) { const b = idx[(v + 1) * GW + u]; ind.push(a, a + nF, b, b, a + nF, b + nF); }
    if (inM(u, v + 1) && (!inM(u + 1, v) || !inM(u + 1, v + 1))) { const b = idx[(v + 1) * GW + u]; ind.push(a, b, a + nF, b, b + nF, a + nF); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  const col = new Float32Array(pos.length); for (let i = 0; i < pos.length / 3; i++) { const k = i < nF ? 1 : .78; col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(ind); g.computeVertexNormals();
  return {geo:g, jt};
}

/* ---------- 5. 骨架 ---------- */
function buildSkeleton(THREE, jt) {
  const bone = (name, x, y, parent, px = 0, py = 0) => { const b = new THREE.Bone(); b.name = name; b.position.set(x - px, y - py, 0); if (parent) parent.add(b); return b; };
  const root = bone('root', 0, jt.waist.y * .82 + jt.hipL.y * .18);
  const R0 = root.position;
  const spine = bone('spine', 0, jt.waist.y, root, 0, R0.y);
  const head = bone('head', 0, jt.neck.y, spine, 0, jt.waist.y);
  const arm = sd => {
    const sh = jt['sh' + sd], el = jt['elbow' + sd];
    const ua = bone('ua' + sd, sh.x, sh.y, spine, 0, jt.waist.y), fa = bone('fa' + sd, el.x, el.y, ua, sh.x, sh.y);
    return [ua, fa];
  };
  const leg = sd => {
    const hp = jt['hip' + sd], kn = jt['knee' + sd];
    const th = bone('th' + sd, hp.x, hp.y, root, 0, R0.y), sn = bone('shin' + sd, kn.x, kn.y, th, hp.x, hp.y);
    return [th, sn];
  };
  const [uaL, faL] = arm('L'), [uaR, faR] = arm('R'), [thL, shinL] = leg('L'), [thR, shinR] = leg('R');
  const bones = [root, spine, head, uaL, faL, uaR, faR, thL, shinL, thR, shinR];
  return {bones, root, spine, head, uaL, faL, uaR, faR, thL, shinL, thR, shinR};
}

/* ---------- 6. 小人本体 ---------- */
export async function createMini(THREE, opt) {
  const {src, height = 1.7, position = new THREE.Vector3(), camera, dom, onSound = () => {}, ground = 0, lit = true, template = false} = opt;
  const img = await loadImg(src);
  const cut = cutout(img, 120, template);
  const {geo, jt} = buildGeometry(THREE, cut, height, template);
  const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height, tc = document.createElement('canvas'), tw = Math.min(1024, nw); tc.width = tw; tc.height = Math.round(tw * nh / nw);
  tc.getContext('2d').drawImage(img, 0, 0, tc.width, tc.height);
  const tex = new THREE.CanvasTexture(tc); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const mat = lit ? new THREE.MeshStandardMaterial({map:tex, vertexColors:true, roughness:.75, metalness:0, envMapIntensity:.4})
                  : new THREE.MeshBasicMaterial({map:tex, vertexColors:true});
  const SK = buildSkeleton(THREE, jt);
  const mesh = new THREE.SkinnedMesh(geo, mat); mesh.castShadow = true; mesh.frustumCulled = false;
  mesh.add(SK.root); mesh.bind(new THREE.Skeleton(SK.bones));
  const body = new THREE.Group(); body.add(mesh);           // body：负责挤压拉伸、转圈
  const group = new THREE.Group(); group.add(body); group.position.copy(position);
  // 地上的圆形影子
  const sc = document.createElement('canvas'); sc.width = sc.height = 64; const sx = sc.getContext('2d'), sg = sx.createRadialGradient(32, 32, 0, 32, 32, 32);
  sg.addColorStop(0, 'rgba(0,0,0,.55)'); sg.addColorStop(1, 'rgba(0,0,0,0)'); sx.fillStyle = sg; sx.fillRect(0, 0, 64, 64);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(sc), transparent:true, depthWrite:false}));
  shadow.rotation.x = -Math.PI / 2; shadow.renderOrder = 1;
  const root = new THREE.Group(); root.add(group, shadow);
  const W = Math.abs(jt.handR.x - jt.handL.x) * .7 + height * .25;

  // 姿势参数：arm = 抬起角（0 垂下，π/2 平举，π 举过头顶）；elbow = 小臂再往上弯的角度；leg = 抬腿 0~1
  const S = {speed:1, enabled:false, mode:'idle', modeT:0, blend:null, face:null, dance:false, danceT:0, jump:null, drag:null, fall:null, vel:new THREE.Vector3(), yaw:0, home:position.clone(), squash:0,
    pose:{lean:0, bend:0, hip:0, hipX:0, twist:0, headTilt:0, headYaw:0, armL:.3, armR:.3, elbowL:0, elbowR:0, fwdL:0, fwdR:0, legL:0, legR:0, kickL:0, kickR:0, splay:0}};

  // 上臂静止时的方向（肩 → 肘），用来算“往镜头前送”该绕哪根轴转
  const restDir = {L:new THREE.Vector3(jt.elbowL.x - jt.shL.x, jt.elbowL.y - jt.shL.y, 0).normalize(), R:new THREE.Vector3(jt.elbowR.x - jt.shR.x, jt.elbowR.y - jt.shR.y, 0).normalize()};
  const _qz = new THREE.Quaternion(), _qf = new THREE.Quaternion(), _d = new THREE.Vector3(), _ax = new THREE.Vector3(), _Z = new THREE.Vector3(0, 0, 1);
  function setArm(bone, sd, rz, fwd) {   // 先在画面平面里转 rz，再顺着手臂当前的方向往镜头前（+z）送 fwd：手臂朝上、朝下、横着都是往前，不会穿进身体或脑袋
    _qz.setFromAxisAngle(_Z, rz); _d.copy(restDir[sd]).applyQuaternion(_qz);
    _ax.set(_d.y, -_d.x, 0); if (_ax.lengthSq() < 1e-6) _ax.set(1, 0, 0); _ax.normalize();
    _qf.setFromAxisAngle(_ax, fwd); bone.quaternion.copy(_qf).multiply(_qz);
  }
  const R0x = SK.root.position.x;
  function applyPose(p) {
    // 扭腰：胯（root）往一边歪、往一边拧，上身反着摆回来，看起来就是腰在扭
    SK.root.rotation.set(0, p.twist, p.hip); SK.root.position.x = R0x + p.hipX;
    SK.spine.rotation.set(p.bend, -p.twist * .75, p.lean - p.hip * 1.15);   // bend：上身往前弯腰
    SK.head.rotation.set(0, p.headYaw, p.headTilt);
    // 左臂（画面左边，伸向 -x）：抬起角变大 = 顺时针转；右臂相反。抬过肩时自动往前带一点，不然会被大头挡住
    const up = r => clamp((r - 1.2) / 1.2) * .5;
    setArm(SK.uaL, 'L', -(p.armL - jt.restL), up(p.armL) + p.fwdL); SK.faL.rotation.z = -p.elbowL;
    setArm(SK.uaR, 'R', p.armR - jt.restR, up(p.armR) + p.fwdR); SK.faR.rotation.z = p.elbowR;
    // 腿：大腿往前抬、小腿往回弯；splay 让两腿往外撇；胯歪的时候腿反着转，脚还踩在原地
    SK.thL.rotation.set(-p.legL * 1.1 - p.kickL, 0, -p.splay - p.hip); SK.shinL.rotation.x = p.legL * 1.9;
    SK.thR.rotation.set(-p.legR * 1.1 - p.kickR, 0, p.splay - p.hip); SK.shinR.rotation.x = p.legR * 1.9;
  }

  /* ---- 动作 ---- */
  const BPM = 120, beat = 60 / BPM;
  function reset(p) { p.lean = p.bend = p.hip = p.hipX = p.twist = p.headTilt = p.headYaw = 0; p.elbowL = p.elbowR = p.fwdL = p.fwdR = 0; p.legL = p.legR = p.kickL = p.kickR = p.splay = 0; }
  // 一拍里的“甩”：很快甩上去、停一下、再收回（0→1→0）
  const snap = k => k < .3 ? 1 - Math.pow(1 - k / .3, 3) : k < .62 ? 1 : 1 - Math.pow((k - .62) / .38, 2);
  /* 刀马刀马：一只手叉腰；另一只手先伸到对侧肩膀，然后一边“拨”手腕（小臂快速上下抖），一边斜着往下放到自己这一侧，
     再伸回肩膀重来。一组 2 拍（1 秒）；做 4 组后换手。
     注意：画面左边那只手是吉祥物自己的右手。默认“左手叉腰、右手拨”，也就是画面右边叉腰、画面左边那只手拨。 */
  /* 刀马刀马：一组 4 拍——
     第 1 拍：手伸到对侧肩膀上方；第 2 拍：拨一下（手腕一甩，手往下落一截）；第 3 拍：再拨一下（再落一截）；第 4 拍：手放回腰侧。
     另一只手一直叉腰，胯每拍往一边甩。两组后换手。 */
  function daoma(b, p, out) {
    const cyc = Math.floor(b / 4), u = b % 4, mir = Math.floor(cyc / 2) % 2 === 1;
    const A = mir ? 'R' : 'L', H = mir ? 'L' : 'R', side = mir ? -1 : 1;   // A：拨的那只手；H：叉腰那只手
    const TOP = {arm:-1.72, el:-.75, fwd:.72}, LOW = {arm:.5, el:-.35, fwd:.35};   // 顶点：手在对侧肩膀上方、头边
    const ss = (a, c, x) => { const t = clamp((x - a) / (c - a)); return t * t * (3 - 2 * t); };
    // 拨：拍点上手先往外一甩，紧接着“唰”地往回拨（拨过头一点），再停稳——一出一回，不是一直晃
    const flick = a => { const t = (u - a) / .5; if (t <= 0 || t >= 1) return 0;
      if (t < .28) return Math.sin(t / .28 * Math.PI / 2);                 // 往外甩
      if (t < .5) return lerp(1, -.55, 1 - Math.pow(1 - (t - .28) / .22, 2));  // 往回拨
      return -.55 * (1 - ss(.5, 1, t)); };                                  // 停稳
    // 手的位置：0 = 对侧肩膀上方（头边），1 = 腰侧。第 1 拍伸上去，第 2 拍拨完落到肩膀高，第 3 拍拨完略低一点，第 4 拍放回去
    const up = 1 - Math.pow(1 - clamp(u / .4), 3);
    const k = u < 1 ? 1 - up : .16 * ss(1.3, 1.6, u) + .16 * ss(2.3, 2.6, u) + .68 * ss(3, 3.45, u);
    const arm = lerp(TOP.arm, LOW.arm, k), fwd = lerp(TOP.fwd, LOW.fwd, k) + Math.sin(k * Math.PI) * .22;
    const fl = flick(1) + flick(2);
    const el = lerp(TOP.el, LOW.el, k) + .62 * fl;
    p['arm' + A] = arm; p['fwd' + A] = fwd; p['elbow' + A] = el;
    p['arm' + H] = .66; p['fwd' + H] = .35; p['elbow' + H] = -1.35;                 // 叉腰：手搭在胯侧，往前一点不陷进去
    // 扭腰：每拍胯往一边甩过去停一下，上身反着回来（S 形），膝盖跟着颠
    const s0 = Math.sin(b * Math.PI), sway = Math.sign(s0) * Math.pow(Math.abs(s0), .55), bounce = Math.abs(s0);
    p.hip = .27 * sway; p.twist = .36 * sway; p.hipX = .07 * sway;
    const reach = 1 - k;
    p.lean = side * .12 * reach; p.headTilt = -side * .14 * reach - .06 * sway + .05 * fl; p.headYaw = side * .15 * reach;   // 拨的时候头跟着点一下
    p.legL = .12 + .3 * Math.max(0, sway); p.legR = .12 + .3 * Math.max(0, -sway);
    out.x = 0; out.y = 0; out.spin = side * .34 * reach; out.sq = -.05 * bounce;   // 手伸上去时身子侧过去
  }
  // 扎马步：两腿往外撇、身子压低，两臂平举，小臂跟着半拍上下抖
  function squat(b, p, out) {
    const k = b % 1, f = Math.sin(b * Math.PI * 2);
    p.splay = .38; p.legL = p.legR = .35; p.armL = p.armR = 1.45 + .08 * Math.sin(b * Math.PI);
    p.elbowL = .45 * f; p.elbowR = -.45 * f; p.lean = Math.sin(b * Math.PI) * .06; p.headTilt = -p.lean * 1.5;
    out.x = 0; out.y = 0; out.spin = 0; out.sq = -.16 - .05 * Math.abs(Math.sin(k * Math.PI));
  }
  // 高抬腿：左右轮流把膝盖抬高，对侧手臂往上摆，小跳
  function knees(b, p, out) {
    const n = Math.floor(b), k = b - n, L = n % 2 === 0, up = Math.sin(k * Math.PI);
    p['leg' + (L ? 'L' : 'R')] = .95 * up; p['leg' + (L ? 'R' : 'L')] = .05;
    p['arm' + (L ? 'R' : 'L')] = .4 + 1.2 * up; p['elbow' + (L ? 'R' : 'L')] = .9 * up; p['arm' + (L ? 'L' : 'R')] = .3; p['elbow' + (L ? 'L' : 'R')] = -.5 * up;
    p.lean = (L ? -1 : 1) * .07 * up; p.headTilt = (L ? 1 : -1) * .1 * up;
    out.x = 0; out.y = up * .16; out.spin = 0; out.sq = k < .12 || k > .88 ? -.08 : 0;
  }
  function danceMove(T, p, out) {   // 24 拍一循环：刀马 16 拍（4 组，每 2 组换一次手）→ 扎马步 4 拍 → 高抬腿 4 拍
    const b = T / beat, bar = b % 24; reset(p);
    if (bar < 16) daoma(bar, p, out); else if (bar < 20) squat(bar - 16, p, out); else knees(bar - 20, p, out);
  }
  function idleMove(t, p, out) {   // 站着：手自然垂下，呼吸、歪头，偶尔挥挥右手
    reset(p); const br = Math.sin(t * 1.6);
    p.lean = Math.sin(t * .7) * .025; p.headTilt = Math.sin(t * .55) * .07;
    p.armL = .28 + br * .04; p.armR = .28 + br * .04;
    const w = (t % 9) < 2.2 ? Math.sin(((t % 9) / 2.2) * Math.PI) : 0;
    if (w > 0) { p.armR = lerp(.28, 1.95, Math.min(1, w * 1.6)); p.elbowR = .35 + Math.sin(t * 12) * .35 * w; p.headTilt += .1 * w; }
    out.x = 0; out.y = 0; out.spin = 0; out.sq = br * .012;
  }

  /* ---- 点击 & 拎起来 ---- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), tmp = new THREE.Vector3();
  const toNDC = e => { const r = dom.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); };
  function hitTest(e) { toNDC(e); ray.setFromCamera(ndc, camera); return ray.intersectObject(mesh, false)[0]; }
  function onDown(e) {
    if (!S.enabled) return;
    mesh.computeBoundingSphere();
    const h = hitTest(e); if (!h) return;
    e.stopImmediatePropagation(); try { dom.setPointerCapture(e.pointerId); } catch (er) {}
    camera.getWorldDirection(tmp); tmp.y = 0; tmp.normalize();
    plane.setFromNormalAndCoplanarPoint(tmp, h.point);
    const local = group.parent.worldToLocal(h.point.clone());
    S.drag = {id:e.pointerId, off:group.position.clone().sub(local), x0:e.clientX, y0:e.clientY, moved:false};
    S.fall = null; S.jump = null; S.vel.set(0, 0, 0);
  }
  function onMove(e) {
    if (!S.drag || e.pointerId !== S.drag.id) { if (!S.drag && S.enabled && !matchMedia('(pointer:coarse)').matches) dom.style.cursor = hitTest(e) ? 'grab' : ''; return; }
    e.stopImmediatePropagation();
    if (Math.hypot(e.clientX - S.drag.x0, e.clientY - S.drag.y0) > 6 && !S.drag.moved) { S.drag.moved = true; onSound('lift'); }
    if (!S.drag.moved) return;
    dom.style.cursor = 'grabbing';
    toNDC(e); ray.setFromCamera(ndc, camera);
    if (ray.ray.intersectPlane(plane, hit)) {
      const target = group.parent.worldToLocal(hit.clone()).add(S.drag.off); target.y = Math.max(ground + .35, target.y + .25);
      if (target.distanceTo(S.home) > 9) target.sub(S.home).setLength(9).add(S.home);
      group.position.copy(target);
    }
  }
  function onUp(e) {
    if (!S.drag || e.pointerId !== S.drag.id) return;
    e.stopImmediatePropagation(); try { dom.releasePointerCapture(e.pointerId); } catch (er) {}
    const d = S.drag; S.drag = null; dom.style.cursor = '';
    if (!d.moved) { tap(); return; }
    S.fall = {vy:S.vel.y, vx:S.vel.x, vz:S.vel.z}; onSound('drop');
  }
  dom.addEventListener('pointerdown', onDown, true);
  dom.addEventListener('pointermove', onMove, true);
  dom.addEventListener('pointerup', onUp, true);
  dom.addEventListener('pointercancel', onUp, true);
  function tap() { if (S.jump || S.fall) return; S.jump = {t:0, spin:Math.random() < .5 ? 1 : -1}; onSound('boing'); }

  /* ---- 每帧 ---- */
  const out = {x:0, y:0, spin:0, sq:0, lie:0, roll:0, tilt:0}, prev = new THREE.Vector3();
  /* ---- 各种“状态”：像一个活人，不只是跳舞（参考视频：挠头、张开手臂像飞机、躺地上蹬腿打滚、跺脚生气、张开双臂转圈） ---- */
  function clapMove(T, p, out) {   // 鼓掌：手在胸前一开一合，跟着拍子小颠，头一点一点
    const c = Math.abs(Math.sin(T * Math.PI * 2.6)), hit = Math.pow(1 - c, 6);
    p.armL = p.armR = .32 + .38 * c; p.fwdL = p.fwdR = .95; p.elbowL = p.elbowR = -1.75 + .35 * c;
    p.headTilt = Math.sin(T * 2.6) * .12; p.lean = Math.sin(T * 1.3) * .05; p.legL = p.legR = .1 + .12 * hit;
    out.x = 0; out.y = .03 * hit; out.spin = Math.sin(T * .9) * .12; out.sq = -.05 * hit;
  }
  function planeMove(T, p, out) {   // 张开双臂像小飞机，左右压弯，手臂上下扇，小碎步
    const bank = Math.sin(T * 1.25);
    p.armL = 1.55 + .18 * Math.sin(T * 5) - bank * .25; p.armR = 1.55 + .18 * Math.sin(T * 5 + 1) + bank * .25; p.elbowL = p.elbowR = .1;
    p.lean = -bank * .12; p.headTilt = bank * .18; p.legL = Math.max(0, Math.sin(T * 9)) * .3; p.legR = Math.max(0, -Math.sin(T * 9)) * .3;
    out.x = Math.sin(T * .62) * .25; out.y = Math.abs(Math.sin(T * 9)) * .03; out.spin = Math.sin(T * .62) * .8; out.sq = 0; out.tilt = bank * .32;
  }
  function tantrumMove(T, p, out) {   // 躺在地上蹬腿、乱挥手，左右滚，时不时整个滚一圈
    p.legL = .45 + .45 * Math.sin(T * 9); p.legR = .45 + .45 * Math.sin(T * 9 + Math.PI); p.kickL = p.kickR = .15;
    p.armL = 1.4 + .7 * Math.sin(T * 7); p.armR = 1.4 + .7 * Math.sin(T * 7 + 2.2); p.elbowL = .5 + .4 * Math.sin(T * 8); p.elbowR = .5 + .4 * Math.sin(T * 8 + 1);
    p.headYaw = Math.sin(T * 6) * .35;
    const ph = T % 3.4, full = ph < .9 ? (1 - Math.cos(ph / .9 * Math.PI)) / 2 * Math.PI * 2 : 0;
    out.x = 0; out.y = 0; out.spin = 0; out.sq = 0; out.lie = 1; out.roll = Math.sin(T * 2.3) * .45 + full;
  }
  function scratchMove(T, p, out) {   // 挠头：一只手绕到脑后挠，歪头，另一只手叉腰，身体重心换来换去
    p.armR = 2.55; p.elbowR = 1.55 + Math.sin(T * 14) * .16; p.fwdR = .2; p.armL = .64; p.fwdL = .3; p.elbowL = -1.35;
    p.headTilt = .22 + Math.sin(T * 1.5) * .05; p.headYaw = -.15; p.hip = Math.sin(T * 1.1) * .08; p.legL = .1 + Math.max(0, Math.sin(T * 1.1)) * .15;
    out.x = 0; out.y = 0; out.spin = .12; out.sq = 0;
  }
  function angryMove(T, p, out) {   // 生气跺脚：两手攥拳往下撑开，左右脚轮流跺，摇头
    const st = Math.sin(T * 6.5);
    p.armL = p.armR = .62; p.elbowL = p.elbowR = .55; p.fwdL = p.fwdR = .1;
    p.legL = Math.max(0, st) * .5; p.legR = Math.max(0, -st) * .5; p.lean = st * .05; p.headYaw = Math.sin(T * 9) * .28; p.headTilt = -.08;
    out.x = 0; out.y = 0; out.spin = 0; out.sq = -.08 * Math.pow(Math.abs(Math.cos(T * 6.5)), 8);
  }
  function spreadMove(T, p, out) {   // 先两手在胸前交叉，再“唰”地张开平举，慢慢原地转一圈（棒棒棒）
    const open = clamp((T - .7) / .35), k = open * open * (3 - 2 * open);
    p.armL = lerp(-.45, 1.58, k); p.armR = lerp(-.45, 1.58, k); p.fwdL = p.fwdR = .9 * (1 - k); p.elbowL = p.elbowR = lerp(-.4, .05, k);
    p.headTilt = .1 * k; p.legL = p.legR = .08;
    out.x = 0; out.y = Math.abs(Math.sin(T * 4)) * .02 * k; out.spin = Math.max(0, T - 1.1) * 1.3; out.sq = 0;
  }
  const hipY = (jt.hipL.y + jt.hipR.y) / 2;
  function sitMove(T, p, out) {   // 坐在地上：两腿往前伸、晃脚，两手在身后撑地，东张西望
    p.kickL = 1.45 + Math.sin(T * 2.4) * .14; p.kickR = 1.45 + Math.sin(T * 2.4 + 1.6) * .14; p.legL = p.legR = 0;
    p.armL = p.armR = .42; p.fwdL = p.fwdR = -.55; p.elbowL = p.elbowR = 0;
    p.headYaw = Math.sin(T * .6) * .45; p.headTilt = Math.sin(T * .9) * .1; p.lean = Math.sin(T * .5) * .05;
    out.x = 0; out.y = -hipY * .88; out.spin = 0; out.sq = 0;
  }
  function highfiveMove(T, p, out) {   // 击掌：抬手 → 啪地拍一下 → 两个人一起蹦起来欢呼
    const raise = clamp(T / .35), slap = T > .35 && T < .55 ? Math.sin((T - .35) / .2 * Math.PI) : 0, hop = T > .55 && T < 1.15 ? Math.sin((T - .55) / .6 * Math.PI) : 0;
    p.armL = lerp(.3, 2.55, raise) + slap * .2; p.elbowL = .15 + slap * .35; p.fwdL = .35 + slap * .6;
    p.armR = T > .55 ? .3 + 2.1 * hop + .2 : .3; p.elbowR = .2 * hop; p.headTilt = .12 * raise; p.legL = p.legR = .35 * hop; p.splay = .15 * hop;
    out.x = 0; out.y = .55 * hop; out.spin = 0; out.sq = T > 1.1 && T < 1.3 ? -.12 : 0;
    if (T > 1.3) { clapMove(T, p, out); }   // 拍完了开心地鼓掌
  }
  function pokeMove(T, p, out) {   // 戳一戳（参考视频“哎哟你别打了”）：弯腰，手一下一下往下戳
    const k = Math.abs(Math.sin(T * 5.5));
    p.bend = .6; p.armL = .35 + .45 * k; p.fwdL = 1.05; p.elbowL = -.25 - .25 * k; p.armR = .45; p.elbowR = -1.3; p.fwdR = .3;
    p.headTilt = .1 + Math.sin(T * 3) * .06; p.legL = p.legR = .22; p.hip = Math.sin(T * 2.2) * .06;
    out.x = 0; out.y = 0; out.spin = 0; out.sq = -.04 * k;
  }
  const MOVES = {highfive:highfiveMove, poke:pokeMove, dance:(T, p, o) => danceMove(T, p, o), clap:clapMove, plane:planeMove, tantrum:tantrumMove, scratch:scratchMove, angry:angryMove, spread:spreadMove, sit:sitMove};
  const POSE_KEYS = ['lean', 'bend', 'hip', 'hipX', 'twist', 'headTilt', 'headYaw', 'armL', 'armR', 'elbowL', 'elbowR', 'fwdL', 'fwdR', 'legL', 'legR', 'kickL', 'kickR', 'splay'];
  const OUT_KEYS = ['x', 'y', 'spin', 'sq', 'lie', 'roll', 'tilt'];
  const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0), _X = new THREE.Vector3(1, 0, 0), _Zb = new THREE.Vector3(0, 0, 1);
  function update(t, dt) {
    const p = S.pose;
    prev.copy(group.position);
    if (S.drag && S.drag.moved) {   // 被拎着：手举起乱挥，两腿乱蹬，身体随拖动方向晃
      const v = S.vel; reset(p);
      p.lean = clamp(-v.x * .1, -.5, .5); p.headTilt = Math.sin(t * 9) * .12 - p.lean * .4; p.headYaw = Math.sin(t * 5) * .15;
      p.armL = 2.0 + Math.sin(t * 14) * .3; p.armR = 2.0 + Math.sin(t * 14 + 1) * .3; p.elbowL = p.elbowR = .25 + Math.sin(t * 11) * .25;
      p.legL = .35 + Math.sin(t * 16) * .35; p.legR = .35 + Math.sin(t * 16 + Math.PI) * .35; p.splay = .15;
      body.rotation.z = lerp(body.rotation.z, clamp(-v.x * .08, -.5, .5), .2); body.scale.set(1, 1, 1);
    } else if (S.fall) {            // 掉下来：重力，落地弹两下
      const F = S.fall; F.vy -= 22 * dt; group.position.x += F.vx * dt; group.position.z += F.vz * dt; group.position.y += F.vy * dt;
      F.vx *= .98; F.vz *= .98; reset(p);
      p.armL = p.armR = 1.95; p.elbowL = p.elbowR = .2; p.legL = .4; p.legR = .2; p.splay = .25; p.headTilt = Math.sin(t * 10) * .1;
      if (group.position.y <= ground) {
        group.position.y = ground;
        if (Math.abs(F.vy) > 3) { S.squash = clamp(Math.abs(F.vy) * .03, 0, .35); F.vy = -F.vy * .38; onSound('land'); }
        else { S.fall = null; S.squash = .2; }
      }
      body.rotation.z *= .85;
    } else if (S.jump) {            // 点一下：蹦起来转一圈
      const J = S.jump; J.t += dt; const k = J.t / .9;
      if (k >= 1) { S.jump = null; S.squash = .22; }
      else { const h = Math.sin(k * Math.PI); reset(p); body.rotation.y = J.spin * k * k * (3 - 2 * k) * Math.PI * 2;
        p.armL = p.armR = .3 + 1.75 * h; p.elbowL = p.elbowR = .2 * h; p.legL = p.legR = h * .45; p.splay = h * .2; p.headTilt = .15 * h;
        group.position.y = ground + h * .9; }
    } else {
      S.modeT += dt; if (S.mode === 'dance') S.danceT += dt;
      out.lie = out.roll = out.tilt = 0;
      const mv = MOVES[S.mode]; if (mv) { reset(p); mv(S.mode === 'dance' ? S.danceT : S.modeT, p, out); } else idleMove(t, p, out);
      const back = tmp.copy(S.home).sub(group.position); back.y = 0;   // 走向目标位置（原位，或者外面安排的“去玩”的地方）
      const lying = out.lie > .01 || S.mode === 'sit', dist = back.length();
      if (dist > .05 && !lying) { group.position.addScaledVector(back, Math.min(1, dt * (S.mode === 'dance' ? .8 : 1.1) * S.speed));
        const w = clamp(dist / .4);   // 走路：两腿交替、手跟着摆
        const f = 10 + (S.speed - 1) * 4, sw = S.speed > 1.5 ? .7 : .5;   // 跑起来腿和手摆得更快更大
        p.legL = lerp(p.legL, Math.max(0, Math.sin(t * f)) * sw, w); p.legR = lerp(p.legR, Math.max(0, -Math.sin(t * f)) * sw, w);
        p.armL = lerp(p.armL, .3 + Math.max(0, -Math.sin(t * f)) * sw * 1.2, w); p.armR = lerp(p.armR, .3 + Math.max(0, Math.sin(t * f)) * sw * 1.2, w);
        if (S.speed > 1.5) { p.bend = lerp(p.bend, .18, w); out.y += Math.abs(Math.sin(t * f)) * .06 * w; } }
      // 换状态时平滑过渡（比如从站着慢慢躺下）
      if (S.blend) { S.blend.t += dt; const k0 = clamp(S.blend.t / .6), k = k0 * k0 * (3 - 2 * k0);
        for (const key of POSE_KEYS) p[key] = lerp(S.blend.p[key], p[key], k); for (const key of OUT_KEYS) out[key] = lerp(S.blend.o[key], out[key], k);
        if (k0 >= 1) S.blend = null; }
      group.position.y = ground + out.y + out.lie * .2; body.position.x = out.x;
      // 身体朝向：先转 spin，再往后躺 lie，再绕身体长轴滚 roll，再左右歪 tilt
      body.quaternion.setFromAxisAngle(_Y, out.spin).multiply(_q1.setFromAxisAngle(_X, -out.lie * Math.PI / 2)).multiply(_q2.setFromAxisAngle(_Y, out.roll));
      body.quaternion.multiply(_q1.setFromAxisAngle(_Zb, out.tilt));
      body.scale.set(1 - out.sq * .5, 1 + out.sq, 1 - out.sq * .5);
    }
    if (S.squash > .001) { body.scale.set(1 + S.squash * .6, 1 - S.squash, 1 + S.squash * .6); S.squash *= Math.pow(.02, dt); }
    if (dt > 0) S.vel.lerp(tmp.copy(group.position).sub(prev).divideScalar(dt), .35);
    // 慢慢转向镜头（照片鼓出来的，正面最好看）
    const wp = group.getWorldPosition(tmp), mvx = S.vel.x, mvz = S.vel.z, walking = Math.hypot(mvx, mvz) > .35 && !S.drag && !S.fall;
    // 平时面向镜头；走路时面朝走的方向；躺下/坐下时按外面给的朝向（背对树，躺下去不会插进树里）
    const want = S.face != null && !S.drag ? S.face : walking ? Math.atan2(mvx, mvz) : Math.atan2(camera.position.x - wp.x, camera.position.z - wp.z);
    let dy = want - S.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); S.yaw += dy * Math.min(1, dt * 3); group.rotation.y = S.yaw;
    applyPose(p);
    const hgt = group.position.y - ground; shadow.position.set(group.position.x, ground + .012, group.position.z);
    const ss = W / (1 + hgt * .5); shadow.scale.set(ss, ss * .6, 1); shadow.material.opacity = clamp(1 - hgt * .25, .15, 1);
  }

  return {
    group:root, mesh, update, tap, joints:jt, skeleton:SK,
    setDance(on) { this.setMode(on ? 'dance' : 'idle'); S.danceT = 0; },
    setMode(m, {face = null, danceT = null} = {}) {   // 换状态：记下当前姿势，0.6 秒内平滑过渡过去
      if (m === S.mode && face === S.face && danceT == null) return;
      S.blend = {t:0, p:{...S.pose}, o:{...out}}; S.mode = m; S.modeT = 0; S.dance = m === 'dance'; S.face = face;
      if (m === 'dance') S.danceT = danceT ?? Math.random() * 6;   // 各跳各的拍子；一起跳的时候给同一个起点
    },
    set speed(v) { S.speed = v; }, get speed() { return S.speed; },
    get mode() { return S.mode; },
    launch(from, v) { group.position.copy(from); S.jump = null; S.drag = null; S.fall = {vx:v.x, vy:v.y, vz:v.z}; },   // 从某处抛出来（贺卡里蹦出来）
    get dancing() { return S.dance; },
    get busy() { return !!S.drag; },
    setHome(v) { S.home.copy(v); },
    get pos() { return group.position; },          // 当前站的位置（会被外面推出树外）
    get airborne() { return !!(S.drag || S.fall || S.jump); },
    set enabled(v) { S.enabled = !!v; }, get enabled() { return S.enabled; },
    destroy() {
      dom.removeEventListener('pointerdown', onDown, true); dom.removeEventListener('pointermove', onMove, true);
      dom.removeEventListener('pointerup', onUp, true); dom.removeEventListener('pointercancel', onUp, true);
      root.parent?.remove(root); geo.dispose(); mat.dispose(); tex.dispose(); shadow.geometry.dispose(); shadow.material.map.dispose(); shadow.material.dispose();
    },
  };
}

/* 小人的音效（WebAudio 合成，不占体积） */
export function miniSound(ctxGetter) {
  return kind => {
    const a = ctxGetter(); if (!a) return; const t = a.currentTime + .01;
    const o = a.createOscillator(), g = a.createGain(); o.connect(g).connect(a.destination);
    if (kind === 'boing') { o.type = 'sine'; o.frequency.setValueAtTime(260, t); o.frequency.exponentialRampToValueAtTime(720, t + .18); o.frequency.exponentialRampToValueAtTime(380, t + .4);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.16, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .5); o.start(t); o.stop(t + .55); }
    else if (kind === 'lift') { o.type = 'triangle'; o.frequency.setValueAtTime(400, t); o.frequency.exponentialRampToValueAtTime(1100, t + .25);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.12, t + .03); g.gain.exponentialRampToValueAtTime(.0001, t + .32); o.start(t); o.stop(t + .35); }
    else if (kind === 'drop') { o.type = 'triangle'; o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(300, t + .35);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.1, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .38); o.start(t); o.stop(t + .4); }
    else { o.type = 'sine'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(70, t + .15);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.2, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + .2); o.start(t); o.stop(t + .22); }
  };
}

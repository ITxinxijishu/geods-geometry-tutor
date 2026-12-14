/**
 * GeoDSL 解析器 + 求解器 Node 测试（不依赖浏览器）
 * 运行：node test/test_geods.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const jsDir = path.join(root, 'geo_app', 'static', 'geo_app', 'js', 'geods');

const sandbox = { console };
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
const ctx = vm.createContext(sandbox);

vm.runInContext(fs.readFileSync(path.join(jsDir, 'parser.js'), 'utf8'), ctx, { filename: 'parser.js' });
vm.runInContext(fs.readFileSync(path.join(jsDir, 'solver.js'), 'utf8'), ctx, { filename: 'solver.js' });
const G = sandbox.GeoDSL;

let passed = 0, failed = 0;
function approx(a, b, tol, msg) {
  tol = tol || 0.05;
  if (Math.abs(a - b) <= tol) { passed++; }
  else { failed++; console.log('  FAIL', msg || '', 'got', a, 'want', b); }
}
function ok(cond, msg) {
  if (cond) passed++; else { failed++; console.log('  FAIL', msg || ''); }
}
function pLen(m, a, b) { return m.measures.lengths[a + b] || m.measures.lengths[b + a]; }
function pAng(m, a, b, c) { return m.measures.angles[a + b + c]; }
function pDist(m, a, b) {
  const A = m.points[a], B = m.points[b];
  return Math.hypot(A.x - B.x, A.y - B.y);
}
function pAngle(m, a, b, c) {
  const A = m.points[a], B = m.points[b], C = m.points[c];
  const u = [A.x - B.x, A.y - B.y], v = [C.x - B.x, C.y - B.y];
  return Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]) * 180 / Math.PI;
}

function run(name, text, fn) {
  console.log('== ' + name);
  const r = G.parse(text);
  r.errors.forEach(e => console.log('   [error] L' + e.line + ': ' + e.message));
  r.warnings.forEach(w => console.log('   [warn] L' + w.line + ': ' + w.message));
  if (r.errors.length) { failed += 3; console.log('  FAIL: 解析错误'); return; }
  const m = G.solve(r.program);
  m.warnings.forEach(w => console.log('   [solve-warn] ' + w));
  fn(m, r.program);
}

/* 1. 规范标准示例：等腰三角形 */
run('等腰三角形（规范示例）', `
META:
  title = "等腰三角形高的计算"
  grade = 8
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 20
DEF:
  isosceles_triangle ABC [A]
GIVEN:
  AB = AC = 10cm
  BC = 12cm
  BC horizontal
  B is_left_of C
  A is_above line BC
AUX:
  draw perpendicular from A to BC, foot D
  draw BE ⊥ AC, E on AC
MARK:
  right_angle at D of ∠ADB
  length_label BC = 12cm
  equal_mark on AB, AC
INTERACTIVE:
  toggle_aux = true
  realtime_calc = true
QUESTION:
  1: find length of AD
  2: find length of BE
  3: find area of △ABC
`, (m) => {
  approx(pLen(m, 'A', 'B'), 10, 0.05, 'AB=10');
  approx(pLen(m, 'B', 'C'), 12, 0.05, 'BC=12');
  approx(pLen(m, 'A', 'D'), 8, 0.05, 'AD=8');
  approx(pLen(m, 'B', 'E'), 9.6, 0.05, 'BE=9.6');
  approx(m.measures.areas.ABC, 48, 0.5, '面积48');
  ok(m.points.B.x < m.points.C.x, 'B在C左侧');
  ok(m.points.A.y > m.points.B.y, 'A在BC上方');
  approx(Math.abs(pAng(m, 'A', 'D', 'B')), 90, 0.5, '∠ADB=90');
  approx(Math.abs(pAngle(m, 'B', 'E', 'A')), 90, 0.5, '∠BEA=90');
  ok(m.bbox, '有包围盒');
});

/* 2. 小学：长方形 */
run('长方形周长面积（小学）', `
META:
  title = "长方形周长的计算"
  grade = 3
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 360
  auto_label = true
  scale_fit = true
  padding = 30
DEF:
  rectangle ABCD
GIVEN:
  AB = 8cm
  BC = 5cm
  AB horizontal
  A is_left_of B
  D is_above line AB
MARK:
  length_label AB = 8cm
  length_label BC = 5cm
INTERACTIVE:
  toggle_aux = true
  realtime_calc = true
QUESTION:
  1: find perimeter of ABCD
  2: find area of ABCD
`, (m) => {
  approx(pLen(m, 'A', 'B'), 8, 0.05, 'AB=8');
  approx(pLen(m, 'B', 'C'), 5, 0.05, 'BC=5');
  approx(m.measures.perimeters.ABCD, 26, 0.1, '周长26');
  approx(m.measures.areas.ABCD, 40, 0.1, '面积40');
  approx(Math.abs(pAng(m, 'A', 'B', 'C')), 90, 0.5, '∠ABC=90');
  approx(Math.abs(pAng(m, 'B', 'C', 'D')), 90, 0.5, '∠BCD=90');
});

/* 3. 初三：切线与圆 */
run('切线与圆（初三）', `
META:
  title = "切线与勾股定理综合"
  grade = 9
  type = calc
CANVAS:
  mode = auto
  width = 520
  height = 420
  auto_label = true
  scale_fit = true
  padding = 30
DEF:
  circle O [r=5]
  point P, A
  segment PO, PA
GIVEN:
  PO = 13cm
  A lies_on circle O
  PA is_tangent_to circle O at A
  PO horizontal
  P is_left_of O
  A is_above line PO
MARK:
  right_angle at A of ∠OAP
INTERACTIVE:
  toggle_aux = true
QUESTION:
  1: find length of PA
  2: find measure of ∠APO
`, (m) => {
  approx(pLen(m, 'P', 'O'), 13, 0.05, 'PO=13');
  approx(pLen(m, 'P', 'A'), 12, 0.05, 'PA=12');
  approx(m.measures.radius.O, 5, 0.05, 'r=5');
  approx(Math.abs(pAng(m, 'O', 'A', 'P')), 90, 0.5, '∠OAP=90');
  ok(m.points.A.y > m.points.P.y, 'A在上方');
});

/* 4. 正方形 + 对角线 */
run('正方形与对角线', `
META:
  title = "正方形对角线"
  grade = 8
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  square ABCD
  segment AC
GIVEN:
  AB = 4cm
  AB horizontal
  A is_left_of B
  D is_above line AB
QUESTION:
  1: find length of AC
`, (m) => {
  approx(pLen(m, 'A', 'B'), 4, 0.05, 'AB=4');
  approx(pLen(m, 'A', 'C'), 4 * Math.SQRT2, 0.05, 'AC=4√2');
  approx(m.measures.areas.ABCD, 16, 0.1, '面积16');
});

/* 5. 角度条件：已知两边与夹角 */
run('角度条件', `
META:
  title = "已知两边与夹角"
  grade = 8
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  triangle ABC
GIVEN:
  AB = 6cm
  AC = 6cm
  ∠BAC = 60°
  AB horizontal
  A is_left_of B
  C is_above line AB
QUESTION:
  1: find length of BC
`, (m) => {
  approx(pLen(m, 'A', 'B'), 6, 0.05, 'AB=6');
  approx(pLen(m, 'A', 'C'), 6, 0.05, 'AC=6');
  approx(pAng(m, 'B', 'A', 'C'), 60, 0.5, '∠BAC=60');
  approx(pLen(m, 'B', 'C'), 6, 0.05, 'BC=6');
});

/* 6. 中点与垂足派生点 */
run('派生点：中点/垂足/外心', `
META:
  title = "派生点练习"
  grade = 8
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  triangle ABC
  point midpoint(AB)
  point circumcenter(△ABC)
GIVEN:
  AB = 8cm
  BC = 10cm
  AC = 6cm
  AB horizontal
  A is_left_of B
  C is_above line AB
QUESTION:
  1: find length of CM
`, (m) => {
  approx(pLen(m, 'A', 'B'), 8, 0.05, 'AB=8');
  approx(pLen(m, 'B', 'C'), 10, 0.05, 'BC=10');
  approx(pLen(m, 'A', 'C'), 6, 0.05, 'AC=6');
  const M = m.points['midpoint(AB)'];
  ok(Math.abs(M.x - (m.points.A.x + m.points.B.x) / 2) < 0.05, '中点x');
  const O = m.points['circumcenter(△ABC)'];
  const dA = Math.hypot(O.x - m.points.A.x, O.y - m.points.A.y);
  const dB = Math.hypot(O.x - m.points.B.x, O.y - m.points.B.y);
  approx(dA, dB, 0.05, '外心等距');
});

/* 7. 坐标模式 */
run('坐标模式', `
META:
  title = "坐标三角形"
  grade = 7
  type = calc
CANVAS:
  mode = coordinate
  width = 500
  height = 400
  x_range = [-6, 6]
  y_range = [-4, 6]
  grid = true
  axis = true
  scale_fit = true
  padding = 20
DEF:
  triangle ABC
GIVEN:
  A = (0, 0)
  B = (4, 0)
  C = (2, 3)
QUESTION:
  1: find area of △ABC
`, (m) => {
  approx(m.points.B.x, 4, 1e-9, 'B.x=4');
  approx(m.points.C.y, 3, 1e-9, 'C.y=3');
  approx(m.measures.areas.ABC, 6, 1e-6, '面积6');
});

/* 8. 旋转与平移变换 */
run('旋转与平移', `
META:
  title = "图形变换"
  grade = 9
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  triangle ABC
  point A', B', D, E, F
  vector AD
GIVEN:
  AB = 4cm
  BC = 5cm
  AC = 6cm
  AB horizontal
  A is_left_of B
  C is_above line AB
  △ABC rotate around C by 60° to △A'B'C
  △ABC translate by vector AD to △DEF
QUESTION:
  1: prove △ABC ≅ △A'B'C
`, (m) => {
  approx(pLen(m, "A'", 'C'), pLen(m, 'A', 'C'), 0.05, '|A\'C|=|AC|');
  approx(pLen(m, 'D', 'E'), pLen(m, 'A', 'B'), 0.05, 'DE=AB');
  approx(pAng(m, 'A', 'C', "A'"), 60, 0.5, '∠ACA\'=60');
});

/* 9. 比例分割 */
run('比例分割 divide', `
META:
  title = "定比分点"
  grade = 8
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  triangle ABC
  point divide(AB, 2:3)
GIVEN:
  AB = 10cm
  BC = 8cm
  AC = 6cm
  AB horizontal
  A is_left_of B
  C is_above line AB
QUESTION:
  1: find length of AD
`, (m) => {
  const D = m.points['divide(AB, 2:3)'];
  approx(Math.hypot(D.x - m.points.A.x, D.y - m.points.A.y), 4, 0.05, 'AD=4');
  approx(Math.hypot(m.points.B.x - D.x, m.points.B.y - D.y), 6, 0.05, 'DB=6');
});

/* 10. 正五边形 */
run('正五边形', `
META:
  title = "正五边形"
  grade = 9
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  regular_polygon ABCDE [n=5]
GIVEN:
  AB = 3cm
  AB horizontal
  A is_left_of B
  C is_above line AB
QUESTION:
  1: find perimeter of ABCDE
`, (m) => {
  approx(pLen(m, 'A', 'B'), 3, 0.05, 'AB=3');
  approx(pLen(m, 'B', 'C'), 3, 0.05, 'BC=3');
  approx(pLen(m, 'D', 'E'), 3, 0.05, 'DE=3');
  approx(m.measures.perimeters.ABCDE, 15, 0.1, '周长15');
  approx(pAng(m, 'A', 'B', 'C'), 108, 1.0, '内角108');
});

/* 11. 面积与周长条件 */
run('面积/周长条件', `
META:
  title = "面积条件求高"
  grade = 5
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  triangle ABC
GIVEN:
  AB = 6cm
  area(△ABC) = 12cm²
  AB horizontal
  A is_left_of B
  C is_above line AB
QUESTION:
  1: find area of △ABC
`, (m) => {
  approx(m.measures.areas.ABC, 12, 0.05, '面积12');
  approx(pLen(m, 'A', 'B'), 6, 0.05, 'AB=6');
});

/* 12. 点在线上 + 角等量 */
run('点在线上与角关系', `
META:
  title = "角平分线"
  grade = 7
  type = calc
CANVAS:
  mode = auto
  width = 500
  height = 400
  auto_label = true
  scale_fit = true
  padding = 25
DEF:
  triangle ABC
  point D
  segment AD
GIVEN:
  AB = 6cm
  AC = 8cm
  BC = 10cm
  D lies_on segment BC
  ∠BAD = ∠DAC
  BC horizontal
  B is_left_of C
  A is_above line BC
QUESTION:
  1: find ratio of BD to DC
`, (m) => {
  approx(pAng(m, 'B', 'A', 'D'), pAng(m, 'D', 'A', 'C'), 0.5, '角平分');
  const t = (m.points.D.x - m.points.B.x) / (m.points.C.x - m.points.B.x);
  ok(t > 0 && t < 1, 'D在线段BC上');
  approx(pDist(m, 'B', 'D'), 10 * 6 / 14, 0.1, 'BD=60/14');
});

console.log('----------------------------------');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed ? 1 : 0);

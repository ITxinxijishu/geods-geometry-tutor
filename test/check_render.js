'use strict';
// 渲染器冒烟测试：用最小 DOM 桩在 Node 中执行 render()，捕获运行时错误
const fs = require('fs'), vm = require('vm');

/* ---- 最小 DOM 桩 ---- */
function FakeNode(tag) {
  this.tagName = tag;
  this.attributes = {};
  this.children = [];
  this.style = { setProperty: function () {}, removeProperty: function () {} };
  this.textContent = '';
  this.firstChild = null;
  this.classList = {
    _set: {},
    add: function (c) { this._set[c] = true; },
    remove: function (c) { delete this._set[c]; },
    contains: function (c) { return !!this._set[c]; },
    toggle: function (c) { this._set[c] = !this._set[c]; }
  };
}
FakeNode.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); };
FakeNode.prototype.getAttribute = function (k) { return this.attributes[k]; };
FakeNode.prototype.appendChild = function (c) {
  this.children.push(c);
  this.firstChild = this.children[0] || null;
  return c;
};
FakeNode.prototype.removeChild = function (c) {
  var i = this.children.indexOf(c);
  if (i >= 0) this.children.splice(i, 1);
  this.firstChild = this.children[0] || null;
  return c;
};
function findClass(root, cls) {
  if (root.attributes && root.attributes.class && String(root.attributes.class).indexOf(cls) >= 0) return root;
  for (var i = 0; i < root.children.length; i++) {
    var r = findClass(root.children[i], cls);
    if (r) return r;
  }
  return null;
}
function allClass(root, cls, out) {
  out = out || [];
  if (root.attributes && root.attributes.class && String(root.attributes.class).indexOf(cls) >= 0) out.push(root);
  root.children.forEach(function (c) { allClass(c, cls, out); });
  return out;
}
FakeNode.prototype.querySelector = function (sel) {
  if (sel === '.g-aux') return findClass(this, 'g-aux');
  if (sel === '.hl') return null;
  return findClass(this, sel.slice(1));
};
FakeNode.prototype.querySelectorAll = function (sel) {
  if (sel === '.hl') {
    var arr = allClass(this, 'hl');
    arr.forEach = Array.prototype.forEach;
    return arr;
  }
  return [];
};
FakeNode.prototype.viewBox = { baseVal: { x: 0, y: 0, width: 10, height: 10 } };
FakeNode.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, width: 500, height: 400 }; };
const document = {
  createElementNS: function (ns, tag) { return new FakeNode(tag); }
};

const s = { console, document };
s.globalThis = s; s.window = s;
const c = vm.createContext(s);
['parser.js', 'solver.js', 'renderer.js', 'geods.js', 'examples.js'].forEach(function (f) {
  vm.runInContext(fs.readFileSync('geo_app/static/geo_app/js/geods/' + f, 'utf8'), c, { filename: f });
});
const G = s.GeoDSL;
const Ex = s.GeoExamples;

let pass = 0, fail = 0;
function countTags(root, tag) {
  var n = 0;
  (function walk(node) {
    if (node.tagName === tag) n++;
    node.children.forEach(walk);
  })(root);
  return n;
}
function allTexts(root, out) {
  out = out || [];
  (function walk(node) {
    if (node.tagName === 'text' && node.textContent) out.push(node.textContent);
    node.children.forEach(walk);
  })(root);
  return out;
}

function smoke(name, geodsl) {
  const r = G.parse(geodsl);
  if (r.errors.length) { fail++; console.log('  FAIL', name, '解析:', r.errors[0].message); return; }
  const m = G.solve(r.program);
  const out = G.render(m, r.program, { auxVisible: true });
  if (!out.svg) { fail++; console.log('  FAIL', name, '渲染:', out.error); return; }
  const texts = allTexts(out.svg);
  const hasLabel = texts.some(function (t) { return /[A-Z'△]/.test(t); });
  pass++;
  console.log('  OK', name, '| svg 节点数', countTags(out.svg, '*') < 0 ? 0 : '', '| text 标签', texts.length, '| 标签示例:', JSON.stringify(texts.slice(0, 5)));
  if (!hasLabel) { fail++; console.log('  FAIL', name, '缺少点标签'); }
  // 高亮调用
  try {
    out.setHighlight(['AB', '∠ABC', 'O', '不存在的元素']);
    out.setHighlight([]);
  } catch (e) { fail++; console.log('  FAIL', name, 'setHighlight 异常:', e.message); }
  // 辅助线切换
  try { out.setAux(false); out.setAux(true); } catch (e) { fail++; console.log('  FAIL', name, 'setAux 异常:', e.message); }
}

console.log('== 渲染器冒烟测试');
Ex.list.forEach(function (ex) { smoke(ex.title, ex.geodsl); });
const ai = [
  'META:', '  title = "全等三角形性质求线段长度"', '  grade = 8', '  type = calc',
  'CANVAS:', '  mode = auto', '  width = 560', '  height = 420', '  auto_label = true',
  '  scale_fit = true', '  padding = 24',
  'DEF:', '  triangle ABC', '  point D', '  point E', '  segment BD', '  segment CE', '  segment DE',
  'GIVEN:', '  AB = AC = 8cm', '  BC = 6cm', '  BC horizontal', '  B is_left_of C',
  '  A is_above line BC', '  D lies_on segment AB', '  E lies_on segment AC', '  AD = AE = 3cm', '  DE // BC',
  'AUX:', '  connect B to E', '  connect C to D',
  'MARK:', '  equal_mark on AB, AC', '  equal_mark on AD, AE [level=2]',
  '  length_label AB = 8cm', '  length_label BC = 6cm', '  length_label AD = 3cm',
  '  parallel_mark on DE, BC',
  'INTERACTIVE:', '  toggle_aux = true', '  realtime_calc = true',
  'QUESTION:', '  1: find length of DE', '  2: find length of BD', '  3: find length of CE'
].join('\n');
smoke('AI 风格题（全等/相似）', ai);
smoke('坐标模式+网格', [
  'META:', '  title = "坐标"', '  grade = 7', '  type = calc',
  'CANVAS:', '  mode = coordinate', '  width = 500', '  height = 400',
  '  x_range = [-6, 6]', '  y_range = [-4, 6]', '  grid = true', '  axis = true',
  '  scale_fit = true', '  padding = 20',
  'DEF:', '  triangle ABC', '  point midpoint(AB)',
  'GIVEN:', '  A = (0, 0)', '  B = (4, 0)', '  C = (2, 3)',
  'MARK:', '  right_angle at C of ∠ACB', '  equal_mark on AC, BC',
  '  length_label AB = 4cm', '  angle_label ∠BAC = 60°', '  area_label △ABC = 6cm²',
  'INTERACTIVE:', '  draggable = [C]', '  toggle_aux = true', '  realtime_calc = true',
  'QUESTION:', '  1: find area of △ABC'
].join('\n'));

console.log('----------------------------------');
console.log('渲染器冒烟测试:', pass, '通过,', fail, '失败');
process.exit(fail ? 1 : 0);

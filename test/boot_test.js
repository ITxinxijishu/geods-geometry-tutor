'use strict';
// 完整启动模拟测试：用通用 DOM 桩在 Node 中执行整个前端，捕获真实浏览器里的运行时错误。
// 场景 A：API 正常 → 下拉从接口填充；
// 场景 B：/api/topics 失败 → 重试后从本地兜底目录填充（下拉永不空白）。
const fs = require('fs'), vm = require('vm');

/* ================= 通用 DOM 桩 ================= */
function classSet() {
  const set = {};
  return {
    _set: set,
    add: function (c) { set[c] = true; },
    remove: function (c) { delete set[c]; },
    contains: function (c) { return !!set[c]; },
    toggle: function (c, force) {
      if (force === undefined) { if (set[c]) delete set[c]; else set[c] = true; return !!set[c]; }
      if (force) set[c] = true; else delete set[c];
      return !!set[c];
    }
  };
}

function FakeEl(tag) {
  this.tagName = (tag || 'div').toUpperCase();
  this.attributes = {};
  this.children = [];
  this.firstChild = null;
  this.style = { setProperty: function () {}, removeProperty: function () {} };
  this.dataset = {};
  this._ls = {};
  this.textContent = '';
  this.value = '';
  this.innerHTML = '';
  this.className = '';
  this.scrollTop = 0; this.scrollLeft = 0;
  this.scrollHeight = 0; this.scrollWidth = 0;
  this.disabled = false;
  this.classList = classSet();
  this.viewBox = { baseVal: { x: 0, y: 0, width: 100, height: 80 } };
}
FakeEl.prototype.setAttribute = function (k, v) {
  this.attributes[k] = String(v);
  if (k === 'id') this.id = v;
  if (k === 'class') this.className = String(v);
};
FakeEl.prototype.getAttribute = function (k) { return this.attributes[k]; };
FakeEl.prototype.appendChild = function (c) {
  this.children.push(c);
  this.firstChild = this.children[0] || null;
  c.parentNode = this;
  return c;
};
FakeEl.prototype.removeChild = function (c) {
  var i = this.children.indexOf(c);
  if (i >= 0) this.children.splice(i, 1);
  this.firstChild = this.children[0] || null;
  return c;
};
FakeEl.prototype.addEventListener = function (type, fn) {
  (this._ls[type] = this._ls[type] || []).push(fn);
};
FakeEl.prototype.dispatchEvent = function (ev) {
  (this._ls[ev.type] || []).forEach(function (fn) { fn.call(this, ev); });
};
FakeEl.prototype.focus = function () {};
FakeEl.prototype.select = function () {};
FakeEl.prototype.setSelectionRange = function () {};
FakeEl.prototype.setRangeText = function () {};
FakeEl.prototype.setPointerCapture = function () {};
FakeEl.prototype.closest = function () { return null; };
FakeEl.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, width: 500, height: 400 }; };
FakeEl.prototype.showModal = function () {};
FakeEl.prototype.close = function () {};
FakeEl.prototype.querySelector = function (sel) { return find(this, sel); };
FakeEl.prototype.querySelectorAll = function (sel) { return findAll(this, sel); };

function matchEl(el, sel) {
  if (!sel) return true;
  if (['svg', 'text', 'textarea', 'circle', 'button', 'div', 'span'].indexOf(sel) >= 0) {
    return el.tagName === sel.toUpperCase();
  }
  var m = /^#([\w-]+)$/.exec(sel);
  if (m) return el.id === m[1];
  m = /^\.([\w-]+)$/.exec(sel);
  if (m) return el.className.split(/\s+/).indexOf(m[1]) >= 0 || el.classList.contains(m[1]);
  return false;
}
function find(root, sel) {
  if (matchEl(root, sel)) return root;
  for (var i = 0; i < root.children.length; i++) {
    var r = find(root.children[i], sel);
    if (r) return r;
  }
  return null;
}
function findAll(root, sel, out) {
  out = out || [];
  if (matchEl(root, sel)) out.push(root);
  root.children.forEach(function (c) { findAll(c, sel, out); });
  return out;
}

/* ================= 场景工厂 ================= */
function makeScenario(failTopics) {
  const cache = {};
  const documentStub = {
    createElement: function (tag) { return new FakeEl(tag); },
    createElementNS: function (ns, tag) { return new FakeEl(tag); },
    querySelector: function (sel) {
      if (!cache[sel]) cache[sel] = new FakeEl(sel === 'svg' ? 'svg' : 'div');
      if (/^#[\w-]+$/.test(sel)) cache[sel].id = sel.slice(1);
      return cache[sel];
    },
    querySelectorAll: function (sel) {
      var out = [];
      var ids = {
        '.tab-btn': ['tab-question', 'tab-editor', 'tab-explain'],
        '#diffSeg button': ['diff-easy', 'diff-medium', 'diff-hard'],
        '#qtypeSeg button': ['qtype-calc', 'qtype-proof', 'qtype-fill']
      }[sel];
      (ids || []).forEach(function (id) {
        var b = new FakeEl('button');
        b.id = id;
        if (sel === '.tab-btn') b.dataset.tab = id.replace('tab-', '');
        if (sel === '#diffSeg button') b.dataset.diff = id.replace('diff-', '');
        if (sel === '#qtypeSeg button') b.dataset.qtype = id.replace('qtype-', '');
        out.push(b);
      });
      return out;
    },
    addEventListener: function (type, fn) { (documentStub._ls = documentStub._ls || {})[type] = fn; },
    documentElement: { setAttribute: function () {} },
    body: new FakeEl('body'),
    execCommand: function () { return true; }
  };
  documentStub._ls = {};

  const listeners = {};
  const origAdd = FakeEl.prototype.addEventListener;
  FakeEl.prototype.addEventListener = function (type, fn) {
    origAdd.call(this, type, fn);
    if (this.id) {
      if (!listeners[this.id]) listeners[this.id] = {};
      (listeners[this.id][type] = listeners[this.id][type] || []).push(fn);
    }
  };

  const fetchStub = function (url, options) {
    const path = String(url);
    if (failTopics && path.indexOf('/api/topics') >= 0) {
      return Promise.reject(new Error('network unavailable'));
    }
    if (path.indexOf('/api/topics') >= 0) {
      return Promise.resolve({
        ok: true,
        json: function () {
          return Promise.resolve({ code: 0, data: { stages: [
            { key: 'primary', label: '小学', grades: [{ grade: 3, label: '三年级', topics: [{ key: 'rect-perimeter', label: '长方形和正方形的周长' }] }] },
            { key: 'junior', label: '初中', grades: [{ grade: 8, label: '八年级', topics: [{ key: 'congruent-tri', label: '全等三角形' }] }] }
          ] } });
        }
      });
    }
    if (path.indexOf('/api/history') >= 0) {
      return Promise.resolve({
        ok: true,
        json: function () { return Promise.resolve({ code: 0, data: { total: 0, items: [] } }); }
      });
    }
    return Promise.resolve({ ok: true, json: function () { return Promise.resolve({ code: 0, data: {} }); } });
  };

  const s = {
    console,
    document: documentStub,
    fetch: fetchStub,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    localStorage: { getItem: function () { return null; }, setItem: function () {} },
    navigator: {},
    confirm: function () { return true; },
    Event: function (type) { this.type = type; },
    getComputedStyle: function () { return { lineHeight: '18px' }; },
    alert: function () {}
  };
  s.globalThis = s;
  s.window = s;
  s.addEventListener = function (type, fn) { (s._winLs = s._winLs || {})[type] = fn; };
  const c = vm.createContext(s);
  ['parser.js', 'solver.js', 'renderer.js', 'geods.js', 'examples.js', 'editor.js', 'app.js'].forEach(function (f) {
    const file = f === 'app.js' ? 'geo_app/static/geo_app/js/app.js' : 'geo_app/static/geo_app/js/geods/' + f;
    vm.runInContext(fs.readFileSync(file, 'utf8'), c, { filename: f });
  });
  return { s: s, documentStub: documentStub, cache: cache, listeners: listeners };
}

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  OK', msg); }
  else { fail++; console.log('  FAIL', msg); }
}

/* ================= 场景 A：API 正常 ================= */
console.log('== 场景 A：API 正常');
{
  const sc = makeScenario(false);
  sc.documentStub._ls.DOMContentLoaded({});
  sc.cache['#stageSel'].value = 'primary';
  sc.cache['#gradeSel'].value = '3';
  setTimeout(function () {
    ok(sc.cache['#qTitle'] && sc.cache['#qTitle'].textContent === '长方形周长的计算', '默认示例题已加载');
    const svg = sc.cache['#svgWrap'].children[0];
    ok(!!svg && svg.tagName === 'SVG' && findAll(svg, 'circle').length >= 4, 'SVG 图形已渲染');
    ok(sc.cache['#stageSel'].innerHTML.indexOf('小学') >= 0, '学段下拉已填充（接口数据）');
    ok(sc.cache['#topicSel'].innerHTML.indexOf('周长') >= 0, '知识点下拉已填充');
    ok(sc.cache['#errList'].innerHTML.indexOf('语法检查通过') >= 0, '错误面板显示通过');
    ok(!!(sc.listeners['btnTheme'] && sc.listeners['btnTheme'].click), '主题按钮已绑定');
    ok(!!(sc.listeners['btnGenerate'] && sc.listeners['btnGenerate'].click), '出题按钮已绑定');

    /* ================= 场景 B：接口失败 → 本地兜底 ================= */
    console.log('== 场景 B：/api/topics 失败 → 本地兜底目录');
    const sc2 = makeScenario(true);
    sc2.documentStub._ls.DOMContentLoaded({});
    sc2.cache['#stageSel'].value = 'primary';
    sc2.cache['#gradeSel'].value = '1';
    // 重试间隔 1.2s/2.4s → 总等待 6s 后应完成兜底填充
    setTimeout(function () {
      const stages = sc2.cache['#stageSel'].innerHTML;
      ok(stages.indexOf('小学') >= 0 && stages.indexOf('初中') >= 0, '学段下拉已从本地兜底填充（小学/初中）');
      ok(sc2.cache['#gradeSel'].innerHTML.indexOf('一年级') >= 0, '年级下拉已填充（小学一年级起）');
      ok(sc2.cache['#topicSel'].innerHTML.indexOf('认识平面图形') >= 0, '知识点下拉已填充（兜底目录）');
      console.log('----------------------------------');
      console.log('启动模拟:', pass, '通过,', fail, '失败');
      process.exit(fail ? 1 : 0);
    }, 7000);
  }, 300);
}

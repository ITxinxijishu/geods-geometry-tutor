/**
 * 应用主逻辑：筛选出题、GeoDSL 渲染交互、AI 讲解（SSE 流式）、历史收藏、主题切换
 * 依赖：GeoDSL（parser/solver/renderer/geods）、GeoExamples、GeoEditor
 */
(function () {
  'use strict';

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  // 全局脚本错误提示：任何 JS 错误都会在页面底部弹出红色提示，方便排查
  window.addEventListener('error', function (e) {
    try {
      var info = {
        message: e.message || '未知错误',
        source: e.filename || '',
        line: e.lineno || 0, col: e.colno || 0,
        stack: (e.error && e.error.stack) || ''
      };
      (window.__geodsErrors = window.__geodsErrors || []).push(info);
      if (window.console && console.error) console.error('[GeoDSL runtime error]', info.message, info.source + ':' + info.line + ':' + info.col, info.stack);
      var t = $('#toast');
      if (t) {
        t.textContent = '页面脚本错误：' + (e.message || '未知错误');
        t.className = 'toast show toast-err';
        clearTimeout(t._errT);
        t._errT = setTimeout(function () { t.className = 'toast'; }, 6000);
      }
    } catch (err) { /* ignore */ }
  });

  var state = {
    topics: null,
    current: null,        // { geodsl, record, program, model, render }
    editor: null,
    viewVB: null,         // 当前 viewBox（缩放/平移状态）
    auxVisible: false,
    dragFixed: {},        // 拖拽固定的点 {name: [x,y]}
    sliderValues: {},
    measureMode: false,
    measurePts: [],
    explain: { messages: [], fullText: '', steps: [], streaming: false, completed: false },
    historyCache: null,
    theme: 'light'
  };

  var LABELS = { easy: '简单', medium: '中等', hard: '困难', calc: '计算', proof: '证明', fill: '填空' };

  // 知识点目录本地兜底（与后端 geo_app/services/topics.py 完全一致）。
  // 当 /api/topics 请求失败（如页面加载时服务尚未就绪）时使用，保证下拉框永不空白。
  var FALLBACK_TOPICS = {
    stages: [
      {
        key: 'primary', label: '小学',
        grades: [
          { grade: 1, label: '一年级', topics: [{ key: 'shapes-basic', label: '认识平面图形' }] },
          { grade: 2, label: '二年级', topics: [{ key: 'shapes-basic', label: '认识平面图形' }] },
          { grade: 3, label: '三年级', topics: [{ key: 'rect-perimeter', label: '长方形和正方形的周长' }] },
          { grade: 4, label: '四年级', topics: [{ key: 'angle-basic', label: '角的度量与分类' }, { key: 'quad-intro', label: '平行四边形与梯形认识' }] },
          { grade: 5, label: '五年级', topics: [{ key: 'tri-area', label: '三角形面积' }, { key: 'para-area', label: '平行四边形面积' }, { key: 'trap-area', label: '梯形面积' }, { key: 'combo-area', label: '组合图形面积' }] },
          { grade: 6, label: '六年级', topics: [{ key: 'circle-area', label: '圆的周长与面积' }, { key: 'sector', label: '扇形' }] }
        ]
      },
      {
        key: 'junior', label: '初中',
        grades: [
          { grade: 7, label: '七年级', topics: [{ key: 'line-angle', label: '线段与角' }, { key: 'parallel-lines', label: '相交线与平行线' }, { key: 'triangle-basic', label: '三角形初步' }] },
          { grade: 8, label: '八年级', topics: [{ key: 'congruent-tri', label: '全等三角形' }, { key: 'isosceles-tri', label: '等腰三角形' }, { key: 'pythagorean', label: '勾股定理' }, { key: 'parallelogram', label: '平行四边形' }, { key: 'special-quad', label: '特殊平行四边形' }] },
          { grade: 9, label: '九年级', topics: [{ key: 'circle', label: '圆' }, { key: 'rotation', label: '旋转' }, { key: 'similar-tri', label: '相似三角形' }, { key: 'trig-basic', label: '锐角三角函数' }] }
        ]
      }
    ]
  };

  /* ================= 通用工具 ================= */

  function toast(msg, type) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show' + (type === 'error' ? ' toast-err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = 'toast'; }, 3200);
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function mdLite(s) {
    var h = esc(s);
    h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/`(.+?)`/g, '<code>$1</code>');
    h = h.replace(/\n/g, '<br>');
    return h;
  }

  function apiJSON(url, options) {
    return fetch(url, options).then(function (resp) {
      return resp.json().catch(function () { return { code: 1, message: '网络错误或服务未启动' }; }).then(function (j) {
        if (j.code !== 0) {
          var err = new Error(j.message || '请求失败');
          err.status = resp.status;
          err.body = j;
          throw err;
        }
        return j;
      });
    });
  }

  /* ================= 初始化 ================= */

  function initTheme() {
    var saved = localStorage.getItem('geodsl-theme');
    if (saved === 'dark' || (!saved && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      state.theme = 'dark';
    }
    document.documentElement.setAttribute('data-theme', state.theme);
    $('#btnTheme').textContent = state.theme === 'dark' ? '☀️' : '🌙';
  }

  function initFilters() {
    // 带重试的目录加载：页面可能在服务尚未就绪时被加载（浏览器标签恢复等场景），
    // 失败时自动重试，最终兜底使用内置目录，保证学段/年级/知识点下拉永不空白。
    var attempt = 0;
    var tryLoad = function () {
      apiJSON('/api/topics').then(function (j) {
        if (j && j.data && j.data.stages && j.data.stages.length) {
          applyTopics(j.data);
        } else {
          throw new Error('目录数据为空');
        }
      }).catch(function (e) {
        attempt++;
        if (attempt < 3) {
          setTimeout(tryLoad, 1200 * attempt);
          return;
        }
        applyTopics(FALLBACK_TOPICS);
        toast('知识点目录已从本地加载（接口暂不可用：' + (e && e.message ? e.message : '未知') + '）', 'error');
      });
    };
    tryLoad();
  }

  function applyTopics(data) {
    state.topics = data;
    var stageSel = $('#stageSel');
    stageSel.innerHTML = data.stages.map(function (s) {
      return '<option value="' + s.key + '">' + s.label + '</option>';
    }).join('');
    renderGradeSelect();
    renderSegments();
  }

  // 兜底自愈：任何时刻发现下拉空白就重新加载目录
  function ensureFilters() {
    if (!state.topics || !$('#stageSel').innerHTML) {
      initFilters();
    }
  }

  function currentStage() { return $('#stageSel').value; }

  function stageOf() {
    var k = currentStage();
    return state.topics.stages.filter(function (s) { return s.key === k; })[0];
  }

  function renderGradeSelect() {
    var stage = stageOf();
    if (!stage) return;
    var sel = $('#gradeSel');
    sel.innerHTML = stage.grades.map(function (g) {
      return '<option value="' + g.grade + '">' + g.label + '</option>';
    }).join('');
    renderTopicSelect();
  }

  function renderTopicSelect() {
    var stage = stageOf();
    var grade = parseInt($('#gradeSel').value, 10);
    var g = stage.grades.filter(function (x) { return x.grade === grade; })[0] || stage.grades[0];
    var sel = $('#topicSel');
    sel.innerHTML = (g.topics || []).map(function (t) {
      return '<option value="' + t.key + '">' + t.label + '</option>';
    }).join('');
  }

  function renderSegments() {
    $$('#diffSeg button').forEach(function (b) { b.addEventListener('click', function () {
      $$('#diffSeg button').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
    }); });
    $$('#qtypeSeg button').forEach(function (b) { b.addEventListener('click', function () {
      $$('#qtypeSeg button').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
    }); });
  }

  // 加载题目时把筛选控件同步到该题的学段/年级/知识点/难度/题型
  function syncFilterSelects(rec) {
    if (!state.topics || !rec) return;
    var stageKey = rec.stage || (rec.grade && rec.grade <= 6 ? 'primary' : 'junior');
    var stageSel = $('#stageSel');
    if (stageSel.value !== stageKey && state.topics.stages.some(function (s) { return s.key === stageKey; })) {
      stageSel.value = stageKey;
      renderGradeSelect();
    }
    if (rec.grade) {
      var gradeSel = $('#gradeSel');
      if (Array.prototype.some.call(gradeSel.options, function (o) { return o.value === String(rec.grade); })) {
        gradeSel.value = String(rec.grade);
        renderTopicSelect();
      }
    }
    if (rec.topic) {
      var topicSel = $('#topicSel');
      if (Array.prototype.some.call(topicSel.options, function (o) { return o.value === rec.topic; })) {
        topicSel.value = rec.topic;
      }
    }
    if (rec.difficulty) {
      $$('#diffSeg button').forEach(function (b) { b.classList.toggle('active', b.dataset.diff === rec.difficulty); });
    }
    if (rec.qtype) {
      $$('#qtypeSeg button').forEach(function (b) { b.classList.toggle('active', b.dataset.qtype === rec.qtype); });
    }
  }

  /* ================= 出题 ================= */

  function doGenerate() {
    ensureFilters();
    var btn = $('#btnGenerate');
    btn.disabled = true;
    btn.classList.add('loading');
    btn.textContent = 'AI 出题中…';
    var payload = {
      stage: currentStage(),
      grade: parseInt($('#gradeSel').value, 10),
      topic: $('#topicSel').value,
      difficulty: ($('#diffSeg button.active') || {}).dataset && ($('#diffSeg button.active').dataset.diff || 'medium'),
      qtype: (($('#qtypeSeg button.active') || {}).dataset || {}).qtype || 'calc'
    };
    apiJSON('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (j) {
      loadRecord(j.data, { silent: false });
      toast('出题成功！点击「AI 讲解」查看分步解答');
      refreshHistory();
    }).catch(function (e) {
      toast(e.message, 'error');
    }).then(function () {
      btn.disabled = false;
      btn.classList.remove('loading');
      btn.textContent = '✨ AI 出题';
    });
  }

  /* ================= 题目加载与渲染 ================= */

  function loadRecord(record, opts) {
    opts = opts || {};
    state.current = {
      geodsl: record.geodsl,
      record: record
    };
    state.dragFixed = {};
    state.sliderValues = {};
    state.explain = { messages: [], fullText: '', steps: [], streaming: false, completed: false };
    $('#explainOut').innerHTML = '';
    $('#explainOut').style.display = 'none';
    $('#explainEmpty').style.display = '';
    $('#btnAnswer').classList.remove('active');
    if (state.editor) state.editor.setValue(record.geodsl);
    syncFilterSelects(record);
    refreshFigure();
    renderQuestionPanel();
    switchTab('question');
    syncFavButton(record.is_favorite);
    if (opts && opts.fromHistory === false) { /* noop */ }
  }

  function refreshFigure() {
    var wrap = $('#svgWrap');
    var oldSvg = wrap.querySelector('svg');
    var pipeline = GeoDSL.pipeline(state.current.geodsl, {
      viewBox: state.viewVB,
      auxVisible: state.auxVisible,
      fixedPoints: state.dragFixed,
      sliderValues: state.sliderValues
    });
    state.current.program = pipeline.parse.program;
    state.current.model = pipeline.model;

    // 编辑器诊断
    if (state.editor) {
      state.editor.setDiagnostics(GeoDSL.diagnosticsByLine(pipeline.parse));
      renderErrorList(pipeline.errors, pipeline.warnings);
    }

    var hint = $('#figureHint');
    if (pipeline.render && pipeline.render.svg) {
      if (oldSvg) wrap.removeChild(oldSvg);
      wrap.appendChild(pipeline.render.svg);
      state.current.render = pipeline.render;
      state.current.render.setAux(state.auxVisible);
      wireInteractions(pipeline.render.svg);
      if (pipeline.model && pipeline.model.warnings && pipeline.model.warnings.length) {
        hint.textContent = '⚠ ' + pipeline.model.warnings.join('；');
        hint.style.display = '';
      } else {
        hint.style.display = 'none';
      }
    } else {
      // 解析失败：移除旧图形，避免残留误导；优先显示第一条语法错误
      if (oldSvg) wrap.removeChild(oldSvg);
      state.current.render = null;
      var firstErr = pipeline.errors && pipeline.errors.length ? pipeline.errors[0] : null;
      hint.textContent = firstErr
        ? ('语法错误' + (firstErr.line ? '（第 ' + firstErr.line + ' 行）' : '') + '：' + firstErr.message + (firstErr.hint ? ' —— ' + firstErr.hint : ''))
        : (pipeline.render && pipeline.render.error ? pipeline.render.error : '图形无法渲染，请检查 GeoDSL 代码');
      hint.style.display = '';
    }
    syncAuxButton();
    syncSlider();
    renderQuestionPanel();
  }

  function renderQuestionPanel() {
    var rec = state.current.record;
    var prog = state.current.program;
    var meta = prog.meta || {};
    // 用户手动编辑过代码时，以编辑后的 META.title 为准；否则以记录标题为准
    var title = (state.current.edited && meta.title) ? meta.title : (rec.title || meta.title || '几何题');
    $('#qTitle').textContent = title;
    var stageLabel = rec.stage === 'primary' ? '小学' : (rec.stage === 'junior' ? '初中' : '');
    var gradeLabel = rec.grade ? (rec.grade <= 6 ? '小学' + ['', '一', '二', '三', '四', '五', '六'][rec.grade] + '年级' : '初中' + ['', '', '七', '八', '九'][rec.grade - 6] + '年级') : '';
    var chips = [
      stageLabel, gradeLabel,
      topicLabel(rec.topic),
      LABELS[rec.difficulty] || '', LABELS[rec.qtype] || ''
    ].filter(Boolean).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('');
    $('#qMeta').innerHTML = chips;
    var qs = GeoDSL.questionList(prog);
    $('#qList').innerHTML = qs.map(function (q) {
      return '<li><span class="q-idx">' + q.index + '</span><span>' + esc(q.cn) + '</span></li>';
    }).join('');
    $('#qCode').textContent = state.current.geodsl;
  }

  function topicLabel(key) {
    if (!state.topics || !key) return '';
    var found = '';
    state.topics.stages.forEach(function (s) {
      s.grades.forEach(function (g) {
        (g.topics || []).forEach(function (t) { if (t.key === key) found = t.label; });
      });
    });
    return found;
  }

  function syncFavButton(fav) {
    $('#btnFav').textContent = fav ? '★ 已收藏' : '☆ 收藏';
    $('#btnFav').classList.toggle('active', !!fav);
  }

  function renderErrorList(errors, warnings) {
    var box = $('#errList');
    var all = (errors || []).map(function (e) { e.severity = e.severity || 'error'; return e; })
      .concat((warnings || []).map(function (e) { e.severity = 'warning'; return e; }));
    if (!all.length) {
      box.innerHTML = '<div class="err-ok">✔ 语法检查通过</div>';
      return;
    }
    box.innerHTML = all.map(function (e) {
      var cls = e.severity === 'error' ? 'err-item err' : 'err-item warn';
      return '<div class="' + cls + '" data-line="' + (e.line || 0) + '">' +
        '<span class="err-tag">' + (e.severity === 'error' ? '错误' : '提示') + '</span>' +
        '<span class="err-msg">' + esc(e.message) + (e.hint ? ' <span class="err-hint">' + esc(e.hint) + '</span>' : '') + '</span>' +
        (e.line ? '<span class="err-line">第 ' + e.line + ' 行</span>' : '') +
        '</div>';
    }).join('');
    $$('#errList .err-item').forEach(function (item) {
      item.addEventListener('click', function () {
        var line = parseInt(item.dataset.line || '1', 10);
        switchTab('editor');
        if (state.editor) state.editor.scrollToLine(line);
      });
    });
  }

  /* ================= 编辑器 ================= */

  function initEditor() {
    state.editor = GeoEditor.create($('#editorHost'), { value: '' });
    state.editor.on('change', function (text) {
      if (!state.current) return;
      state.current.geodsl = text;
      state.current.edited = true;
      var parsed = GeoDSL.parse(text);
      state.editor.setDiagnostics(GeoDSL.diagnosticsByLine(parsed));
      renderErrorList(parsed.errors, parsed.warnings);
      if (parsed.ok) {
        refreshFigure();
      }
    });
    state.editor.on('input', function () {
      $('#btnEditorExplain').disabled = !state.editor.getValue().trim();
    });
  }

  /* ================= 交互：缩放/平移/拖拽/测量/滑块 ================= */

  function mathFromScreen(ev) {
    var svg = $('#svgWrap svg');
    var vb = svg.viewBox.baseVal;
    var rect = svg.getBoundingClientRect();
    var u = (ev.clientX - rect.left) / rect.width * vb.width + vb.x;
    var v = (ev.clientY - rect.top) / rect.height * vb.height + vb.y;
    return [u, -v];
  }

  function applyVB(vb) {
    var svg = $('#svgWrap svg');
    if (!svg) return;
    svg.setAttribute('viewBox', vb.join(' '));
    state.viewVB = vb;
  }

  function zoomAt(clientX, clientY, factor) {
    var svg = $('#svgWrap svg');
    if (!svg) return;
    var vb = svg.viewBox.baseVal;
    var rect = svg.getBoundingClientRect();
    var fx = (clientX - rect.left) / rect.width;
    var fy = (clientY - rect.top) / rect.height;
    var w = vb.width * factor, h = vb.height * factor;
    w = Math.min(Math.max(w, 0.5), vb.width * 40 / Math.max(factor, 0.02));
    h = vb.height * (w / vb.width);
    var x = vb.x + vb.width * fx - w * fx;
    var y = vb.y + vb.height * fy - h * fy;
    applyVB([x, y, w, h]);
  }

  function wireInteractions(svg) {
    var wrap = $('#svgWrap');
    wrap.onwheel = function (e) {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 0.85 : 1.18);
    };
    // 拖拽画布平移 + 双指缩放
    var pointers = {};
    var panStart = null;
    var pinchDist = 0;
    wrap.onpointerdown = function (e) {
      if (e.target.closest && e.target.closest('[data-draggable]')) return; // 点拖拽
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      wrap.setPointerCapture(e.pointerId);
      if (Object.keys(pointers).length === 1) {
        panStart = { x: e.clientX, y: e.clientY, vb: $('#svgWrap svg').viewBox.baseVal };
      } else if (Object.keys(pointers).length === 2) {
        var pts = Object.keys(pointers).map(function (k) { return pointers[k]; });
        pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    };
    wrap.onpointermove = function (e) {
      if (!(e.pointerId in pointers)) return;
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var keys = Object.keys(pointers);
      var svgEl = $('#svgWrap svg');
      if (!svgEl) return;
      var vb = svgEl.viewBox.baseVal;
      if (keys.length === 1 && panStart) {
        var dx = e.clientX - panStart.x;
        var dy = e.clientY - panStart.y;
        var kx = panStart.vb.width / svgEl.getBoundingClientRect().width;
        applyVB([panStart.vb.x - dx * kx, panStart.vb.y - dy * kx, panStart.vb.width, panStart.vb.height]);
      } else if (keys.length === 2) {
        var pts2 = keys.map(function (k) { return pointers[k]; });
        var d = Math.hypot(pts2[0].x - pts2[1].x, pts2[0].y - pts2[1].y);
        if (pinchDist > 0 && d > 0) {
          var cx = (pts2[0].x + pts2[1].x) / 2;
          var cy = (pts2[0].y + pts2[1].y) / 2;
          zoomAt(cx, cy, pinchDist / d);
          pinchDist = d;
        }
      }
    };
    wrap.onpointerup = wrap.onpointercancel = function (e) {
      delete pointers[e.pointerId];
      if (Object.keys(pointers).length < 2) pinchDist = 0;
      if (Object.keys(pointers).length === 0) panStart = null;
    };
    // 可拖动点
    $$('circle[data-draggable]', svg).forEach(function (c) {
      c.onpointerdown = function (e) {
        e.stopPropagation();
        var name = c.getAttribute('data-point');
        c.setPointerCapture(e.pointerId);
        var move = function (ev) {
          var m = mathFromScreen(ev);
          state.dragFixed[name] = m;
          refreshFigure();
        };
        var up = function () {
          c.removeEventListener('pointermove', move);
          c.removeEventListener('pointerup', up);
        };
        c.addEventListener('pointermove', move);
        c.addEventListener('pointerup', up);
      };
    });
    // 测量工具
    if (state.measureMode) {
      $$('.g-point', svg).forEach(function (c) {
        c.addEventListener('click', function (e) { measurePick(c, e); });
      });
      svg.addEventListener('click', function (e) {
        if (e.target === svg || (e.target.classList && e.target.classList.contains('g-data'))) {
          state.measurePts = [];
          clearMeasureOverlay();
        }
      });
    }
  }

  function measurePick(circleNode, e) {
    e.stopPropagation();
    var name = circleNode.getAttribute('data-point');
    if (!name) return;
    if (state.measurePts.indexOf(name) >= 0) return;
    state.measurePts.push(name);
    drawMeasureOverlay();
    if (state.measurePts.length === 2) {
      var a = state.current.model.points[state.measurePts[0]];
      var b = state.current.model.points[state.measurePts[1]];
      var d = Math.hypot(a.x - b.x, a.y - b.y);
      toast('距离 |' + state.measurePts[0] + state.measurePts[1] + '| = ' + GeoDSL.fmt(d) + ' cm');
      state.measurePts = [];
      clearMeasureOverlay();
    } else if (state.measurePts.length === 3) {
      var A = state.current.model.points[state.measurePts[0]];
      var B = state.current.model.points[state.measurePts[1]];
      var C = state.current.model.points[state.measurePts[2]];
      var area = Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) / 2;
      toast('面积 S△' + state.measurePts.join('') + ' = ' + GeoDSL.fmt(area) + ' cm²');
      state.measurePts = [];
      clearMeasureOverlay();
    }
  }

  function drawMeasureOverlay() {
    clearMeasureOverlay();
    var svg = $('#svgWrap svg');
    if (!svg || state.measurePts.length < 2) return;
    var g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'g-measure-temp');
    var pts = state.measurePts.map(function (n) { return state.current.model.points[n]; });
    var d = 'M ' + pts.map(function (p) { return p.x + ' ' + (-p.y); }).join(' L ');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'var(--svg-hl)');
    path.setAttribute('stroke-dasharray', '5,4');
    g.appendChild(path);
    svg.appendChild(g);
  }

  function clearMeasureOverlay() {
    $$('.g-measure-temp').forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
  }

  function syncSlider() {
    var prog = state.current && state.current.program;
    var sl = prog && prog.interactive && prog.interactive.slider;
    var host = $('#sliderHost');
    if (!sl) { host.innerHTML = ''; return; }
    host.innerHTML = '<label>参数 ' + esc(sl.id) + '</label>' +
      '<input type="range" id="paramSlider" min="' + sl.min + '" max="' + sl.max + '" step="' + sl.step + '" value="' +
      (state.sliderValues[sl.id] !== undefined ? state.sliderValues[sl.id] : sl.value) + '">' +
      '<span class="slider-val" id="sliderVal"></span>';
    var input = $('#paramSlider');
    var show = function () { $('#sliderVal').textContent = input.value; };
    show();
    input.addEventListener('input', function () {
      state.sliderValues[sl.id] = parseFloat(input.value);
      show();
      refreshFigure();
    });
  }

  function syncAuxButton() {
    var btn = $('#btnAux');
    btn.classList.toggle('active', state.auxVisible);
    btn.textContent = state.auxVisible ? '🔵 隐藏辅助线' : '⚪ 显示辅助线';
  }

  /* ================= AI 讲解 ================= */

  function parseExplain(text) {
    // 拆分为 思路分析 / 分步解答(步骤) / 最终结论
    var sections = { idea: '', steps: [], final: '', highlights: [] };
    var cur = null;
    var stepBuf = null;
    var lines = text.split('\n');
    function flushStep() {
      if (!stepBuf) return;
      var content = stepBuf.lines.join('\n').replace(/【高亮】[^\n]*/g, '').trim();
      sections.steps.push({ title: stepBuf.title, content: content, highlights: stepBuf.highlights.slice() });
      stepBuf = null;
    }
    lines.forEach(function (line) {
      var m;
      if ((m = /^【思路分析】\s*$/.exec(line.trim()))) { flushStep(); cur = 'idea'; return; }
      if ((m = /^【分步解答】\s*$/.exec(line.trim()))) { flushStep(); cur = 'steps'; return; }
      if ((m = /^【最终结论】\s*$/.exec(line.trim()))) { flushStep(); cur = 'final'; return; }
      if (cur === 'steps' && (m = /^【步骤\s*(\d+)】(.*)$/.exec(line.trim()))) {
        flushStep();
        stepBuf = { title: '步骤 ' + m[1] + (m[2] ? '：' + m[2] : ''), lines: [], highlights: [] };
        return;
      }
      var hm = /^【高亮】\s*(.+)$/.exec(line.trim());
      if (hm && stepBuf) {
        stepBuf.highlights = stepBuf.highlights.concat(hm[1].split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean));
        return;
      }
      if (cur === 'idea') sections.idea += line + '\n';
      else if (cur === 'final') sections.final += line + '\n';
      else if (cur === 'steps' && stepBuf) stepBuf.lines.push(line);
      else if (cur === 'steps') {
        // 步骤外内容并入最后一个步骤
        if (sections.steps.length) sections.steps[sections.steps.length - 1].content += '\n' + line;
      }
    });
    flushStep();
    return sections;
  }

  function renderExplainInto(text) {
    var out = $('#explainOut');
    var sec = parseExplain(text);
    var html = '';
    if (sec.idea.trim()) {
      html += '<div class="ex-section ex-idea"><div class="ex-head">💡 思路分析</div><div class="ex-body">' + mdLite(sec.idea.trim()) + '</div></div>';
    }
    if (sec.steps.length) {
      html += '<div class="ex-section"><div class="ex-head">📝 分步解答</div>';
      sec.steps.forEach(function (st, i) {
        var chips = st.highlights.map(function (h) { return '<span class="hl-chip">' + esc(h) + '</span>'; }).join('');
        html += '<div class="ex-step" data-step="' + i + '">' +
          '<div class="ex-step-head">' + esc(st.title) +
          (chips ? '<span class="hl-chips">' + chips + '</span>' : '') + '</div>' +
          '<div class="ex-step-body">' + mdLite(st.content) + '</div></div>';
      });
      html += '</div>';
    }
    if (sec.final.trim()) {
      html += '<div class="ex-section ex-final"><div class="ex-head">✅ 最终结论</div><div class="ex-body">' + mdLite(sec.final.trim()) + '</div></div>';
    }
    if (!html.trim() && !text.trim()) {
      html = '<div class="ex-wait">AI 正在思考…</div>';
    }
    out.innerHTML = html;
    out.style.display = '';
    $('#explainEmpty').style.display = 'none';
    // 自动高亮最新步骤
    var lastIdx = Math.max(0, sec.steps.length - 1);
    if (sec.steps.length) applyStepHighlight(lastIdx);
    // 步骤点击高亮
    $$('#explainOut .ex-step').forEach(function (stepEl) {
      stepEl.onclick = function () {
        applyStepHighlight(parseInt(stepEl.dataset.step, 10));
        $$('#explainOut .ex-step').forEach(function (s2) { s2.classList.remove('active'); });
        stepEl.classList.add('active');
      };
    });
    // 最终结论显隐（显示答案按钮）
    if (state.answerShown && sec.final.trim()) {
      var fin = $('#explainOut .ex-final');
      if (fin) fin.style.display = '';
    } else if (!state.answerShown) {
      var fin2 = $('#explainOut .ex-final');
      if (fin2) fin2.style.display = 'none';
    }
    state.explain.steps = sec.steps;
    state.explain.fullText = text;
  }

  function applyStepHighlight(idx) {
    if (!state.current || !state.current.render) return;
    var st = state.explain.steps[idx];
    state.current.render.setHighlight(st && st.highlights && st.highlights.length ? st.highlights : []);
    // 高亮包含辅助线对象时自动显示辅助线
    if (st && st.highlights.some(function (h) { return h.indexOf('aux:') === 0; })) {
      state.current.render.setAux(true);
      state.auxVisible = true;
      syncAuxButton();
    }
  }

  function explainRequest(payload) {
    return fetch('/api/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (resp) {
      if (!resp.ok || !resp.body) {
        return resp.json().catch(function () { return { message: '请求失败（HTTP ' + resp.status + '）' }; })
          .then(function (j) { throw new Error(j.message || '请求失败'); });
      }
      var reader = resp.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          buf += dec.decode(r.value, { stream: true });
          var idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            var chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            chunk.split('\n').forEach(function (line) {
              if (line.indexOf('data: ') !== 0) return;
              var data;
              try { data = JSON.parse(line.slice(6)); } catch (e) { return; }
              if (data.delta !== undefined) payload.onDelta(data.delta);
              else if (data.error) payload.onError(data.error);
              else if (data.done) payload.onDone();
            });
          }
          return pump();
        });
      }
      return pump();
    });
  }

  function startExplain() {
    if (!state.current) return;
    if (state.explain.streaming) return;
    switchTab('explain');
    state.explain = { messages: [], fullText: '', steps: [], streaming: true, completed: false };
    state.answerShown = false;
    $('#explainOut').innerHTML = '<div class="ex-wait">AI 正在思考…</div>';
    $('#explainOut').style.display = '';
    $('#explainEmpty').style.display = 'none';
    $('#btnFollowup').disabled = true;
    var buf = '';
    var question = (GeoDSL.questionList(state.current.program).map(function (q) { return q.text; }) || []).join('；');
    var prompt = '请讲解下面这道几何题：\n' + question + '\n\nGeoDSL 代码：\n' + state.current.geodsl;
    state.explain.messages = [{ role: 'user', content: prompt }];
    var finalized = false;
    function finalize() {
      if (finalized) return;
      finalized = true;
      if (buf) state.explain.messages.push({ role: 'assistant', content: buf });
    }
    explainRequest({
      geodsl: state.current.geodsl,
      question: question,
      question_id: state.current.record && state.current.record.id,
      followup: false,
      onDelta: function (d) {
        buf += d;
        renderExplainInto(buf);
        var out = $('#explainOut');
        out.scrollTop = out.scrollHeight;
      },
      onError: function (msg) {
        state.explain.streaming = false;
        state.explain.completed = true;
        finalize();
        renderExplainInto(buf + '\n\n【讲解中断】' + msg);
        $('#btnFollowup').disabled = false;
        toast(msg, 'error');
      },
      onDone: function () { state.explain.completed = true; }
    }).then(function () {
      state.explain.streaming = false;
      if (!state.explain.completed) {
        state.explain.completed = true;
      }
      finalize();
      $('#btnFollowup').disabled = false;
      if (!state.answerShown) {
        var fin = $('#explainOut .ex-final');
        if (fin) fin.style.display = 'none';
      }
      toast('讲解完成');
    }).catch(function (e) {
      state.explain.streaming = false;
      state.explain.completed = true;
      finalize();
      renderExplainInto(buf + '\n\n【讲解中断】' + e.message);
      $('#btnFollowup').disabled = false;
      toast(e.message, 'error');
    });
  }

  function doFollowup() {
    var input = $('#followupInput');
    var q = input.value.trim();
    if (!q || state.explain.streaming) return;
    if (!state.explain.messages.length) { toast('请先开始一次讲解'); return; }
    var box = document.createElement('div');
    box.className = 'followup-qa';
    box.innerHTML = '<div class="fu-q">🙋 ' + esc(q) + '</div><div class="fu-a">AI 正在思考…</div>';
    $('#explainOut').appendChild(box);
    var answerEl = box.querySelector('.fu-a');
    state.explain.messages.push({ role: 'user', content: q });
    var buf = '';
    state.explain.streaming = true;
    $('#btnFollowup').disabled = true;
    explainRequest({
      geodsl: state.current.geodsl,
      followup: true,
      messages: state.explain.messages.slice(-20),
      onDelta: function (d) {
        buf += d;
        answerEl.innerHTML = mdLite(buf);
        var hm = /【高亮】\s*(.+)/.exec(buf.split('\n').pop() || '');
        if (hm && state.current && state.current.render) {
          state.current.render.setHighlight(hm[1].split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean));
        }
        $('#explainOut').scrollTop = $('#explainOut').scrollHeight;
      },
      onError: function (msg) { answerEl.innerHTML = '⚠ ' + esc(msg); },
      onDone: function () {}
    }).then(function () {
      state.explain.streaming = false;
      state.explain.completed = true;
      if (buf) state.explain.messages.push({ role: 'assistant', content: buf });
      $('#btnFollowup').disabled = false;
      input.value = '';
    }).catch(function (e) {
      state.explain.streaming = false;
      $('#btnFollowup').disabled = false;
      toast(e.message, 'error');
    });
  }

  /* ================= 历史与收藏 ================= */

  function refreshHistory() {
    var favOnly = $('#historyFavFilter').classList.contains('active');
    apiJSON('/api/history?favorite=' + (favOnly ? 1 : 0) + '&limit=100').then(function (j) {
      state.historyCache = j.data.items;
      renderHistory();
    }).catch(function (e) { toast(e.message, 'error'); });
  }

  function renderHistory() {
    var list = $('#historyList');
    var items = state.historyCache || [];
    if (!items.length) {
      list.innerHTML = '<div class="history-empty">暂无历史记录</div>';
      return;
    }
    list.innerHTML = items.map(function (it) {
      return '<div class="history-item' + (it.is_favorite ? ' fav' : '') + '" data-id="' + it.id + '">' +
        '<div class="hi-title">' + esc(it.title) + '</div>' +
        '<div class="hi-meta">' + [topicLabel(it.topic), LABELS[it.difficulty], LABELS[it.qtype]].filter(Boolean).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') +
        '<span class="hi-date">' + esc((it.created_at || '').slice(0, 10)) + '</span></div>' +
        '<div class="hi-actions">' +
        '<button class="btn mini hi-load">打开</button>' +
        '<button class="btn mini hi-fav">' + (it.is_favorite ? '★' : '☆') + '</button>' +
        '<button class="btn mini danger hi-del">删除</button>' +
        '</div></div>';
    }).join('');
    $$('#historyList .hi-load').forEach(function (b) {
      b.addEventListener('click', function () { openHistoryItem(b.closest('.history-item').dataset.id); });
    });
    $$('#historyList .hi-fav').forEach(function (b) {
      b.addEventListener('click', function () { toggleHistoryFav(b.closest('.history-item').dataset.id); });
    });
    $$('#historyList .hi-del').forEach(function (b) {
      b.addEventListener('click', function () { deleteHistoryItem(b.closest('.history-item').dataset.id); });
    });
  }

  function openHistoryItem(id) {
    var it = (state.historyCache || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!it) return;
    loadRecord(it);
    closeHistory();
    toast('已加载题目：' + it.title);
  }

  function toggleHistoryFav(id) {
    apiJSON('/api/history/' + id + '/favorite', { method: 'POST' }).then(function (j) {
      var it = (state.historyCache || []).filter(function (x) { return String(x.id) === String(id); })[0];
      if (it) it.is_favorite = j.data.is_favorite;
      renderHistory();
    }).catch(function (e) { toast(e.message, 'error'); });
  }

  function deleteHistoryItem(id) {
    if (!confirm('确定删除这道题吗？')) return;
    apiJSON('/api/history/' + id, { method: 'DELETE' }).then(function () {
      toast('已删除');
      refreshHistory();
    }).catch(function (e) { toast(e.message, 'error'); });
  }

  function toggleCurrentFav() {
    if (!state.current) return;
    var rec = state.current.record;
    if (rec && rec.id) {
      apiJSON('/api/history/' + rec.id + '/favorite', { method: 'POST' }).then(function (j) {
        rec.is_favorite = j.data.is_favorite;
        syncFavButton(j.data.is_favorite);
        toast(j.data.is_favorite ? '已收藏 ⭐' : '已取消收藏');
        refreshHistory();
      }).catch(function (e) { toast(e.message, 'error'); });
    } else {
      // 示例题：先存入历史再收藏
      var prog = state.current.program;
      apiJSON('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          geodsl: state.current.geodsl,
          title: state.current.record.title,
          grade: state.current.record.grade,
          stage: state.current.record.stage,
          topic: state.current.record.topic || '',
          difficulty: state.current.record.difficulty || 'medium',
          qtype: state.current.record.qtype || 'calc',
          questions: GeoDSL.questionList(prog).map(function (q) { return q.text; }),
          source: 'example'
        })
      }).then(function (j) {
        state.current.record = j.data;
        return apiJSON('/api/history/' + j.data.id + '/favorite', { method: 'POST' });
      }).then(function (j2) {
        state.current.record.is_favorite = j2.data.is_favorite;
        syncFavButton(j2.data.is_favorite);
        toast('已收藏 ⭐');
        refreshHistory();
      }).catch(function (e) { toast(e.message, 'error'); });
    }
  }

  function saveManual() {
    if (!state.current) return;
    var parsed = GeoDSL.parse(state.current.geodsl);
    if (parsed.errors.length) { toast('语法有错误，无法保存', 'error'); return; }
    apiJSON('/api/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        geodsl: state.current.geodsl,
        title: parsed.program.meta.title || '手动题目',
        grade: parsed.program.meta.grade || 7,
        stage: (parsed.program.meta.grade || 7) <= 6 ? 'primary' : 'junior',
        questions: GeoDSL.questionList(parsed.program).map(function (q) { return q.text; }),
        source: 'manual'
      })
    }).then(function (j) {
      state.current.record = j.data;
      syncFavButton(j.data.is_favorite);
      toast('已保存到历史记录');
      refreshHistory();
    }).catch(function (e) { toast(e.message, 'error'); });
  }

  /* ================= 面板/弹窗 ================= */

  function switchTab(name) {
    $$('.tab-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === name); });
    ['question', 'editor', 'explain'].forEach(function (t) {
      $('#tab-' + t).classList.toggle('active', t === name);
    });
  }

  function openHistory() { $('#historyDrawer').classList.add('open'); refreshHistory(); }
  function closeHistory() { $('#historyDrawer').classList.remove('open'); }

  function openExamples() {
    var list = $('#examplesList');
    list.innerHTML = GeoExamples.list.map(function (e) {
      return '<div class="example-card" data-id="' + e.id + '">' +
        '<div class="ex-title">' + esc(e.title) + '</div>' +
        '<div class="ex-desc">' + esc(e.description) + '</div>' +
        '<div class="ex-tags"><span class="chip ' + e.difficulty + '">' + e.difficultyLabel + '</span>' +
        '<span class="chip">' + e.grade + '年级</span></div>' +
        '</div>';
    }).join('');
    $$('#examplesList .example-card').forEach(function (card) {
      card.addEventListener('click', function () {
        var ex = GeoExamples.byId[card.dataset.id];
        loadRecord({
          geodsl: ex.geodsl,
          title: ex.title,
          grade: ex.grade,
          stage: ex.stage,
          topic: '',
          difficulty: ex.difficulty,
          qtype: 'calc',
          questions: [],
          is_favorite: false,
          source: 'example'
        });
        $('#examplesDialog').close();
        toast('已加载示例：' + ex.title);
      });
    });
    $('#examplesDialog').showModal();
  }

  /* ================= 事件绑定 ================= */

  function bindEvents() {
    $('#btnGenerate').addEventListener('click', doGenerate);
    $('#stageSel').addEventListener('change', renderGradeSelect);
    $('#gradeSel').addEventListener('change', renderTopicSelect);
    $('#btnExamples').addEventListener('click', openExamples);
    $('#btnTheme').addEventListener('click', function () {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', state.theme);
      localStorage.setItem('geodsl-theme', state.theme);
      $('#btnTheme').textContent = state.theme === 'dark' ? '☀️' : '🌙';
    });
    $('#btnHistory').addEventListener('click', openHistory);
    $('#historyClose').addEventListener('click', closeHistory);
    $('#historyMask').addEventListener('click', closeHistory);
    $('#historyFavFilter').addEventListener('click', function () {
      this.classList.toggle('active');
      refreshHistory();
    });
    $('#btnExplain').addEventListener('click', startExplain);
    $('#btnFav').addEventListener('click', toggleCurrentFav);
    $('#btnCopy').addEventListener('click', function () {
      if (!state.current) return;
      var done = function () { toast('题目代码已复制'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(state.current.geodsl).then(done, function () { fallbackCopy(state.current.geodsl); done(); });
      } else { fallbackCopy(state.current.geodsl); done(); }
    });
    $('#qCodeToggle').addEventListener('click', function () {
      var code = $('#qCode');
      code.classList.toggle('show');
      this.textContent = code.classList.contains('show') ? '⌃ 收起 GeoDSL 代码' : '⌄ 查看 GeoDSL 代码';
    });
    $('#btnEdit').addEventListener('click', function () { switchTab('editor'); });
    $('#btnEditorExplain').addEventListener('click', function () {
      if (!state.current) return;
      var text = state.editor.getValue();
      if (!text.trim()) return;
      state.current.geodsl = text;
      refreshFigure();
      startExplain();
    });
    $('#btnSaveManual').addEventListener('click', saveManual);
    $$('.tab-btn').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });
    // 图形工具栏
    $('#btnFit').addEventListener('click', function () {
      state.viewVB = null;
      refreshFigure();
    });
    $('#btnReset').addEventListener('click', function () {
      state.viewVB = null;
      state.dragFixed = {};
      refreshFigure();
    });
    $('#btnZoomIn').addEventListener('click', function () {
      var wrap = $('#svgWrap');
      var rect = wrap.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.8);
    });
    $('#btnZoomOut').addEventListener('click', function () {
      var wrap = $('#svgWrap');
      var rect = wrap.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.25);
    });
    $('#btnAux').addEventListener('click', function () {
      state.auxVisible = !state.auxVisible;
      if (state.current && state.current.render) state.current.render.setAux(state.auxVisible);
      syncAuxButton();
    });
    $('#btnMeasure').addEventListener('click', function () {
      state.measureMode = !state.measureMode;
      state.measurePts = [];
      clearMeasureOverlay();
      this.classList.toggle('active', state.measureMode);
      refreshFigure();
      if (state.measureMode) toast('测量模式：依次点击 2 个点测距离、3 个点测三角形面积');
    });
    $('#btnAnswer').addEventListener('click', function () {
      state.answerShown = !state.answerShown;
      this.classList.toggle('active', state.answerShown);
      var fin = $('#explainOut .ex-final');
      if (!fin) {
        if (state.explain.completed) toast('本次讲解没有「最终结论」部分');
        else toast('请先完成一次 AI 讲解');
        return;
      }
      fin.style.display = state.answerShown ? '' : 'none';
    });
    // 追问
    $('#btnFollowup').addEventListener('click', doFollowup);
    $('#followupInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doFollowup(); }
    });
    $('#explainEmpty .btn').addEventListener('click', startExplain);
    // 示例弹窗关闭
    $('#examplesClose').addEventListener('click', function () { $('#examplesDialog').close(); });
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  /* ================= 启动 ================= */

  document.addEventListener('DOMContentLoaded', function () {
    initTheme();
    bindEvents();
    initEditor();
    initFilters();
    // 默认加载示例 1
    var ex = GeoExamples.byId['example-1'];
    loadRecord({
      geodsl: ex.geodsl, title: ex.title, grade: ex.grade, stage: ex.stage,
      topic: '', difficulty: ex.difficulty, qtype: 'calc', questions: [],
      is_favorite: false, source: 'example'
    });
  });

  window.GeoApp = { state: state };
})();

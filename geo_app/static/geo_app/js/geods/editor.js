/**
 * GeoDSL 代码编辑器（原生实现，无依赖）
 * =====================================
 * 特性：行号、语法高亮、错误行标注（红/黄）、Tab 缩进、滚动同步、
 *       防抖 change 事件、点击诊断定位。
 * 实现：透明 textarea 叠在带高亮的 <pre> 之上，行号独立 gutter。
 */
(function (global) {
  'use strict';

  var BUILTIN_KEYWORDS = 'point|segment|line|ray|angle|vector|triangle|right_triangle|isosceles_triangle|' +
    'equilateral_triangle|parallelogram|rectangle|rhombus|square|trapezoid|right_trapezoid|' +
    'isosceles_trapezoid|regular_polygon|polygon|circle|arc|sector|chord|midpoint|foot|intersection|' +
    'circumcenter|incenter|centroid|reflect|divide|lies_on|is_tangent_to|is_center|collinear|horizontal|' +
    'is_left_of|is_above|is_acute|is_on_minor_arc|rotate|around|reflect|over|translate|by|connect|draw|' +
    'perpendicular|parallel|through|meets|tangent|touch|extend|equal_mark|equal_angle_mark|parallel_mark|' +
    'right_angle|length_label|angle_label|area_label|hide_label|offset_label|true|false|mode|width|height|' +
    'grid|axis|auto_label|scale_fit|padding|unit|x_range|y_range|auto|coordinate|draggable|toggle_aux|' +
    'realtime_calc|show_answer|measure_tool|slider|on|of|at|to|from|center|diameter|passes|level|area|' +
    'perimeter|radius|equal|ratio|intersects|congruent|similar';
  var KWSET = {};
  BUILTIN_KEYWORDS.split('|').forEach(function (k) { KWSET[k] = true; });
  var BLOCK_NAMES = { META: 1, CANVAS: 1, DEF: 1, STYLE: 1, MARK: 1, GIVEN: 1, AUX: 1, INTERACTIVE: 1, QUESTION: 1 };

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /**
   * 正确的分词式高亮：逐个 token 生成 span，绝不在已生成的 HTML 上二次替换
   * （否则 `=`、`"` 等会破坏 span 属性）。
   */
  function highlight(text) {
    var lines = text.split('\n');
    var out = [];
    for (var li = 0; li < lines.length; li++) out.push(highlightLine(lines[li]));
    return out.join('\n');
  }

  function highlightLine(line) {
    var res = '';
    var i = 0, n = line.length;

    // 1) 行首缩进后是区块名（META: 等）
    var m = /^(\s*)(META|CANVAS|DEF|STYLE|MARK|GIVEN|AUX|INTERACTIVE|QUESTION)(\s*:)(.*)$/.exec(line);
    if (m && BLOCK_NAMES[m[2]]) {
      res += esc(m[1]) + '<span class="tk-block">' + esc(m[2]) + '</span>' + esc(m[3]);
      i = m[1].length + m[2].length + m[3].length;
    }

    while (i < n) {
      var ch = line[i];
      // 字符串
      if (ch === '"') {
        var j = i + 1, buf = '';
        while (j < n && line[j] !== '"') {
          if (line[j] === '\\' && line[j + 1] === '"') { buf += '"'; j += 2; }
          else { buf += line[j]; j++; }
        }
        if (j < n) j++;
        res += '<span class="tk-str">"' + esc(buf) + '"</span>';
        i = j;
        continue;
      }
      // 注释 / 平行符 `//`
      if (ch === '/' && line[i + 1] === '/') {
        var rest = line.slice(i + 2).replace(/^[ \t]*/, '');
        if (rest[0] && /[A-Z∠△]/.test(rest[0])) {
          res += '<span class="tk-op">//</span>';
          i += 2;
        } else {
          res += '<span class="tk-cm">' + esc(line.slice(i)) + '</span>';
          i = n;
        }
        continue;
      }
      // 数字（含单位）
      var mn = /^(?:\d+(?:\.\d+)?|\.\d+)(?:cm²|cm|°|rad)?/.exec(line.slice(i));
      if (mn) {
        res += '<span class="tk-num">' + esc(mn[0]) + '</span>';
        i += mn[0].length;
        continue;
      }
      // 标识符 / 关键字
      var mi = /^[A-Za-z_][A-Za-z0-9_]*(?:'|_\d+)?/.exec(line.slice(i));
      if (mi) {
        var word = mi[0];
        var cls = null;
        if (KWSET[word]) cls = 'tk-kw';
        else if (BLOCK_NAMES[word]) cls = 'tk-block';
        res += cls ? '<span class="' + cls + '">' + esc(word) + '</span>' : esc(word);
        i += word.length;
        continue;
      }
      // 数学符号 / 运算符
      if ('∠△⊥≅≠≤≥∩~=:+-*/,()[] .#'.indexOf(ch) >= 0) {
        res += '<span class="tk-op">' + esc(ch) + '</span>';
        i++;
        continue;
      }
      res += esc(ch);
      i++;
    }
    return res;
  }

  function Editor(container, options) {
    this.options = options || {};
    this.listeners = {};
    this.diags = {};
    this.debounceTimer = null;

    container.classList.add('geods-editor');

    var gutter = document.createElement('div');
    gutter.className = 'ed-gutter';
    var body = document.createElement('div');
    body.className = 'ed-body';
    this.pre = document.createElement('pre');
    this.pre.className = 'ed-highlight';
    this.code = document.createElement('code');
    this.pre.appendChild(this.code);
    this.ta = document.createElement('textarea');
    this.ta.className = 'ed-input';
    this.ta.setAttribute('spellcheck', 'false');
    this.ta.setAttribute('autocapitalize', 'off');
    this.ta.setAttribute('autocomplete', 'off');
    this.ta.setAttribute('wrap', 'off');
    this.ta.value = this.options.value || '';
    body.appendChild(this.pre);
    body.appendChild(this.ta);
    container.appendChild(gutter);
    container.appendChild(body);
    this.gutter = gutter;

    var self = this;
    this.ta.addEventListener('input', function () {
      self.render();
      self.emit('input', self.ta.value);
      clearTimeout(self.debounceTimer);
      self.debounceTimer = setTimeout(function () {
        self.emit('change', self.ta.value);
      }, 320);
    });
    this.ta.addEventListener('scroll', function () {
      self.syncScroll();
    });
    this.ta.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {
        e.preventDefault();
        var start = self.ta.selectionStart, end = self.ta.selectionEnd;
        self.ta.setRangeText('  ', start, end, 'end');
        self.ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    this.render();
  }

  Editor.prototype.render = function () {
    var text = this.ta.value;
    var lines = text.split('\n');
    var n = Math.max(lines.length, 1);
    var gutterHtml = '';
    for (var i = 1; i <= n; i++) {
      var cls = 'ed-ln';
      var d = this.diags[i];
      if (d) {
        if (d.some(function (e) { return e.severity === 'error'; })) cls += ' ed-ln-err';
        else cls += ' ed-ln-warn';
      }
      gutterHtml += '<div class="' + cls + '">' + i + '</div>';
    }
    this.gutter.innerHTML = gutterHtml;
    var html = highlight(text);
    // 错误行底色
    if (Object.keys(this.diags).length) {
      var parts = html.split('\n');
      for (var k = 0; k < parts.length; k++) {
        var dd = this.diags[k + 1];
        if (dd) {
          var sev = dd.some(function (e) { return e.severity === 'error'; }) ? 'err' : 'warn';
          parts[k] = '<span class="ed-line-' + sev + '">' + parts[k] + '</span>';
        }
      }
      html = parts.join('\n');
    }
    this.code.innerHTML = html + '\n';
    this.syncScroll();
  };

  Editor.prototype.syncScroll = function () {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
  };

  Editor.prototype.setValue = function (text) {
    this.ta.value = text == null ? '' : String(text);
    this.render();
  };

  Editor.prototype.getValue = function () {
    return this.ta.value;
  };

  Editor.prototype.setDiagnostics = function (diags) {
    this.diags = diags || {};
    this.render();
  };

  Editor.prototype.scrollToLine = function (line) {
    var target = Math.max(0, (line - 4));
    var lh = parseFloat(getComputedStyle(this.ta).lineHeight) || 18;
    this.ta.scrollTop = target * lh;
    this.ta.focus();
    var pos = 0;
    var lines = this.ta.value.split('\n');
    for (var i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    this.ta.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
  };

  Editor.prototype.on = function (type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  };

  Editor.prototype.emit = function (type, payload) {
    (this.listeners[type] || []).forEach(function (fn) { fn(payload); });
  };

  Editor.prototype.focus = function () { this.ta.focus(); };

  Editor.prototype.highlightText = function (text) { return highlight(text); };

  global.GeoEditor = { create: function (container, options) { return new Editor(container, options || {}); } };
})(typeof window !== 'undefined' ? window : globalThis);

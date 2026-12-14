/**
 * GeoDSL v2.0 解析器（纯 JavaScript，无依赖）
 * ==========================================
 * 职责：
 *  1. 词法分析：按行 tokenize，支持 A'、P_1、∠、△、数字单位（cm/°/rad/cm²）、
 *     `//` 注释与平行符二义性消解（见 tokenizeLine 注释）
 *  2. 语法分析：META/CANVAS/DEF/STYLE/MARK/GIVEN/AUX/INTERACTIVE/QUESTION 九个区块
 *  3. 语义校验：未定义点、重复定义、区块缺失、单位、样式属性等
 *  4. 错误报告：{line, col, message, hint, severity}，hint 为中文修正建议
 *
 * 输出 AST（program）结构说明：
 *  - meta / canvas / interactive：键值对象
 *  - defs：图元定义数组，每个 {kind, name, pts, opts, variant, line}
 *  - styles：{aux, highlight, byId, global}
 *  - marks / givens / aux：语句数组（字段见各 parse 函数）
 *  - questions：{index, text}[]
 *  - errors / warnings：诊断信息数组（parse() 返回值中）
 */
(function (global) {
  'use strict';
  var NS = global.GeoDSL = global.GeoDSL || {};

  /* ================= 常量 ================= */

  var BLOCKS = ['META', 'CANVAS', 'DEF', 'STYLE', 'MARK', 'GIVEN', 'AUX', 'INTERACTIVE', 'QUESTION'];
  var BLOCK_SET = {};
  BLOCKS.forEach(function (b) { BLOCK_SET[b] = true; });

  var DERIVED_FUNCS = {
    midpoint: true, foot: true, intersection: true, circumcenter: true,
    incenter: true, centroid: true, reflect: true, divide: true
  };

  var META_KEYS = { id: true, grade: true, type: true, score: true, source: true, title: true };
  var CANVAS_KEYS = {
    mode: true, width: true, height: true, x_range: true, y_range: true, unit: true,
    grid: true, axis: true, auto_label: true, scale_fit: true, padding: true
  };
  var STYLE_PROPS = {
    stroke: true, stroke_dash: true, stroke_width: true, fill: true, fill_opacity: true,
    font_size: true, font_family: true, label_color: true, background: true
  };
  var SHAPE_KINDS = ['triangle', 'right_triangle', 'isosceles_triangle', 'equilateral_triangle',
    'parallelogram', 'rectangle', 'rhombus', 'square', 'trapezoid', 'right_trapezoid',
    'isosceles_trapezoid', 'regular_polygon', 'polygon'];
  var QUAD_KINDS = ['parallelogram', 'rectangle', 'rhombus', 'square', 'trapezoid',
    'right_trapezoid', 'isosceles_trapezoid'];

  /* ================= 词法分析 ================= */

  /**
   * 单行 tokenize。
   * `//` 二义性规则：若 `//` 之后（跳过空白）以大写字母/∠/△ 开头，则视为平行符；
   * 否则视为注释。因此 `AB // CD` 是平行，`AB = 5cm // 说明` 是注释。
   */
  function tokenizeLine(text, lineNo, errors) {
    var tokens = [];
    var i = 0, n = text.length;
    while (i < n) {
      var ch = text[i];
      if (ch === ' ' || ch === '\t') { i++; continue; }
      if (ch === '/' && text[i + 1] === '/') {
        var rest = text.slice(i + 2).replace(/^[ \t]*/, '');
        var nextCh = rest[0];
        if (nextCh && /[A-Z∠△]/.test(nextCh)) {
          tokens.push({ type: 'op', value: '//', col: i }); i += 2; continue;
        }
        break; // 注释：本行结束
      }
      if (ch === '"') {
        var j = i + 1, buf = '';
        while (j < n && text[j] !== '"') {
          if (text[j] === '\\' && text[j + 1] === '"') { buf += '"'; j += 2; }
          else { buf += text[j]; j++; }
        }
        if (j >= n) {
          errors.push({ line: lineNo, col: i + 1, severity: 'error',
            message: '字符串未闭合：缺少结尾的双引号 "',
            hint: '用英文双引号把值括起来，例如 title = "等腰三角形"' });
          break;
        }
        tokens.push({ type: 'str', value: buf, col: i });
        i = j + 1; continue;
      }
      if (ch === '∠') { tokens.push({ type: 'ang', value: '∠', col: i }); i++; continue; }
      if (ch === '△') { tokens.push({ type: 'tri', value: '△', col: i }); i++; continue; }
      var m = /^([0-9]+(?:\.[0-9]+)?|\.[0-9]+)(cm²|cm|°|rad)?/.exec(text.slice(i));
      if (m) {
        tokens.push({ type: 'num', value: parseFloat(m[1]), raw: m[0], unit: m[2] || null, col: i });
        i += m[0].length; continue;
      }
      var mId = /^[A-Z](?:'|_\d+)?/.exec(text.slice(i));
      if (mId) {
        tokens.push({ type: 'id', value: mId[0], col: i });
        i += mId[0].length; continue;
      }
      var mKw = /^[a-z_][a-z0-9_]*/.exec(text.slice(i));
      if (mKw) {
        tokens.push({ type: 'kw', value: mKw[0], col: i });
        i += mKw[0].length; continue;
      }
      if ('⊥≅≠≤≥'.indexOf(ch) >= 0) {
        tokens.push({ type: 'op', value: ch, col: i }); i++; continue;
      }
      if ('=:∩~+-*/()[],.#'.indexOf(ch) >= 0) {
        tokens.push({ type: 'op', value: ch, col: i }); i++; continue;
      }
      tokens.push({ type: 'err', value: ch, col: i });
      errors.push({ line: lineNo, col: i + 1, severity: 'error',
        message: '存在无法识别的字符 "' + ch + '"',
        hint: 'GeoDSL 使用 ASCII 与数学符号（∠ ⊥ ∥ ≅ 等）；中文只允许出现在 META 的字符串值里' });
      i++;
    }
    return tokens;
  }

  /* ================= 基础工具 ================= */

  function errAt(errors, tok, message, hint, severity) {
    errors.push({
      line: tok ? tok.line : 0, col: tok ? (tok.col + 1) : 1,
      severity: severity || 'error', message: message, hint: hint || ''
    });
  }

  function attachLine(tokens, lineNo) {
    for (var k = 0; k < tokens.length; k++) tokens[k].line = lineNo;
    return tokens;
  }

  function tokenDesc(t) {
    if (!t) return '行尾';
    if (t.type === 'kw') return '关键字 "' + t.value + '"';
    if (t.type === 'id') return '标识符 "' + t.value + '"';
    if (t.type === 'num') return '数字 "' + t.raw + '"';
    if (t.type === 'str') return '字符串';
    if (t.type === 'ang') return '∠';
    if (t.type === 'tri') return '△';
    return '符号 "' + t.value + '"';
  }

  function expectType(toks, i, type, what, errors) {
    if (!toks[i] || toks[i].type !== type) {
      errAt(errors, toks[i] || toks[toks.length - 1], '缺少' + what + '（应为' + type + '，实际是 ' + tokenDesc(toks[i]) + '）',
        '请按 GeoDSL 语法补齐' + what);
      return null;
    }
    return toks[i];
  }

  /* ---- 对象引用解析 ---- */
  /**
   * 读取一个对象引用：点 / 线段（两个连续大写标识符）/ 角（∠ABC）/ 三角形（△ABC）/
   * 派生点（midpoint(AB) 等）。返回 {type, name, pts, f, args, raw} 与新下标。
   */
  function readRef(toks, i, errors) {
    var t = toks[i];
    if (!t) return { ref: null, i: i };
    if (t.type === 'kw' && DERIVED_FUNCS[t.value] && toks[i + 1] && toks[i + 1].value === '(') {
      return readDerived(toks, i, errors);
    }
    if (t.type === 'ang') {
      var ids = [];
      var j = i + 1;
      while (toks[j] && toks[j].type === 'id' && ids.length < 3) { ids.push(toks[j].value); j++; }
      if (ids.length < 3) {
        errAt(errors, t, '角引用不完整：∠ 后需要 3 个点（如 ∠ABC）',
          '写法示例：∠ABC（顶点 B 在中间）');
      }
      return { ref: { type: 'angle', name: ids.join(''), pts: ids, raw: '∠' + ids.join('') }, i: j };
    }
    if (t.type === 'tri') {
      var tids = [];
      var k = i + 1;
      while (toks[k] && toks[k].type === 'id' && tids.length < 3) { tids.push(toks[k].value); k++; }
      if (tids.length < 3) {
        errAt(errors, t, '三角形引用不完整：△ 后需要 3 个顶点（如 △ABC）',
          '写法示例：area(△ABC)');
      }
      return { ref: { type: 'tri', name: tids.join(''), pts: tids, raw: '△' + tids.join('') }, i: k };
    }
    if (t.type === 'id') {
      var ids2 = [t.value];
      var j2 = i + 1;
      while (toks[j2] && toks[j2].type === 'id') { ids2.push(toks[j2].value); j2++; }
      if (ids2.length === 1) return { ref: { type: 'point', name: t.value, pts: [t.value] }, i: j2 };
      if (ids2.length === 2) return { ref: { type: 'seg', name: ids2.join(''), pts: ids2 }, i: j2 };
      // 3 个及以上连续大写字母：视为多边形/三角形顶点列表（DEF 中 triangle ABC 等写法）
      return { ref: { type: 'poly', name: ids2.join(''), pts: ids2 }, i: j2 };
    }
    errAt(errors, t, '无法识别对象引用：' + tokenDesc(t),
      '对象应为点（A）、线段（AB）、角（∠ABC）、三角形（△ABC）或派生点（midpoint(AB)）');
    return { ref: null, i: i + 1 };
  }

  function readDerived(toks, i, errors) {
    var f = toks[i].value;
    var j = i + 2; // 跳过 '('
    var args = [];
    var raw = f + '(';
    var ok = true;
    function pushArg(arg, txt) {
      args.push(arg);
      raw += (args.length > 1 ? ', ' : '') + txt;
    }
    function needComma() {
      if (toks[j] && toks[j].value === ',') { j++; return true; }
      return false;
    }
    function finish() {
      if (!toks[j] || toks[j].value !== ')') {
        errAt(errors, toks[j] || toks[toks.length - 1], '派生点 ' + f + '(...) 缺少右括号 ")"',
          '写法示例：midpoint(AB)、foot(A, BC)、divide(AB, 2:3)');
        ok = false;
      } else { j++; }
      raw += ')';
    }
    if (f === 'midpoint') {
      var r = readRef(toks, j, errors); j = r.i;
      if (r.ref && (r.ref.type === 'seg')) pushArg({ type: 'seg', name: r.ref.name, pts: r.ref.pts }, r.ref.name);
      else errAt(errors, toks[j] || toks[i], 'midpoint 的参数必须是线段（两个点），如 midpoint(AB)');
      finish();
    } else if (f === 'foot' || f === 'reflect') {
      var r1 = readRef(toks, j, errors); j = r1.i; needComma();
      var r2 = readRef(toks, j, errors); j = r2.i;
      if (r1.ref && r1.ref.type === 'point') pushArg({ type: 'point', name: r1.ref.name }, r1.ref.name);
      else errAt(errors, toks[i], f + ' 的第 1 个参数必须是点（如 A）');
      if (r2.ref && r2.ref.type === 'seg') pushArg({ type: 'seg', name: r2.ref.name, pts: r2.ref.pts }, r2.ref.name);
      else errAt(errors, toks[i], f + ' 的第 2 个参数必须是线段（如 BC）');
      finish();
    } else if (f === 'intersection') {
      var r3 = readRef(toks, j, errors); j = r3.i; needComma();
      var r4 = readRef(toks, j, errors); j = r4.i;
      if (r3.ref && (r3.ref.type === 'seg' || r3.ref.type === 'point')) pushArg({ type: 'seg', name: r3.ref.name, pts: r3.ref.pts }, r3.ref.name);
      if (r4.ref && (r4.ref.type === 'seg' || r4.ref.type === 'point')) pushArg({ type: 'seg', name: r4.ref.name, pts: r4.ref.pts }, r4.ref.name);
      finish();
    } else if (f === 'circumcenter' || f === 'incenter' || f === 'centroid') {
      var r5 = readRef(toks, j, errors); j = r5.i;
      if (r5.ref && r5.ref.type === 'tri') pushArg({ type: 'tri', name: r5.ref.name, pts: r5.ref.pts }, '△' + r5.ref.name);
      else errAt(errors, toks[i], f + ' 的参数必须是三角形，如 ' + f + '(△ABC)');
      finish();
    } else if (f === 'divide') {
      var r6 = readRef(toks, j, errors); j = r6.i; needComma();
      var n1 = toks[j], n2;
      if (n1 && n1.type === 'num' && toks[j + 1] && toks[j + 1].value === ':' && toks[j + 2] && toks[j + 2].type === 'num') {
        n2 = toks[j + 2]; j += 3;
        pushArg({ type: 'seg', name: r6.ref ? r6.ref.name : '', pts: r6.ref ? r6.ref.pts : [] }, r6.ref ? r6.ref.name : '');
        pushArg({ type: 'ratio', m: n1.value, n: n2.value }, n1.raw + ':' + n2.raw);
      } else {
        errAt(errors, toks[i], 'divide 的第 2 个参数必须是比例（如 2:3）', '写法示例：divide(AB, 2:3)');
      }
      finish();
    }
    return { ref: { type: 'derived', f: f, args: args, raw: raw, ok: ok }, i: j };
  }

  /* ---- 表达式解析（GIVEN 数量关系右侧 / 链式相等） ---- */
  function parseExpr(toks, i, errors, sliderId) {
    // expr := term (('+'|'-') term)*
    // term := factor (('*'|'/'|':') factor)*
    // factor := num | ref(len/angle) | funcCall | '(' expr ')' | sliderId | '-' factor
    function factor() {
      var t = toks[i];
      if (!t) { errAt(errors, toks[toks.length - 1], '表达式不完整', '请在 = 右侧写出完整表达式'); return null; }
      if (t.type === 'num') { i++; return { t: 'num', v: t.value, unit: t.unit }; }
      if (t.value === '-') { i++; var f = factor(); return f ? { t: 'neg', a: f } : null; }
      if (t.value === '(') {
        i++; var e = expr(); 
        if (toks[i] && toks[i].value === ')') i++;
        else errAt(errors, toks[i] || toks[toks.length - 1], '缺少右括号 ")"', '成对使用括号');
        return e;
      }
      if (t.type === 'kw' && (t.value === 'area' || t.value === 'perimeter' || t.value === 'radius')) {
        var fname = t.value; i++;
        if (!toks[i] || toks[i].value !== '(') { errAt(errors, toks[i], fname + ' 后需要括号', '写法示例：area(△ABC)'); return null; }
        i++;
        var r;
        if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'circle' && toks[i + 1] && toks[i + 1].type === 'id') {
          r = { ref: { type: 'circle', name: toks[i + 1].value }, i: i + 2 };
        } else {
          r = readRef(toks, i, errors);
        }
        i = r.i;
        if (!toks[i] || toks[i].value !== ')') { errAt(errors, toks[i], fname + '(…) 缺少右括号', '写法示例：area(△ABC)'); }
        else i++;
        return { t: 'func', f: fname, ref: r.ref };
      }
      if (t.type === 'kw' && sliderId && t.value === sliderId) { i++; return { t: 'slider', id: t.value }; }
      var r2 = readRef(toks, i, errors); i = r2.i;
      if (!r2.ref) return null;
      if (r2.ref.type === 'seg') return { t: 'len', ref: r2.ref };
      if (r2.ref.type === 'angle') return { t: 'ang', ref: r2.ref };
      if (r2.ref.type === 'point') return { t: 'len', ref: { type: 'seg', name: r2.ref.name, pts: r2.ref.pts } };
      errAt(errors, t, '表达式中无法使用该对象引用', '表达式支持：长度（AB）、角度（∠ABC）、area/perimeter/radius 函数与数字');
      return null;
    }
    function term() {
      var left = factor();
      if (!left) return null;
      while (toks[i] && (toks[i].value === '*' || toks[i].value === '/' || toks[i].value === ':')) {
        var op = toks[i].value; i++;
        var right = factor();
        if (!right) return left;
        left = { t: 'bin', op: op, a: left, b: right };
      }
      return left;
    }
    function expr() {
      var left = term();
      if (!left) return null;
      while (toks[i] && (toks[i].value === '+' || toks[i].value === '-')) {
        var op = toks[i].value; i++;
        var right = term();
        if (!right) return left;
        left = { t: 'bin', op: op, a: left, b: right };
      }
      return left;
    }
    return { e: expr(), i: i };
  }

  /* ================= 区块拆分 ================= */

  function splitBlocks(text, errors) {
    var raw = text.replace(/\r\n?/g, '\n').split('\n');
    var blocks = [];
    var cur = null;
    var lineNo = 0;
    for (var li = 0; li < raw.length; li++) {
      lineNo = li + 1;
      var line = raw[li];
      var m = /^\s*([A-Z][A-Z0-9_]*)\s*:\s*(.*)$/.exec(line);
      if (m) {
        var name = m[1];
        if (BLOCK_SET[name]) {
          if (m[2].trim() !== '') {
            errors.push({ line: lineNo, col: 1, severity: 'error',
              message: '区块声明 ' + name + ': 后不能跟其他内容',
              hint: '区块名独占一行，内容写在下一行并缩进' });
          }
          cur = { name: name, lineNo: lineNo, lines: [] };
          blocks.push(cur);
          continue;
        }
        errors.push({ line: lineNo, col: 1, severity: 'error',
          message: '未知区块名 "' + name + '"',
          hint: '支持的区块：' + BLOCKS.join('、') });
        cur = null;
        continue;
      }
      var trimmed = line.trim();
      if (trimmed === '' || trimmed.indexOf('//') === 0) continue;
      if (!cur) {
        errors.push({ line: lineNo, col: 1, severity: 'error',
          message: '语句必须位于区块内：' + trimmed.slice(0, 40),
          hint: '先写区块声明（如 DEF:），再把语句缩进写在区块内' });
        continue;
      }
      cur.lines.push({ no: lineNo, text: line });
    }
    return blocks;
  }

  /* ================= 各区块解析 ================= */

  function parseMeta(lines, errors) {
    var meta = { id: '', grade: null, type: 'calc', score: 0, source: '', title: '' };
    lines.forEach(function (ln) {
      var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
      if (!toks.length) return;
      var key = toks[0].type === 'kw' ? toks[0].value : null;
      if (!key || !toks[1] || toks[1].value !== '=') {
        errAt(errors, toks[0], 'META 语句格式应为：键 = 值（如 grade = 8）', '写法示例：title = "等腰三角形"');
        return;
      }
      if (!META_KEYS[key]) {
        errors.push({ line: ln.no, col: 1, severity: 'warning',
          message: 'META 中未识别的键 "' + key + '"（已忽略）',
          hint: '支持的键：id、grade、type、score、source、title' });
        return;
      }
      var v = toks[2];
      var val;
      if (v.type === 'str') val = v.value;
      else if (v.type === 'num') val = v.value;
      else if (v.type === 'kw') val = v.value;
      else { errAt(errors, v, 'META 值类型不正确', '值应为字符串、数字或单词'); return; }
      meta[key] = val;
      if (key === 'type' && ['calc', 'proof', 'choice', 'fill'].indexOf(val) < 0) {
        errors.push({ line: ln.no, col: v.col + 1, severity: 'warning',
          message: '题目类型 "' + val + '" 不是标准值',
          hint: 'type 支持 calc（计算）/ proof（证明）/ choice（选择）/ fill（填空）' });
      }
      if (key === 'grade' && (typeof val !== 'number' || val < 1 || val > 9)) {
        errors.push({ line: ln.no, col: v.col + 1, severity: 'warning',
          message: 'grade 应为 1~9 的数字', hint: '小学 1~6 年级，初中 7~9 年级' });
      }
    });
    return meta;
  }

  function parseCanvas(lines, errors) {
    var canvas = {
      mode: 'auto', width: 500, height: 400, unit: 'cm', grid: false, axis: false,
      auto_label: true, scale_fit: true, padding: 20, x_range: null, y_range: null
    };
    lines.forEach(function (ln) {
      var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
      if (!toks.length) return;
      var key = toks[0].type === 'kw' ? toks[0].value : null;
      if (!key || !toks[1] || toks[1].value !== '=') {
        errAt(errors, toks[0], 'CANVAS 语句格式应为：键 = 值（如 width = 500）', '写法示例：scale_fit = true');
        return;
      }
      if (!CANVAS_KEYS[key]) {
        errors.push({ line: ln.no, col: 1, severity: 'warning',
          message: 'CANVAS 中未识别的键 "' + key + '"（已忽略）',
          hint: '支持的键：mode、width、height、x_range、y_range、unit、grid、axis、auto_label、scale_fit、padding' });
        return;
      }
      if (key === 'x_range' || key === 'y_range') {
        function readNum(k) {
          var sign = 1;
          if (toks[k] && toks[k].value === '-') { sign = -1; k++; }
          if (toks[k] && toks[k].type === 'num') return { v: sign * toks[k].value, i: k + 1 };
          return null;
        }
        if (toks[2] && toks[2].value === '[') {
          var n1 = readNum(3);
          if (n1 && toks[n1.i] && toks[n1.i].value === ',') {
            var n2 = readNum(n1.i + 1);
            if (n2 && toks[n2.i] && toks[n2.i].value === ']') {
              canvas[key] = [n1.v, n2.v];
              if (canvas[key][0] >= canvas[key][1]) {
                errors.push({ line: ln.no, col: 1, severity: 'error', message: key + ' 的最小值应小于最大值' });
              }
              return;
            }
          }
        }
        errAt(errors, toks[2], 'x_range/y_range 格式应为：[最小值, 最大值]（如 [-10, 10]）');
        return;
      }
      var v = toks[2];
      if (key === 'mode') {
        if (v.type === 'kw' && (v.value === 'auto' || v.value === 'coordinate')) canvas.mode = v.value;
        else errAt(errors, v, 'mode 只支持 auto（自动拓扑）或 coordinate（坐标）', '二选一，如 mode = auto');
      } else if (key === 'unit') {
        if (v.type === 'str') canvas.unit = v.value;
        else if (v.type === 'kw') canvas.unit = v.value;
        else errAt(errors, v, 'unit 应为字符串，如 "cm"');
      } else if (key === 'grid' || key === 'axis' || key === 'auto_label' || key === 'scale_fit') {
        if (v.type === 'kw' && (v.value === 'true' || v.value === 'false')) canvas[key] = v.value === 'true';
        else errAt(errors, v, key + ' 只支持 true 或 false');
      } else {
        if (v.type === 'num') canvas[key] = v.value;
        else errAt(errors, v, key + ' 应为数字');
      }
    });
    if (canvas.mode === 'coordinate' && (!canvas.x_range || !canvas.y_range)) {
      errors.push({ line: 0, col: 1, severity: 'warning',
        message: '坐标模式建议同时指定 x_range 与 y_range，保证渲染范围唯一',
        hint: '例如 x_range = [-10, 10] 与 y_range = [-10, 10]' });
    }
    return canvas;
  }

  /* ---- DEF ---- */
  function parseDefLine(toks, errors) {
    var defs = [];
    var i = 0;
    var first = toks[0];
    if (!first || first.type !== 'kw') {
      errAt(errors, first, 'DEF 语句应以图元关键字开头', '支持：point、segment、line、ray、angle、vector、triangle、right_triangle、isosceles_triangle、equilateral_triangle、parallelogram、rectangle、rhombus、square、trapezoid、right_trapezoid、isosceles_trapezoid、regular_polygon、polygon、circle、arc、sector、chord');
      return defs;
    }
    var kind = first.value;
    var line = first.line || 0;

    function oneArgs(need, what, fromIdx) {
      var ref = readRef(toks, fromIdx, errors);
      var r = ref.ref;
      if (!r) return null;
      if (need === 'pt' && r.type !== 'point' && r.type !== 'derived') {
        errAt(errors, toks[fromIdx], what + '应为单个点（如 A）', '写法示例：point A');
        return null;
      }
      if (need === 'seg' && r.type !== 'seg') {
        errAt(errors, toks[fromIdx], what + '应为线段（两个点，如 AB）', '写法示例：segment AB');
        return null;
      }
      if (need === 'seg2' && r.type !== 'seg' && r.type !== 'point') {
        errAt(errors, toks[fromIdx], what + '应为线段（两个点，如 AB）');
        return null;
      }
      return { ref: r, i: ref.i };
    }

    function readBracket(fromIdx) {
      // [key=value] 或 [AB//CD] 或 [A]
      var t = toks[fromIdx];
      if (!t || t.value !== '[') return null;
      var parts = [];
      var j = fromIdx + 1;
      while (toks[j] && toks[j].value !== ']' && j < fromIdx + 8) { parts.push(toks[j]); j++; }
      if (!toks[j]) { errAt(errors, toks[fromIdx], '方括号未闭合：缺少 "]"', '例如 right_triangle ABC [B]'); }
      return { parts: parts, i: j + 1 };
    }

    function basicShape(prefix, needType, nPts, opts) {
      var r = readRef(toks, i, errors); if (!r.ref) return i + 1;
      var ref = r.ref; i = r.i;
      if (!ref.pts || ref.pts.length !== nPts) {
        errAt(errors, toks[i - 1], prefix + ' 需要 ' + nPts + ' 个点（当前为 ' + (ref.pts ? ref.pts.length : 0) + ' 个）',
          '例如 ' + prefix + ' ' + (ref.pts ? ref.pts.join('') : 'ABC') + ' 应含 ' + nPts + ' 个大写字母');
        return i;
      }
      var o = { kind: prefix, name: ref.name, pts: ref.pts, line: line };
      if (opts) o.opts = opts;
      defs.push(o);
      return i;
    }

    while (i < toks.length) {
      if (i > 0) {
        if (toks[i].value === ',') { i++; if (toks[i] && toks[i].type === 'kw' && toks[i].value === kind) i++; }
        else break;
      } else { i = 1; } // 跳过关键字本身
      var done = false;
      switch (kind) {
        case 'point': {
          var r = readRef(toks, i, errors); if (!r.ref) return defs;
          i = r.i;
          var pname = r.ref.type === 'derived' ? r.ref.raw : r.ref.name;
          defs.push({ kind: 'point', name: pname, pts: r.ref.type === 'derived' ? [pname] : (r.ref.pts || [pname]), line: line,
            derived: r.ref.type === 'derived' ? r.ref : null });
          break;
        }
        case 'segment': {
          var r1 = readRef(toks, i, errors); i = r1.i;
          if (!r1.ref || r1.ref.type !== 'seg') { errAt(errors, toks[i], 'segment 需要两个点（如 AB）'); break; }
          defs.push({ kind: 'segment', name: r1.ref.name, pts: r1.ref.pts, line: line }); break;
        }
        case 'line': {
          var r2 = readRef(toks, i, errors); i = r2.i;
          if (!r2.ref) break;
          if (r2.ref.type === 'seg') defs.push({ kind: 'line', name: r2.ref.name, pts: r2.ref.pts, line: line });
          else if (r2.ref.type === 'point') defs.push({ kind: 'line', name: r2.ref.name, pts: null, line: line });
          else errAt(errors, toks[i], 'line 需要两个点（line AB）或一个名称（line l）');
          break;
        }
        case 'ray': {
          var r3 = readRef(toks, i, errors); i = r3.i;
          if (!r3.ref || r3.ref.type !== 'seg') { errAt(errors, toks[i], 'ray 需要两个点（如 ray AP，A 为端点）'); break; }
          defs.push({ kind: 'ray', name: r3.ref.name, pts: r3.ref.pts, line: line }); break;
        }
        case 'angle': {
          if (toks[i] && toks[i].type === 'num') {
            errors.push({ line: line, col: 1, severity: 'warning',
              message: 'angle ' + toks[i].raw + ' 这类编号角仅作引用，无三点信息，无法绘制',
              hint: '需要显示角时请用 angle ABC 形式' });
            defs.push({ kind: 'angle', name: String(toks[i].value), pts: null, line: line });
            i++;
            break;
          }
          var r4 = readRef(toks, i, errors); i = r4.i;
          if (!r4.ref) break;
          if (r4.ref.type === 'angle' || (r4.ref.pts && r4.ref.pts.length === 3)) {
            // 兼容不带 ∠ 前缀的写法：angle BAC
            var aPts = r4.ref.pts;
            defs.push({ kind: 'angle', name: aPts.join(''), pts: aPts, line: line });
          } else errAt(errors, toks[i], 'angle 需要三个点（如 angle ABC 或 ∠ABC）');
          break;
        }
        case 'vector': {
          var r5 = readRef(toks, i, errors); i = r5.i;
          if (!r5.ref || r5.ref.type !== 'seg') { errAt(errors, toks[i], 'vector 需要两个点（如 vector AB）'); break; }
          defs.push({ kind: 'vector', name: r5.ref.name, pts: r5.ref.pts, line: line }); break;
        }
        case 'triangle': { i = basicShape('triangle', 'tri', 3); break; }
        case 'equilateral_triangle': { i = basicShape('equilateral_triangle', 'tri', 3); break; }
        case 'right_triangle': {
          var r6 = readRef(toks, i, errors); i = r6.i;
          if (!r6.ref || !r6.ref.pts || r6.ref.pts.length !== 3) { errAt(errors, toks[i], 'right_triangle 需要 3 个顶点（如 right_triangle ABC [B]）'); break; }
          var br = readBracket(i);
          var vertex = null;
          if (br) { i = br.i; if (br.parts[0] && br.parts[0].type === 'id') vertex = br.parts[0].value;
            else errAt(errors, br.parts[0], 'right_triangle 的方括号内应写直角顶点（如 [B]）'); }
          defs.push({ kind: 'right_triangle', name: r6.ref.name, pts: r6.ref.pts, opts: { rightVertex: vertex }, line: line });
          break;
        }
        case 'isosceles_triangle': {
          var r7 = readRef(toks, i, errors); i = r7.i;
          if (!r7.ref || !r7.ref.pts || r7.ref.pts.length !== 3) { errAt(errors, toks[i], 'isosceles_triangle 需要 3 个顶点（如 isosceles_triangle ABC [A]）'); break; }
          var br2 = readBracket(i);
          var apex = null;
          if (br2) { i = br2.i; if (br2.parts[0] && br2.parts[0].type === 'id') apex = br2.parts[0].value;
            else errAt(errors, br2.parts[0], 'isosceles_triangle 的方括号内应写顶点（如 [A]）'); }
          defs.push({ kind: 'isosceles_triangle', name: r7.ref.name, pts: r7.ref.pts, opts: { apex: apex }, line: line });
          break;
        }
        case 'parallelogram': case 'rectangle': case 'rhombus': case 'square': {
          var r8 = readRef(toks, i, errors); i = r8.i;
          if (!r8.ref || !r8.ref.pts || r8.ref.pts.length !== 4) {
            errAt(errors, toks[i], kind + ' 需要 4 个点（如 ABCD）'); break;
          }
          defs.push({ kind: kind, name: r8.ref.name, pts: r8.ref.pts, line: line }); break;
        }
        case 'trapezoid': {
          var r9 = readRef(toks, i, errors); i = r9.i;
          if (!r9.ref || !r9.ref.pts || r9.ref.pts.length !== 4) {
            errAt(errors, toks[i], 'trapezoid 需要 4 个点（如 ABCD）'); break;
          }
          var br3 = readBracket(i); i = br3 ? br3.i : i;
          defs.push({ kind: 'trapezoid', name: r9.ref.name, pts: r9.ref.pts, opts: { bases: 'AB//CD' }, line: line });
          break;
        }
        case 'right_trapezoid': {
          var r10 = readRef(toks, i, errors); i = r10.i;
          if (!r10.ref || !r10.ref.pts || r10.ref.pts.length !== 4) {
            errAt(errors, toks[i], 'right_trapezoid 需要 4 个点（如 ABCD）'); break;
          }
          var br4 = readBracket(i);
          var rv = null;
          if (br4) { i = br4.i; if (br4.parts[0] && br4.parts[0].type === 'id') rv = br4.parts[0].value;
            else errAt(errors, br4.parts[0], 'right_trapezoid 的方括号内应写直角顶点（如 [A]）'); }
          defs.push({ kind: 'right_trapezoid', name: r10.ref.name, pts: r10.ref.pts, opts: { rightVertex: rv }, line: line });
          break;
        }
        case 'isosceles_trapezoid': {
          var r11 = readRef(toks, i, errors); i = r11.i;
          if (!r11.ref || !r11.ref.pts || r11.ref.pts.length !== 4) {
            errAt(errors, toks[i], 'isosceles_trapezoid 需要 4 个点（如 ABCD）'); break;
          }
          defs.push({ kind: 'isosceles_trapezoid', name: r11.ref.name, pts: r11.ref.pts, line: line }); break;
        }
        case 'regular_polygon': {
          var r12 = readRef(toks, i, errors); i = r12.i;
          if (!r12.ref || !r12.ref.pts || r12.ref.pts.length < 3) {
            errAt(errors, toks[i], 'regular_polygon 需要至少 3 个顶点（如 ABCDE）'); break;
          }
          var br5 = readBracket(i);
          var n = r12.ref.pts.length;
          if (br5) {
            i = br5.i;
            var p0 = br5.parts[0], p1 = br5.parts[1], p2 = br5.parts[2];
            if (p0 && p0.type === 'kw' && p0.value === 'n' && p1 && p1.value === '=' && p2 && p2.type === 'num') {
              n = p2.value;
              if (n !== r12.ref.pts.length) {
                errors.push({ line: line, col: 1, severity: 'warning',
                  message: 'regular_polygon 顶点数（' + r12.ref.pts.length + '）与 n=' + n + ' 不一致，以顶点数为准' });
                n = r12.ref.pts.length;
              }
            } else errAt(errors, br5.parts[0], 'regular_polygon 的方括号格式为 [n=5]');
          }
          defs.push({ kind: 'regular_polygon', name: r12.ref.name, pts: r12.ref.pts, opts: { n: n }, line: line });
          break;
        }
        case 'polygon': {
          var pts = [];
          var j = i;
          while (j < toks.length) {
            if (toks[j].type === 'id') pts.push(toks[j].value);
            else if (toks[j].value !== ',') { errAt(errors, toks[j], 'polygon 的点用逗号分隔（如 polygon A,B,C,D,E）'); break; }
            j++;
          }
          if (pts.length < 3) errAt(errors, toks[i], 'polygon 至少需要 3 个点');
          else defs.push({ kind: 'polygon', name: pts.join(','), pts: pts, line: line });
          i = j; done = true; break;
        }
        case 'circle': {
          var r13 = readRef(toks, i, errors); i = r13.i;
          if (!r13.ref || r13.ref.type !== 'point') { errAt(errors, toks[i], 'circle 后应写圆心（如 circle O）'); break; }
          var opts = {};
          var br6 = readBracket(i);
          if (br6) {
            i = br6.i;
            var q = br6.parts;
            if (q[0] && q[0].type === 'kw' && q[0].value === 'r' && q[1] && q[1].value === '=' && q[2] && q[2].type === 'num') {
              opts.r = q[2].value; opts.rUnit = q[2].unit;
            } else if (q[0] && q[0].type === 'kw' && q[0].value === 'diameter' && q[1] && q[1].value === '=' && q[2] && q[2].type === 'id' && q[3] && q[3].type === 'id') {
              opts.diameter = q[2].value + q[3].value; opts.diameterPts = [q[2].value, q[3].value];
            } else if (q[0] && q[0].type === 'kw' && q[0].value === 'passes' && q[1] && q[1].value === '=' && q[2] && q[2].type === 'id') {
              opts.passes = q[2].value;
            } else {
              errAt(errors, br6.parts[0], 'circle 的方括号格式为 [r=5]、[diameter=AB] 或 [passes=A]');
            }
          }
          defs.push({ kind: 'circle', name: r13.ref.name, center: r13.ref.name, pts: [r13.ref.name], opts: opts, line: line });
          break;
        }
        case 'arc': {
          var r14 = readRef(toks, i, errors); i = r14.i;
          if (!r14.ref || r14.ref.type !== 'seg') { errAt(errors, toks[i], 'arc 需要两个端点（如 arc AB）'); break; }
          var br7 = readBracket(i);
          var center = null;
          if (br7) {
            i = br7.i;
            var q2 = br7.parts;
            if (q2[0] && q2[0].type === 'kw' && q2[0].value === 'center' && q2[1] && q2[1].value === '=' && q2[2] && q2[2].type === 'id') {
              center = q2[2].value;
            } else errAt(errors, br7.parts[0], 'arc 的方括号格式为 [center=O]');
          }
          defs.push({ kind: 'arc', name: r14.ref.name, pts: r14.ref.pts, opts: { center: center }, line: line });
          break;
        }
        case 'sector': {
          var r15 = readRef(toks, i, errors); i = r15.i;
          if (!r15.ref || !r15.ref.pts || r15.ref.pts.length !== 3) {
            errAt(errors, toks[i], 'sector 需要 3 个点（圆心与两个端点，如 sector OAB）'); break;
          }
          defs.push({ kind: 'sector', name: r15.ref.name, pts: r15.ref.pts, line: line }); break;
        }
        case 'chord': {
          var r16 = readRef(toks, i, errors); i = r16.i;
          if (!r16.ref || r16.ref.type !== 'seg') { errAt(errors, toks[i], 'chord 需要两个端点（如 chord AB）'); break; }
          var circle = null;
          if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'of' &&
              toks[i + 1] && toks[i + 1].type === 'kw' && toks[i + 1].value === 'circle' &&
              toks[i + 2] && toks[i + 2].type === 'id') {
            circle = toks[i + 2].value; i += 3;
          } else {
            errAt(errors, toks[i], 'chord 语法为：chord AB of circle O', '补充 of circle O');
          }
          defs.push({ kind: 'chord', name: r16.ref.name, pts: r16.ref.pts, opts: { circle: circle }, line: line });
          break;
        }
        default: {
          errAt(errors, first, '未知图元关键字 "' + kind + '"',
            '支持：point、segment、line、ray、angle、vector、triangle、right_triangle、isosceles_triangle、equilateral_triangle、parallelogram、rectangle、rhombus、square、trapezoid、right_trapezoid、isosceles_trapezoid、regular_polygon、polygon、circle、arc、sector、chord');
          return defs;
        }
      }
      if (done) break;
    }
    return defs;
  }

  function parseStyleValue(toks, i, errors) {
    // 返回值 {value, i}：数字 / 字符串 / 单词 / [n,n] / 颜色(#...)
    var t = toks[i];
    if (!t) return { value: null, i: i };
    if (t.type === 'num') {
      if (toks[i + 1] && toks[i + 1].value === '[' ? false : false) { /* noop */ }
      return { value: t.value, i: i + 1 };
    }
    if (t.type === 'str') return { value: t.value, i: i + 1 };
    if (t.value === '[') {
      var j = i + 1;
      var nums = [];
      while (toks[j] && toks[j].value !== ']' && j < i + 8) {
        if (toks[j].type === 'num') nums.push(toks[j].value);
        j++;
      }
      if (!toks[j]) errAt(errors, toks[i], '数组未闭合，缺少 "]"', '例如 stroke_dash = [4, 4]');
      return { value: nums, i: j + 1 };
    }
    if (t.value === '#') {
      var color = '#', j2 = i + 1;
      while (toks[j2] && (toks[j2].type === 'id' || toks[j2].type === 'kw' || toks[j2].type === 'num')) {
        color += toks[j2].raw !== undefined ? toks[j2].raw : toks[j2].value; j2++;
      }
      return { value: color, i: j2 };
    }
    if (t.type === 'kw') return { value: t.value, i: i + 1 };
    errAt(errors, t, '样式值无法识别', '支持：颜色（red/#3366ff）、数字、[4, 4] 数组、"字符串"');
    return { value: null, i: i + 1 };
  }

  function parseStyle(lines, errors) {
    var styles = { aux: {}, highlight: {}, byId: {}, global: {} };
    var cur = null; // {bucket:'aux'|'highlight'|'global'|'byId', key}
    lines.forEach(function (ln) {
      var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
      if (!toks.length) return;
      var m = /^\s*(\.aux|\.highlight|#(\S+)|global)\s*:\s*(.*)$/.exec(ln.text);
      if (m) {
        if (m[1] === '.aux') cur = { bucket: 'aux' };
        else if (m[1] === '.highlight') cur = { bucket: 'highlight' };
        else if (m[1] === 'global') cur = { bucket: 'global' };
        else cur = { bucket: 'byId', key: m[2] };
        var rest = m[3].trim();
        if (rest !== '') {
          var sub = attachLine(tokenizeLine(rest, ln.no, errors), ln.no);
          parseOneStyleProp(styles, cur, sub, 0, errors);
        }
        return;
      }
      if (toks[0].type === 'kw' && toks[1] && toks[1].value === '=') {
        if (!cur) {
          errAt(errors, toks[0], '样式属性必须写在选择器（.aux: / .highlight: / #元素ID: / global:）之下',
            '先写一行选择器，再缩进写 stroke = 颜色');
          return;
        }
        parseOneStyleProp(styles, cur, toks, 0, errors);
        return;
      }
      if (toks[0].value === '#') {
        // 单行 #ID: 属性 = 值
        var idToks = [], j = 1;
        while (toks[j] && (toks[j].type === 'id' || toks[j].type === 'kw' || toks[j].type === 'num')) { idToks.push(toks[j]); j++; }
        if (toks[j] && toks[j].value === ':') {
          var id = idToks.map(function (t) { return t.raw || t.value; }).join('');
          cur = { bucket: 'byId', key: id };
          parseOneStyleProp(styles, cur, toks, j + 1, errors);
          return;
        }
      }
      errAt(errors, toks[0], '无法识别的 STYLE 语句', '格式：选择器行（.aux: 等）+ 缩进的 属性 = 值');
    });
    return styles;
  }

  function parseOneStyleProp(styles, cur, toks, start, errors) {
    var key = toks[start] && toks[start].type === 'kw' ? toks[start].value : null;
    if (!key || !toks[start + 1] || toks[start + 1].value !== '=') {
      errAt(errors, toks[start], '样式属性格式应为：属性 = 值（如 stroke = red）');
      return;
    }
    if (!STYLE_PROPS[key]) {
      errors.push({ line: (toks[start].line || 0), col: toks[start].col + 1, severity: 'warning',
        message: '未知样式属性 "' + key + '"（已忽略）',
        hint: '支持：stroke、stroke_dash、stroke_width、fill、fill_opacity、font_size、font_family、label_color、background' });
      return;
    }
    var r = parseStyleValue(toks, start + 2, errors);
    if (r.value === null) return;
    if (key === 'stroke_dash') {
      if (!Array.isArray(r.value) || r.value.length < 2) {
        errors.push({ line: (toks[start].line || 0), col: toks[start].col + 1, severity: 'warning',
          message: 'stroke_dash 应为 [实线长, 间隔长] 数组（如 [4, 4]）' });
        return;
      }
    }
    if (cur.bucket === 'byId') {
      if (!styles.byId[cur.key]) styles.byId[cur.key] = {};
      styles.byId[cur.key][key] = r.value;
    } else {
      styles[cur.bucket][key] = r.value;
    }
  }

  function parseMarkLine(toks, errors) {
    var line = toks[0].line || 0;
    var t0 = toks[0];
    if (!t0 || t0.type !== 'kw') {
      errAt(errors, t0, '无法识别的标注语句', '支持：right_angle、equal_mark、equal_angle_mark、parallel_mark、length_label、angle_label、area_label、hide_label、offset_label');
      return null;
    }
    var kind = t0.value;
    var i = 1;
    if (kind === 'right_angle') {
      // right_angle at B of ∠ABC
      var at = null, ang = null;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'at' && toks[i + 1] && toks[i + 1].type === 'id') { at = toks[i + 1].value; i += 2; }
      else { errAt(errors, toks[i], 'right_angle 语法：right_angle at B of ∠ABC', '指定直角顶点'); return null; }
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'of') i++; else { errAt(errors, toks[i], '缺少 of'); return null; }
      var r = readRef(toks, i, errors); i = r.i;
      if (r.ref && r.ref.type === 'angle') ang = { name: r.ref.name, pts: r.ref.pts };
      else { errAt(errors, toks[i], 'right_angle 的 of 后应为角（如 ∠ABC）'); return null; }
      return { kind: 'right_angle', at: at, angle: ang, line: line };
    }
    if (kind === 'equal_mark') {
      // equal_mark on AB, CD [level=2]
      if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'on')) { errAt(errors, toks[i], 'equal_mark 语法：equal_mark on AB, CD'); return null; }
      i++;
      var objs = [];
      while (true) {
        var r1 = readRef(toks, i, errors); i = r1.i;
        if (r1.ref && r1.ref.type === 'seg') objs.push({ name: r1.ref.name, pts: r1.ref.pts });
        else { errAt(errors, toks[i], 'equal_mark 的 on 后应为线段（如 AB）'); break; }
        if (toks[i] && toks[i].value === ',') { i++; continue; }
        break;
      }
      var level = 1;
      if (toks[i] && toks[i].value === '[') {
        var q = toks[i + 1], q2 = toks[i + 2], q3 = toks[i + 3];
        if (q && q.type === 'kw' && q.value === 'level' && q2 && q2.value === '=' && q3 && q3.type === 'num') {
          level = Math.max(1, Math.min(3, q3.value)); i += 5;
        }
      }
      return { kind: 'equal_mark', objs: objs, level: level, line: line };
    }
    if (kind === 'equal_angle_mark') {
      if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'on')) { errAt(errors, toks[i], 'equal_angle_mark 语法：equal_angle_mark on ∠ABC, ∠DEF'); return null; }
      i++;
      var angs = [];
      while (true) {
        var r2 = readRef(toks, i, errors); i = r2.i;
        if (r2.ref && r2.ref.type === 'angle') angs.push({ name: r2.ref.name, pts: r2.ref.pts });
        else { errAt(errors, toks[i], 'equal_angle_mark 的 on 后应为角（如 ∠ABC）'); break; }
        if (toks[i] && toks[i].value === ',') { i++; continue; }
        break;
      }
      return { kind: 'equal_angle_mark', angles: angs, line: line };
    }
    if (kind === 'parallel_mark') {
      if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'on')) { errAt(errors, toks[i], 'parallel_mark 语法：parallel_mark on AB, CD'); return null; }
      i++;
      var segs = [];
      while (true) {
        var r3 = readRef(toks, i, errors); i = r3.i;
        if (r3.ref && r3.ref.type === 'seg') segs.push({ name: r3.ref.name, pts: r3.ref.pts });
        else { errAt(errors, toks[i], 'parallel_mark 的 on 后应为线段（如 AB）'); break; }
        if (toks[i] && toks[i].value === ',') { i++; continue; }
        break;
      }
      return { kind: 'parallel_mark', objs: segs, line: line };
    }
    if (kind === 'length_label') {
      var r4 = readRef(toks, i, errors); i = r4.i;
      if (!r4.ref || r4.ref.type !== 'seg') { errAt(errors, toks[i], 'length_label 后应为线段（如 length_label AB = 5cm）'); return null; }
      if (!toks[i] || toks[i].value !== '=' || !toks[i + 1] || toks[i + 1].type !== 'num') {
        errAt(errors, toks[i], 'length_label 语法：length_label AB = 5cm'); return null;
      }
      return { kind: 'length_label', obj: { name: r4.ref.name, pts: r4.ref.pts }, value: toks[i + 1].value, unit: toks[i + 1].unit || 'cm', line: line };
    }
    if (kind === 'angle_label') {
      var r5 = readRef(toks, i, errors); i = r5.i;
      if (!r5.ref || r5.ref.type !== 'angle') { errAt(errors, toks[i], 'angle_label 后应为角（如 angle_label ∠ABC = 30°）'); return null; }
      if (!toks[i] || toks[i].value !== '=' || !toks[i + 1] || toks[i + 1].type !== 'num') {
        errAt(errors, toks[i], 'angle_label 语法：angle_label ∠ABC = 30°'); return null;
      }
      return { kind: 'angle_label', angle: { name: r5.ref.name, pts: r5.ref.pts }, value: toks[i + 1].value, unit: toks[i + 1].unit || '°', line: line };
    }
    if (kind === 'area_label') {
      var r6 = readRef(toks, i, errors); i = r6.i;
      if (!r6.ref || (r6.ref.type !== 'tri' && r6.ref.type !== 'seg')) { errAt(errors, toks[i], 'area_label 后应为三角形（如 area_label △ABC = 12cm²）'); return null; }
      if (!toks[i] || toks[i].value !== '=' || !toks[i + 1] || toks[i + 1].type !== 'num') {
        errAt(errors, toks[i], 'area_label 语法：area_label △ABC = 12cm²'); return null;
      }
      return { kind: 'area_label', obj: { name: r6.ref.name, pts: r6.ref.pts }, value: toks[i + 1].value, unit: toks[i + 1].unit || 'cm²', line: line };
    }
    if (kind === 'hide_label') {
      var r7 = readRef(toks, i, errors); i = r7.i;
      if (!r7.ref || r7.ref.type !== 'point') { errAt(errors, toks[i], 'hide_label 后应为点（如 hide_label O）'); return null; }
      return { kind: 'hide_label', point: r7.ref.name, line: line };
    }
    if (kind === 'offset_label') {
      var r8 = readRef(toks, i, errors); i = r8.i;
      if (!r8.ref || r8.ref.type !== 'point') { errAt(errors, toks[i], 'offset_label 后应为点（如 offset_label A [10, -5]）'); return null; }
      if (!(toks[i] && toks[i].value === '[' && toks[i + 1] && toks[i + 1].type === 'num' &&
            toks[i + 2] && toks[i + 2].value === ',' && toks[i + 3] && toks[i + 3].type === 'num' && toks[i + 4] && toks[i + 4].value === ']')) {
        errAt(errors, toks[i], 'offset_label 语法：offset_label A [10, -5]'); return null;
      }
      return { kind: 'offset_label', point: r8.ref.name, dx: toks[i + 1].value, dy: toks[i + 3].value, line: line };
    }
    errAt(errors, t0, '未知标注关键字 "' + kind + '"',
      '支持：right_angle、equal_mark、equal_angle_mark、parallel_mark、length_label、angle_label、area_label、hide_label、offset_label');
    return null;
  }

  /* ---- GIVEN ---- */
  function parseGivenLine(toks, errors, sliderId) {
    var line = toks[0].line || 0;
    var t0 = toks[0];
    if (!t0) return null;

    // 0) 函数式左值：area(△ABC) = 12cm² / perimeter(△ABC) = 24cm / radius(circle O) = 3cm
    if (t0.type === 'kw' && (t0.value === 'area' || t0.value === 'perimeter' || t0.value === 'radius') &&
        toks[1] && toks[1].value === '(') {
      var fE = parseExpr(toks, 0, errors, sliderId);
      var fi = fE.i;
      if (toks[fi] && toks[fi].value === '=') {
        fi++;
        var rE0 = parseExpr(toks, fi, errors, sliderId);
        if (rE0.e) return { kind: 'equality', eqs: [fE.e, rE0.e], line: line };
      }
      errAt(errors, toks[fi] || t0, '函数式数量关系缺少 = 值（如 area(△ABC) = 12cm²）');
      return null;
    }

    // 预读行首对象引用（点/线段/角/派生点），供后续模式判断
    var segR0 = readRef(toks, 0, errors);

    // 1) 切线：AB is_tangent_to circle O at C
    var i = 0;
    if (segR0.ref && segR0.ref.type === 'seg' && toks[segR0.i] &&
        toks[segR0.i].type === 'kw' && toks[segR0.i].value === 'is_tangent_to') {
      var segR = segR0; i = segR.i + 1; // 跳过 is_tangent_to
      if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'circle' && toks[i + 1] && toks[i + 1].type === 'id')) {
        errAt(errors, toks[i], '切线语法：AB is_tangent_to circle O at C'); return null;
      }
      var circle = toks[i + 1].value; i += 2;
      var atPt = null;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'at' && toks[i + 1] && toks[i + 1].type === 'id') {
        atPt = toks[i + 1].value; i += 2;
      }
      return { kind: 'tangent', seg: segR.ref, circle: circle, at: atPt, line: line };
    }
    // 2) 圆心声明：O is_center of circle O
    if (toks[i + 1] && toks[i + 1].type === 'kw' && toks[i + 1].value === 'is_center') {
      var cR = readRef(toks, i, errors); i = cR.i; i++;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'of' && toks[i + 1] && toks[i + 1].type === 'kw' && toks[i + 1].value === 'circle' && toks[i + 2] && toks[i + 2].type === 'id') {
        return { kind: 'is_center', point: cR.ref && cR.ref.name, circle: toks[i + 2].value, line: line };
      }
      errAt(errors, toks[i], 'is_center 语法：O is_center of circle O'); return null;
    }
    // 3) 共线：A, B, C collinear
    {
      var pts = [];
      var j = i;
      var looksLike = false;
      var k = i;
      while (true) {
        var r = readRef(toks, k, errors);
        if (r.ref && r.ref.type === 'point') { pts.push(r.ref.name); k = r.i; }
        else break;
        if (toks[k] && toks[k].value === ',') { k++; continue; }
        break;
      }
      if (pts.length >= 3 && toks[k] && toks[k].type === 'kw' && toks[k].value === 'collinear') {
        return { kind: 'collinear', pts: pts, line: line };
      }
    }
    // 4) 相交：AB intersects CD at E
    if (segR0.ref && segR0.ref.type === 'seg' && toks[segR0.i] &&
        (toks[segR0.i].value === 'intersects' || toks[segR0.i].value === '∩')) {
      var aR = segR0; i = aR.i + 1;
      var bR = readRef(toks, i, errors); i = bR.i;
      var at = null;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'at' && toks[i + 1] && toks[i + 1].type === 'id') { at = toks[i + 1].value; i += 2; }
      return { kind: 'intersects', a: aR.ref, b: bR.ref, at: at, line: line };
    }
    // 5) 点在…上：D lies_on segment BC / D lies_on line BC / A lies_on circle O
    if (segR0.ref && toks[segR0.i] && toks[segR0.i].type === 'kw' && toks[segR0.i].value === 'lies_on') {
      var dR = segR0; i = dR.i + 1;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'circle' && toks[i + 1] && toks[i + 1].type === 'id') {
        return { kind: 'lies_on', point: dR.ref, on: { type: 'circle', name: toks[i + 1].value }, line: line };
      }
      if (toks[i] && toks[i].type === 'kw' && (toks[i].value === 'segment' || toks[i].value === 'line')) {
        var mode = toks[i].value; i++;
        var sR = readRef(toks, i, errors); i = sR.i;
        if (!sR.ref || sR.ref.type !== 'seg') { errAt(errors, toks[i], 'lies_on ' + mode + ' 后应为线段（如 BC）'); return null; }
        return { kind: 'lies_on', point: dR.ref, on: { type: mode, name: sR.ref.name, pts: sR.ref.pts }, line: line };
      }
      errAt(errors, toks[i], 'lies_on 语法：D lies_on segment BC / D lies_on line BC / A lies_on circle O'); return null;
    }
    // 6) 水平：AB horizontal
    if (segR0.ref && segR0.ref.type === 'seg' && toks[segR0.i] &&
        toks[segR0.i].type === 'kw' && toks[segR0.i].value === 'horizontal') {
      var hR = segR0; i = hR.i + 1;
      if (!hR.ref || hR.ref.type !== 'seg') { errAt(errors, toks[i], 'horizontal 前应为线段（如 AB horizontal）'); return null; }
      return { kind: 'horizontal', obj: { name: hR.ref.name, pts: hR.ref.pts }, line: line };
    }
    // 7) 左右：A is_left_of B
    if (segR0.ref && segR0.ref.type === 'point' && toks[segR0.i] &&
        toks[segR0.i].type === 'kw' && (toks[segR0.i].value === 'is_left_of' || toks[segR0.i].value === 'is_right_of')) {
      var isRightOf = toks[segR0.i].value === 'is_right_of';
      var lR = segR0; i = lR.i + 1;
      var rR = readRef(toks, i, errors); i = rR.i;
      // 兼容 is_right_of：A is_right_of B 等价于 B is_left_of A
      if (isRightOf) return { kind: 'left_of', a: rR.ref && rR.ref.name, b: lR.ref && lR.ref.name, line: line };
      return { kind: 'left_of', a: lR.ref && lR.ref.name, b: rR.ref && rR.ref.name, line: line };
    }
    // 8) 上方：C is_above line AB
    if (segR0.ref && segR0.ref.type === 'point' && toks[segR0.i] &&
        toks[segR0.i].type === 'kw' && toks[segR0.i].value === 'is_above') {
      var pR = segR0; i = pR.i + 1;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'line') i++;
      var lnR = readRef(toks, i, errors); i = lnR.i;
      if (!lnR.ref) { errAt(errors, toks[i], 'is_above 语法：C is_above line AB（或 C is_above A 表示点在点上方）'); return null; }
      if (lnR.ref.type === 'seg') {
        return { kind: 'above', point: pR.ref.name, line: lnR.ref, abovePoint: null, lineNo: line };
      }
      // 兼容 AI 常见的简写：E is_above A —— 表示点 E 在点 A 的正上方（E.y > A.y）
      return { kind: 'above', point: pR.ref.name, line: null, abovePoint: lnR.ref.name || lnR.ref.raw, lineNo: line };
    }
    // 8.5) 下方（兼容写法，规范外但 AI 常用）：C is_below line AB / E is_below F
    if (segR0.ref && segR0.ref.type === 'point' && toks[segR0.i] &&
        toks[segR0.i].type === 'kw' && toks[segR0.i].value === 'is_below') {
      var bR = segR0; i = bR.i + 1;
      if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'line') i++;
      var blR = readRef(toks, i, errors); i = blR.i;
      if (!blR.ref) { errAt(errors, toks[i], 'is_below 语法：C is_below line AB（或 E is_below F 表示点在点下方）'); return null; }
      if (blR.ref.type === 'seg') {
        return { kind: 'below', point: bR.ref.name, line: blR.ref, belowPoint: null, lineNo: line };
      }
      return { kind: 'below', point: bR.ref.name, line: null, belowPoint: blR.ref.name || blR.ref.raw, lineNo: line };
    }
    // 9) 锐角：∠ACB is_acute
    if (toks[i].type === 'ang') {
      var angR2 = readRef(toks, i, errors);
      if (toks[angR2.i] && toks[angR2.i].type === 'kw' && toks[angR2.i].value === 'is_acute') {
        return { kind: 'acute', angle: angR2.ref, line: line };
      }
    }
    // 10) 劣弧：P is_on_minor_arc AB
    if (toks[i + 1] && toks[i + 1].type === 'kw' && toks[i + 1].value === 'is_on_minor_arc') {
      var p2 = readRef(toks, i, errors); i = p2.i; i++;
      var arcR = readRef(toks, i, errors); i = arcR.i;
      return { kind: 'minor_arc', point: p2.ref && p2.ref.name, arc: arcR.ref, line: line };
    }
    // 11) 变换：△ABC rotate around C by 60° to △A'B'C 等
    if (toks[i].type === 'tri') {
      var srcR = readRef(toks, i, errors); i = srcR.i;
      var op = toks[i];
      if (op && op.type === 'kw' && op.value === 'rotate') {
        i++;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'around' && toks[i + 1] && toks[i + 1].type === 'id')) { errAt(errors, toks[i], 'rotate 语法：△ABC rotate around C by 60° to △A\'B\'C'); return null; }
        var center = toks[i + 1].value; i += 2;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'by' && toks[i + 1] && toks[i + 1].type === 'num')) { errAt(errors, toks[i], 'rotate 缺少旋转角（by 60°）'); return null; }
        var angle = toks[i + 1]; i += 2;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'to')) { errAt(errors, toks[i], 'rotate 缺少 to 目标三角形'); return null; }
        i++;
        var dstR = readRef(toks, i, errors); i = dstR.i;
        return { kind: 'rotate', src: srcR.ref, around: center, by: angle.value, dst: dstR.ref, line: line };
      }
      if (op && op.type === 'kw' && op.value === 'reflect') {
        i++;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'over')) { errAt(errors, toks[i], 'reflect 语法：△ABC reflect over BC to △A\'BC'); return null; }
        i++;
        var overR = readRef(toks, i, errors); i = overR.i;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'to')) { errAt(errors, toks[i], 'reflect 缺少 to 目标三角形'); return null; }
        i++;
        var dst2 = readRef(toks, i, errors); i = dst2.i;
        return { kind: 'reflect', src: srcR.ref, over: overR.ref, dst: dst2.ref, line: line };
      }
      if (op && op.type === 'kw' && op.value === 'translate') {
        i++;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'by' && toks[i + 1] && toks[i + 1].type === 'kw' && toks[i + 1].value === 'vector')) { errAt(errors, toks[i], 'translate 语法：△ABC translate by vector AD to △DEF'); return null; }
        i += 2;
        var vecR = readRef(toks, i, errors); i = vecR.i;
        if (!(toks[i] && toks[i].type === 'kw' && toks[i].value === 'to')) { errAt(errors, toks[i], 'translate 缺少 to 目标三角形'); return null; }
        i++;
        var dst3 = readRef(toks, i, errors); i = dst3.i;
        return { kind: 'translate', src: srcR.ref, vector: vecR.ref, dst: dst3.ref, line: line };
      }
    }
    // 12) 平行 / 垂直
    {
      var a2 = readRef(toks, i, errors); i = a2.i;
      var opTok = toks[i];
      // 可选尾缀："at X"（如 DE ⊥ AB at E，表示 E 在 AB 上且为垂足）
      function trailingAt() {
        if (toks[i] && toks[i].type === 'kw' && toks[i].value === 'at' && toks[i + 1] && toks[i + 1].type === 'id') {
          i += 2;
          return toks[i - 1].value;
        }
        return null;
      }
      if (opTok && (opTok.value === '//' || (opTok.type === 'kw' && opTok.value === 'parallel'))) {
        i++;
        var b2 = readRef(toks, i, errors); i = b2.i;
        return { kind: 'parallel', a: a2.ref, b: b2.ref, at: trailingAt(), line: line };
      }
      if (opTok && (opTok.value === '⊥' || (opTok.type === 'kw' && opTok.value === 'perpendicular'))) {
        i++;
        var b3 = readRef(toks, i, errors); i = b3.i;
        return { kind: 'perpendicular', a: a2.ref, b: b3.ref, at: trailingAt(), line: line };
      }
      if (opTok && opTok.value === ':') {
        // AB : BC = 2 : 3
        i++;
        var b4 = readRef(toks, i, errors); i = b4.i;
        if (!(toks[i] && toks[i].value === '=' && toks[i + 1] && toks[i + 1].type === 'num' && toks[i + 2] && toks[i + 2].value === ':' && toks[i + 3] && toks[i + 3].type === 'num')) {
          errAt(errors, toks[i], '比例语法：AB : BC = 2 : 3'); return null;
        }
        return { kind: 'ratio', a: a2.ref, b: b4.ref, m: toks[i + 1].value, n: toks[i + 3].value, line: line };
      }
      if (opTok && opTok.value === '+') {
        // AB + BC = 12（可多段相加）
        var parts = [a2.ref];
        i++;
        while (true) {
          var pr = readRef(toks, i, errors); i = pr.i;
          if (pr.ref && (pr.ref.type === 'seg' || pr.ref.type === 'point')) parts.push(pr.ref);
          else { errAt(errors, toks[i], '求和式中的对象应为线段（如 AB + BC = 12）'); return null; }
          if (toks[i] && toks[i].value === '+') { i++; continue; }
          break;
        }
        if (!(toks[i] && toks[i].value === '=')) { errAt(errors, toks[i], '缺少 = 与结果值（如 AB + BC = 12）'); return null; }
        i++;
        var e2 = parseExpr(toks, i, errors, sliderId);
        return { kind: 'sum', parts: parts, rhs: e2.e, line: line };
      }
      if (opTok && opTok.value === '=') {
        // 数量关系：lhs = rhs（rhs 可为数字、表达式、坐标、链式 = CD = EF）
        i++;
        if (toks[i] && toks[i].value === '(') {
          // 坐标模式：A = (2, 3)
          if (!(toks[i + 1] && toks[i + 1].type === 'num' && toks[i + 2] && toks[i + 2].value === ',' &&
                toks[i + 3] && toks[i + 3].type === 'num' && toks[i + 4] && toks[i + 4].value === ')')) {
            errAt(errors, toks[i], '坐标格式应为 (x, y)，如 A = (2, 3)'); return null;
          }
          var x = toks[i + 1].value, y = toks[i + 3].value;
          var negX = (toks[i - 1] && toks[i - 1].value === '-');
          return { kind: 'coordinate', point: a2.ref.name, x: x, y: y, line: line };
        }
        var eqs = [a2.ref];
        while (true) {
          var rE = parseExpr(toks, i, errors, sliderId);
          if (!rE || !rE.e) break;
          eqs.push(rE.e);
          i = rE.i;
          if (toks[i] && toks[i].value === '=') { i++; continue; }
          break;
        }
        if (eqs.length < 2) return null;
        return { kind: 'equality', eqs: eqs, line: line };
      }
    }
    errAt(errors, t0, '无法识别的已知条件（GIVEN）语句',
      '支持：平行/垂直/共线/点在线上/切线/水平/方位/数量关系（=、:、+）/变换（rotate、reflect、translate）');
    return null;
  }

  /* ---- AUX ---- */
  function parseAuxLine(toks, errors) {
    var line = toks[0].line || 0;
    var t0 = toks[0];
    if (!t0 || t0.type !== 'kw') {
      errAt(errors, t0, '无法识别的辅助线语句',
        '支持：connect A to E, E on BC / draw perpendicular from A to BC, foot H / draw BE ⊥ AC, E on AC / extend AB to D, BD = AB / draw parallel to AC through B, meets CD at E / draw tangent from A to circle O, touch point T');
      return null;
    }
    var i = 0;
    if (t0.value === 'connect') {
      var r1 = readRef(toks, 1, errors); var i1 = r1.i;
      if (!(toks[i1] && toks[i1].type === 'kw' && toks[i1].value === 'to' && toks[i1 + 1] && toks[i1 + 1].type === 'id')) {
        errAt(errors, toks[i1], 'connect 语法：connect A to E, E on BC'); return null;
      }
      var to = toks[i1 + 1].value; var i2 = i1 + 2;
      if (toks[i2] && toks[i2].value === ',') {
        if (!(toks[i2 + 1] && toks[i2 + 1].type === 'id' && toks[i2 + 1].value === to &&
              toks[i2 + 2] && toks[i2 + 2].type === 'kw' && toks[i2 + 2].value === 'on')) {
          errAt(errors, toks[i2], 'connect 语法：connect A to E, E on BC'); return null;
        }
        var onR = readRef(toks, i2 + 3, errors);
        return { kind: 'connect', from: r1.ref, to: to, on: onR.ref, line: line };
      }
      // 无 ", E on BC" 子句：仅连接两个已有点（画辅助线段，不加位置约束）
      return { kind: 'connect', from: r1.ref, to: to, on: null, line: line };
    }
    if (t0.value === 'draw') {
      var t1 = toks[1];
      if (t1 && t1.type === 'kw' && (t1.value === 'perpendicular' || t1.value === '⊥')) {
        // draw perpendicular from A to BC, foot H
        var i3 = 2;
        if (!(toks[i3] && toks[i3].type === 'kw' && toks[i3].value === 'from' && toks[i3 + 1] && toks[i3 + 1].type === 'id')) { errAt(errors, toks[i3], 'perpendicular 语法：draw perpendicular from A to BC, foot H'); return null; }
        var from = toks[i3 + 1].value; i3 += 2;
        if (!(toks[i3] && toks[i3].type === 'kw' && toks[i3].value === 'to')) { errAt(errors, toks[i3], '缺少 to（如 to BC）'); return null; }
        i3++;
        var toR = readRef(toks, i3, errors); i3 = toR.i;
        if (!(toks[i3] && toks[i3].value === ',' && toks[i3 + 1] && toks[i3 + 1].type === 'kw' && toks[i3 + 1].value === 'foot' && toks[i3 + 2] && toks[i3 + 2].type === 'id')) {
          errAt(errors, toks[i3], 'perpendicular 语法：…, foot H'); return null;
        }
        return { kind: 'perp_foot', from: from, to: toR.ref, foot: toks[i3 + 2].value, line: line };
      }
      // draw BE ⊥ AC, E on AC
      {
        var r2 = readRef(toks, 1, errors); var i4 = r2.i;
        if (toks[i4] && (toks[i4].value === '⊥' || (toks[i4].type === 'kw' && toks[i4].value === 'perpendicular'))) {
          i4++;
          var r3 = readRef(toks, i4, errors); i4 = r3.i;
          if (!(toks[i4] && toks[i4].value === ',' && toks[i4 + 1] && toks[i4 + 1].type === 'id' &&
                toks[i4 + 2] && toks[i4 + 2].type === 'kw' && toks[i4 + 2].value === 'on')) {
            errAt(errors, toks[i4], '垂线语法：draw BE ⊥ AC, E on AC'); return null;
          }
          var ePt = toks[i4 + 1].value; var i5 = i4 + 3;
          var onR2 = readRef(toks, i5, errors); i5 = onR2.i;
          return { kind: 'perp_meet', seg: r2.ref, perpTo: r3.ref, at: ePt, on: onR2.ref, line: line };
        }
      }
      // draw parallel to AC through B, meets CD at E
      if (toks[1] && toks[1].type === 'kw' && (toks[1].value === 'parallel' || toks[1].value === '//')) {
        var i6 = 2;
        if (!(toks[i6] && toks[i6].type === 'kw' && toks[i6].value === 'to')) { errAt(errors, toks[i6], 'parallel 语法：draw parallel to AC through B, meets CD at E'); return null; }
        i6++;
        var parR = readRef(toks, i6, errors); i6 = parR.i;
        if (!(toks[i6] && toks[i6].type === 'kw' && toks[i6].value === 'through' && toks[i6 + 1] && toks[i6 + 1].type === 'id')) { errAt(errors, toks[i6], '缺少 through B'); return null; }
        var through = toks[i6 + 1].value; i6 += 2;
        if (!(toks[i6] && toks[i6].value === ',' && toks[i6 + 1] && toks[i6 + 1].type === 'kw' && toks[i6 + 1].value === 'meets')) { errAt(errors, toks[i6], '缺少 , meets CD'); return null; }
        i6 += 2;
        var meetsR = readRef(toks, i6, errors); i6 = meetsR.i;
        if (!(toks[i6] && toks[i6].type === 'kw' && toks[i6].value === 'at' && toks[i6 + 1] && toks[i6 + 1].type === 'id')) { errAt(errors, toks[i6], '缺少 at E'); return null; }
        return { kind: 'parallel_meet', parallelTo: parR.ref, through: through, meets: meetsR.ref, at: toks[i6 + 1].value, line: line };
      }
      // draw tangent from A to circle O, touch point T
      if (toks[1] && toks[1].type === 'kw' && toks[1].value === 'tangent') {
        var i7 = 2;
        if (!(toks[i7] && toks[i7].type === 'kw' && toks[i7].value === 'from' && toks[i7 + 1] && toks[i7 + 1].type === 'id')) { errAt(errors, toks[i7], 'tangent 语法：draw tangent from A to circle O, touch point T'); return null; }
        var from2 = toks[i7 + 1].value; i7 += 2;
        if (!(toks[i7] && toks[i7].type === 'kw' && toks[i7].value === 'to' && toks[i7 + 1] && toks[i7 + 1].type === 'kw' && toks[i7 + 1].value === 'circle' && toks[i7 + 2] && toks[i7 + 2].type === 'id')) { errAt(errors, toks[i7], '缺少 to circle O'); return null; }
        var circle = toks[i7 + 2].value; i7 += 3;
        if (!(toks[i7] && toks[i7].value === ',' && toks[i7 + 1] && toks[i7 + 1].type === 'kw' && toks[i7 + 1].value === 'touch' && toks[i7 + 2] && toks[i7 + 2].type === 'kw' && toks[i7 + 2].value === 'point' && toks[i7 + 3] && toks[i7 + 3].type === 'id')) { errAt(errors, toks[i7], '缺少 , touch point T'); return null; }
        return { kind: 'tangent_draw', from: from2, circle: circle, touch: toks[i7 + 3].value, line: line };
      }
      errAt(errors, toks[1], '无法识别的 draw 语句',
        '支持：draw perpendicular from A to BC, foot H / draw BE ⊥ AC, E on AC / draw parallel to AC through B, meets CD at E / draw tangent from A to circle O, touch point T');
      return null;
    }
    if (t0.value === 'extend') {
      var r4 = readRef(toks, 1, errors); var i8 = r4.i;
      if (!(toks[i8] && toks[i8].type === 'kw' && toks[i8].value === 'to' && toks[i8 + 1] && toks[i8 + 1].type === 'id')) { errAt(errors, toks[i8], 'extend 语法：extend AB to D, BD = AB'); return null; }
      var dPt = toks[i8 + 1].value; var i9 = i8 + 2;
      if (!(toks[i9] && toks[i9].value === ',')) { errAt(errors, toks[i9], 'extend 语法：extend AB to D, BD = AB'); return null; }
      i9++;
      var r5 = readRef(toks, i9, errors); i9 = r5.i;
      if (!(toks[i9] && toks[i9].value === '=')) { errAt(errors, toks[i9], 'extend 需要给出延长关系（如 BD = AB）'); return null; }
      i9++;
      var r6 = readRef(toks, i9, errors); i9 = r6.i;
      return { kind: 'extend', from: r4.ref, to: dPt, relLeft: r5.ref, relRight: r6.ref, line: line };
    }
    errAt(errors, t0, '未知辅助线关键字 "' + t0.value + '"',
      '支持：connect、draw、extend');
    return null;
  }

  function parseInteractive(lines, errors) {
    var it = { draggable: [], toggle_aux: false, realtime_calc: false, slider: null, show_answer: false, measure_tool: false };
    lines.forEach(function (ln) {
      var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
      if (!toks.length) return;
      // slider t: [0, 10, 0.1] = 0
      if (toks[0].type === 'kw' && toks[0].value === 'slider' && toks[1] && (toks[1].type === 'kw' || toks[1].type === 'id') && toks[2] && toks[2].value === ':') {
        var id = toks[1].value;
        if (!(toks[3] && toks[3].value === '[' && toks[4] && toks[4].type === 'num' && toks[5] && toks[5].value === ',' &&
              toks[6] && toks[6].type === 'num' && toks[7] && toks[7].value === ',' && toks[8] && toks[8].type === 'num' && toks[9] && toks[9].value === ']' &&
              toks[10] && toks[10].value === '=' && toks[11] && toks[11].type === 'num')) {
          errAt(errors, toks[3], 'slider 语法：slider t: [0, 10, 0.1] = 0（最小值, 最大值, 步长）'); return;
        }
        it.slider = { id: id, min: toks[4].value, max: toks[6].value, step: toks[8].value, value: toks[11].value };
        return;
      }
      if (!(toks[0].type === 'kw' && toks[1] && toks[1].value === '=')) {
        errAt(errors, toks[0], 'INTERACTIVE 语句格式应为：键 = 值（如 toggle_aux = true）');
        return;
      }
      var key = toks[0].value, v = toks[2];
      if (key === 'draggable') {
        if (v.value === '[') {
          var j = 3;
          while (toks[j] && toks[j].value !== ']') {
            if (toks[j].type === 'id') it.draggable.push(toks[j].value);
            j++;
          }
        } else errAt(errors, v, 'draggable 语法：draggable = [A, B]');
      } else if (key === 'toggle_aux' || key === 'realtime_calc' || key === 'show_answer' || key === 'measure_tool') {
        if (v.type === 'kw' && (v.value === 'true' || v.value === 'false')) it[key] = v.value === 'true';
        else errAt(errors, v, key + ' 只支持 true 或 false');
      } else {
        errors.push({ line: ln.no, col: 1, severity: 'warning',
          message: 'INTERACTIVE 中未识别的键 "' + key + '"（已忽略）',
          hint: '支持：draggable、toggle_aux、realtime_calc、slider、show_answer、measure_tool' });
      }
    });
    return it;
  }

  function parseQuestions(lines, errors) {
    var qs = [];
    lines.forEach(function (ln) {
      var m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*:\s*(.+)$/.exec(ln.text);
      if (m) {
        qs.push({ index: parseFloat(m[1]), text: m[2].trim(), line: ln.no });
        return;
      }
      if (ln.text.trim() === '') return;
      errors.push({ line: ln.no, col: 1, severity: 'error',
        message: '问题格式应为：编号: 问题内容（如 1: find length of BC）' });
    });
    qs.sort(function (a, b) { return a.index - b.index; });
    return qs;
  }

  /* ================= 语义校验 ================= */

  function collectDefinedPoints(defs) {
    var set = {};
    defs.forEach(function (d) {
      (d.pts || []).forEach(function (p) { set[p] = true; });
      if (d.kind === 'circle' && d.center) set[d.center] = true;
      if (d.kind === 'point' && d.name) set[d.name] = true;
    });
    return set;
  }

  function refPoints(ref, out) {
    if (!ref) return;
    if (ref.pts) ref.pts.forEach(function (p) { out[p] = true; });
    if (ref.name && !ref.pts) out[ref.name] = true;
    if (ref.type === 'derived') {
      ref.args.forEach(function (a) {
        if (a.pts) a.pts.forEach(function (p) { out[p] = true; });
        if (a.name && !a.pts) out[a.name] = true;
      });
    }
  }

  function validate(program, errors) {
    var defined = collectDefinedPoints(program.defs);
    // AUX / GIVEN 自动引入的点
    (program.aux || []).forEach(function (a) {
      if (a.to) defined[a.to] = true;
      if (a.foot) defined[a.foot] = true;
      if (a.at) defined[a.at] = true;
      if (a.touch) defined[a.touch] = true;
    });
    (program.givens || []).forEach(function (g) {
      if (g.at) defined[g.at] = true;
      if (g.kind === 'rotate' || g.kind === 'reflect' || g.kind === 'translate') {
        if (g.dst && g.dst.pts) g.dst.pts.forEach(function (p) { defined[p] = true; });
      }
      if (g.kind === 'intersects' && g.at) defined[g.at] = true;
    });
    // 使用到的点
    var used = {};
    (program.defs || []).forEach(function (d) {
      (d.pts || []).forEach(function (p) { used[p] = true; });
      if (d.opts) {
        if (d.opts.diameterPts) d.opts.diameterPts.forEach(function (p) { used[p] = true; });
        if (d.opts.passes) used[d.opts.passes] = true;
        if (d.opts.rightVertex) used[d.opts.rightVertex] = true;
        if (d.opts.apex) used[d.opts.apex] = true;
        if (d.opts.center) used[d.opts.center] = true;
        if (d.opts.circle) used[d.opts.circle] = true;
      }
    });
    (program.givens || []).forEach(function (g) {
      refPoints(g.a, used); refPoints(g.b, used); refPoints(g.seg, used);
      refPoints(g.point, used); refPoints(g.obj, used); refPoints(g.angle, used);
      refPoints(g.arc, used); refPoints(g.line, used); refPoints(g.on, used);
      refPoints(g.src, used); refPoints(g.dst, used); refPoints(g.over, used);
      refPoints(g.vector, used);
      if (g.pts) g.pts.forEach(function (p) { used[p] = true; });
      if (g.at) used[g.at] = true;
      if (g.circle) used[g.circle] = true;
      if (g.around) used[g.around] = true;
      if (g.abovePoint) used[g.abovePoint] = true;
      if (g.belowPoint) used[g.belowPoint] = true;
      if (g.kind === 'equality') {
        (g.eqs || []).forEach(function (e) { exprPoints(e, used); });
      }
      if (g.kind === 'sum') {
        (g.parts || []).forEach(function (r) { refPoints(r, used); });
        if (g.rhs) exprPoints(g.rhs, used);
      }
    });
    (program.aux || []).forEach(function (a) {
      refPoints(a.from, used); refPoints(a.to && { name: a.to } ? { name: a.to } : null, used);
      refPoints(a.to && a.to.pts ? a.to : null, used);
      refPoints(a.on, used); refPoints(a.perpTo, used); refPoints(a.seg, used);
      refPoints(a.parallelTo, used); refPoints(a.meets, used); refPoints(a.relLeft, used); refPoints(a.relRight, used);
      if (a.foot) used[a.foot] = true;
      if (a.at) used[a.at] = true;
      if (a.touch) used[a.touch] = true;
    });
    (program.marks || []).forEach(function (mk) {
      if (mk.angle) refPoints(mk.angle, used);
      (mk.objs || []).forEach(function (o) { refPoints(o, used); });
      (mk.angles || []).forEach(function (o) { refPoints(o, used); });
      if (mk.obj) refPoints(mk.obj, used);
      if (mk.point) used[mk.point] = true;
      if (mk.at) used[mk.at] = true;
    });

    var undefinedPts = [];
    Object.keys(used).forEach(function (p) {
      if (!defined[p]) undefinedPts.push(p);
    });
    // 派生点名不算未定义
    undefinedPts = undefinedPts.filter(function (p) {
      return !/^[a-z]+\(/.test(p);
    });
    if (undefinedPts.length) {
      var line = 0;
      errors.push({ line: line, col: 1, severity: 'error',
        message: '使用了未定义的点：' + undefinedPts.join('、'),
        hint: '请先在 DEF 块中声明（如 point ' + undefinedPts[0] + '），或使用派生点（如 midpoint(AB)）；AUX 块中自动引入的点无需声明' });
    }

    // 重复定义
    var seen = {};
    (program.defs || []).forEach(function (d) {
      var key = d.kind + ':' + d.name;
      if (seen[key]) {
        errors.push({ line: d.line || 0, col: 1, severity: 'error',
          message: '重复定义：' + d.kind + ' ' + d.name + '（第 ' + (seen[key]) + ' 行已定义）' });
      } else seen[key] = d.line || 0;
    });
    // 圆引用存在性
    var circles = {};
    (program.defs || []).forEach(function (d) { if (d.kind === 'circle') circles[d.name] = true; });
    (program.givens || []).forEach(function (g) {
      if ((g.kind === 'tangent' || g.kind === 'lies_on') && g.circle && !circles[g.circle]) {
        errors.push({ line: g.line || 0, col: 1, severity: 'error',
          message: '引用了未定义的圆 "' + g.circle + '"', hint: '请先在 DEF 块中定义：circle ' + g.circle + ' [r=...]' });
      }
      if (g.kind === 'lies_on' && g.on && g.on.type === 'circle' && !circles[g.on.name]) {
        errors.push({ line: g.line || 0, col: 1, severity: 'error',
          message: '引用了未定义的圆 "' + g.on.name + '"', hint: '请先在 DEF 块中定义该圆' });
      }
    });
  }

  function exprPoints(e, out) {
    if (!e) return;
    if (e.type) { refPoints(e, out); return; }
    if (e.t === 'len' || e.t === 'ang') { refPoints(e.ref, out); return; }
    if (e.t === 'func') {
      if (e.ref && e.ref.pts) e.ref.pts.forEach(function (p) { out[p] = true; });
      if (e.ref && e.ref.name && !e.ref.pts) out[e.ref.name] = true;
      return;
    }
    if (e.t === 'bin') { exprPoints(e.a, out); exprPoints(e.b, out); return; }
    if (e.t === 'neg') { exprPoints(e.a, out); }
  }

  /* ================= 主入口 ================= */

  function parse(text) {
    var errors = [];
    var warnings = [];
    var blocks = splitBlocks(text, errors);
    var byName = {};
    blocks.forEach(function (b) { byName[b.name] = b; });

    var program = {
      meta: { id: '', grade: null, type: 'calc', score: 0, source: '', title: '' },
      canvas: { mode: 'auto', width: 500, height: 400, unit: 'cm', grid: false, axis: false, auto_label: true, scale_fit: true, padding: 20, x_range: null, y_range: null },
      defs: [], styles: { aux: {}, highlight: {}, byId: {}, global: {} },
      marks: [], givens: [], aux: [], interactive: { draggable: [], toggle_aux: false, realtime_calc: false, slider: null, show_answer: false, measure_tool: false },
      questions: []
    };

    if (byName.META) program.meta = parseMeta(byName.META.lines, errors);
    if (byName.CANVAS) program.canvas = parseCanvas(byName.CANVAS.lines, errors);
    if (byName.DEF) {
      byName.DEF.lines.forEach(function (ln) {
        var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
        if (!toks.length) return;
        var defs = parseDefLine(toks, errors);
        defs.forEach(function (d) { program.defs.push(d); });
      });
    }
    if (byName.STYLE) program.styles = parseStyle(byName.STYLE.lines, errors);
    if (byName.MARK) {
      byName.MARK.lines.forEach(function (ln) {
        var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
        if (!toks.length) return;
        var mk = parseMarkLine(toks, errors);
        if (mk) program.marks.push(mk);
      });
    }
    if (byName.INTERACTIVE) program.interactive = parseInteractive(byName.INTERACTIVE.lines, errors);
    var sliderId = program.interactive.slider ? program.interactive.slider.id : null;
    if (byName.GIVEN) {
      byName.GIVEN.lines.forEach(function (ln) {
        var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
        if (!toks.length) return;
        var g = parseGivenLine(toks, errors, sliderId);
        if (g) program.givens.push(g);
      });
    }
    if (byName.AUX) {
      byName.AUX.lines.forEach(function (ln) {
        var toks = attachLine(tokenizeLine(ln.text, ln.no, errors), ln.no);
        if (!toks.length) return;
        var a = parseAuxLine(toks, errors);
        if (a) program.aux.push(a);
      });
    }
    if (byName.QUESTION) program.questions = parseQuestions(byName.QUESTION.lines, errors);

    // 缺失区块提示
    if (!byName.CANVAS) errors.push({ line: 0, col: 1, severity: 'warning', message: '缺少 CANVAS 块，已使用默认画布配置（mode=auto, 500×400）', hint: '建议显式声明 CANVAS 块保证渲染唯一' });
    if (!byName.DEF) errors.push({ line: 0, col: 1, severity: 'error', message: '缺少 DEF 块：没有定义任何图元，无法渲染图形', hint: '添加 DEF 块并定义点、线段或图形' });
    if (!byName.META) errors.push({ line: 0, col: 1, severity: 'warning', message: '缺少 META 块（标题/年级/题型未声明）', hint: '添加 META 块声明 title、grade、type' });
    if (!byName.GIVEN && program.canvas.mode === 'auto' && program.defs.length) {
      errors.push({ line: 0, col: 1, severity: 'warning', message: '缺少 GIVEN 块：图形将按确定性默认布局渲染', hint: '自动拓扑模式下建议给出数量与方位条件（如 AB = 5cm、BC horizontal）' });
    }
    if (!byName.QUESTION) errors.push({ line: 0, col: 1, severity: 'warning', message: '缺少 QUESTION 块：没有题目问题', hint: '添加 QUESTION 块，如 1: find length of BC' });

    validate(program, errors);

    errors.forEach(function (e) {
      if (e.severity === 'warning') warnings.push(e);
    });
    var realErrors = errors.filter(function (e) { return e.severity !== 'warning'; });
    realErrors.sort(function (a, b) { return (a.line || 0) - (b.line || 0) || (a.col || 0) - (b.col || 0); });
    warnings.sort(function (a, b) { return (a.line || 0) - (b.line || 0) || (a.col || 0) - (b.col || 0); });

    return {
      ok: realErrors.length === 0,
      errors: realErrors,
      warnings: warnings,
      program: program
    };
  }

  NS.parse = parse;
  NS.version = '2.0.0';
})(typeof window !== 'undefined' ? window : globalThis);

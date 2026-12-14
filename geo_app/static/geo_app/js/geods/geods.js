/**
 * GeoDSL 门面：解析 → 求解 → 渲染 一站式管线与辅助工具
 */
(function (global) {
  'use strict';
  var NS = global.GeoDSL = global.GeoDSL || {};

  /**
   * 一站式管线：GeoDSL 文本 → { ok, parse, model, render }
   * opts 透传给 solve / render（如 fixedPoints、viewBox、auxVisible）
   */
  NS.pipeline = function (text, opts) {
    opts = opts || {};
    var parsed = NS.parse(text);
    var out = {
      ok: parsed.ok,
      parse: parsed,
      model: null,
      render: null,
      errors: parsed.errors,
      warnings: parsed.warnings
    };
    if (parsed.errors.length) return out;
    var model = NS.solve(parsed.program, opts);
    out.model = model;
    var rendered = NS.render(model, parsed.program, opts);
    out.render = rendered;
    if (rendered && rendered.error) out.errors = out.errors.concat([{ line: 0, col: 1, severity: 'error', message: rendered.error }]);
    return out;
  };

  /** QUESTION 语句英文 → 中文（中小学用语） */
  NS.translateQuestion = function (text) {
    if (!text) return '';
    var t = String(text).trim();
    var m;
    if ((m = /^find\s+(?:the\s+)?length\s+of\s+(.+)$/i.exec(t))) return '求 ' + m[1] + ' 的长度';
    if ((m = /^find\s+(?:the\s+)?measure\s+of\s+∠(.+)$/i.exec(t))) return '求 ∠' + m[1] + ' 的度数';
    if ((m = /^find\s+(?:the\s+)?area\s+of\s+(.+)$/i.exec(t))) return '求 ' + m[1] + ' 的面积';
    if ((m = /^find\s+(?:the\s+)?perimeter\s+of\s+(.+)$/i.exec(t))) return '求 ' + m[1] + ' 的周长';
    if ((m = /^find\s+(?:the\s+)?radius\s+of\s+circle\s+(.+)$/i.exec(t))) return '求圆 ' + m[1] + ' 的半径';
    if ((m = /^find\s+(?:the\s+)?diameter\s+of\s+circle\s+(.+)$/i.exec(t))) return '求圆 ' + m[1] + ' 的直径';
    if ((m = /^find\s+(?:the\s+)?area\s+of\s+sector\s+(.+)$/i.exec(t))) return '求扇形 ' + m[1] + ' 的面积';
    if ((m = /^find\s+(?:the\s+)?measure\s+of\s+(.+)$/i.exec(t))) return '求 ' + m[1] + ' 的度数';
    if ((m = /^prove\s+(.+)$/i.exec(t))) return '求证：' + m[1];
    if ((m = /^find\s+(?:the\s+)?value\s+of\s+(.+)$/i.exec(t))) return '求 ' + m[1] + ' 的值';
    if ((m = /^find\s+(.+)$/i.exec(t))) return '求 ' + m[1];
    if ((m = /^calculate\s+(.+)$/i.exec(t))) return '计算 ' + m[1];
    if ((m = /^what\s+is\s+(.+)\??$/i.exec(t))) return m[1] + ' 是多少？';
    return t;
  };

  /** 数值格式化：1 位小数，整数不带小数点 */
  NS.fmt = function (v, digits) {
    if (v === undefined || v === null || !isFinite(v)) return '—';
    var d = digits === undefined ? 1 : digits;
    var r = Math.round(v * Math.pow(10, d)) / Math.pow(10, d);
    return String(r);
  };

  /** 诊断信息按行聚合（编辑器用） */
  NS.diagnosticsByLine = function (parsed) {
    var map = {};
    (parsed.errors || []).concat(parsed.warnings || []).forEach(function (e) {
      var line = e.line || 0;
      if (!map[line]) map[line] = [];
      map[line].push(e);
    });
    return map;
  };

  /** 从 AST 提取题目问题列表（中文） */
  NS.questionList = function (program) {
    return (program.questions || []).map(function (q) {
      return { index: q.index, text: q.text, cn: NS.translateQuestion(q.text) };
    });
  };

  NS.version = '2.0.0';
})(typeof window !== 'undefined' ? window : globalThis);

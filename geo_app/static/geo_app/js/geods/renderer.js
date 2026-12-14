/**
 * GeoDSL SVG 渲染器（纯 JavaScript，浏览器环境运行）
 * ====================================================
 * 职责：把求解后的几何模型（model）渲染成内联 SVG 元素。
 *
 * 设计要点：
 *  - 数学坐标（y 向上）内部计算，输出时统一翻转 y，viewBox 取 [minX, -maxY, w, h]；
 *  - 所有像素尺寸（线宽/字号/点半径）按「单位/像素」比例 s 换算，缩放时观感一致；
 *  - 图层分组：grid → axis → data(填充/边线/圆/点/标签) → aux(辅助线，虚线) → mark(标注)；
 *  - 每个图元带 data-name，供讲解高亮（.hl 类）与测量工具使用；
 *  - STYLE 块：.aux / .highlight / #元素ID / global 全部生效；
 *  - 主题色通过 CSS 变量（var(--svg-line) 等）引用，深色模式自动适配。
 */
(function (global) {
  'use strict';
  var NS = global.GeoDSL = global.GeoDSL || {};

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var TAU = Math.PI * 2;

  function el(tag, attrs, parent, text) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, attrs[k]);
      }
    }
    if (text !== undefined && text !== null) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
  }

  function niceStep(raw) {
    var mag = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
    var n = raw / mag;
    var step;
    if (n < 1.5) step = 1; else if (n < 3.5) step = 2; else if (n < 7.5) step = 5; else step = 10;
    return step * mag;
  }

  function dist2(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function sub2(a, b) { return [a[0] - b[0], a[1] - b[1]]; }
  function unit(v) {
    var l = Math.hypot(v[0], v[1]);
    if (l < 1e-9) return [1, 0];
    return [v[0] / l, v[1] / l];
  }
  function flip(p) { return [p[0], -p[1]]; }

  function Renderer(model, program, opts) {
    this.model = model;
    this.program = program;
    this.opts = opts || {};
    this.canvas = program.canvas || {};
    this.byName = {};
    this.svg = null;
    this.auxVisible = !!this.opts.auxVisible; // 默认隐藏辅助线
    this.highlighted = [];
  }

  Renderer.prototype.px = function (name) {
    var p = this.model.points[name];
    return p ? [p.x, p.y] : null;
  };

  Renderer.prototype.computeViewBox = function () {
    var c = this.canvas;
    if (c.mode === 'coordinate') {
      var xr = c.x_range || [-10, 10], yr = c.y_range || [-10, 10];
      var w = xr[1] - xr[0], h = yr[1] - yr[0];
      var pad = (c.padding || 20) * w / (c.width || 500);
      return [xr[0] - pad, -yr[1] - pad, w + 2 * pad, h + 2 * pad];
    }
    var b = this.model.bbox;
    if (!b) return [-10, -10, 20, 20];
    var w = b.maxX - b.minX || 1, h = b.maxY - b.minY || 1;
    var pad = (c.padding || 20) * w / (c.width || 500);
    var extra = Math.max(w, h) * 0.06 + pad;
    return [b.minX - extra, -b.maxY - extra, w + 2 * extra, h + 2 * extra];
  };

  Renderer.prototype.scale = function (vb) {
    var w = vb[2];
    return w / (this.canvas.width || 500); // 单位/像素
  };

  Renderer.prototype.applyStyle = function (node, obj) {
    var st = this.program.styles || {};
    var byId = st.byId || {};
    var key = obj.styleKey || obj.name;
    var rule = byId[key];
    if (!rule) return;
    if (rule.stroke) node.setAttribute('stroke', rule.stroke);
    if (rule.stroke_width !== undefined) node.setAttribute('stroke-width', rule.stroke_width);
    if (Array.isArray(rule.stroke_dash)) node.setAttribute('stroke-dasharray', rule.stroke_dash.join(','));
    if (rule.fill) node.setAttribute('fill', rule.fill);
    if (rule.fill_opacity !== undefined) node.setAttribute('fill-opacity', rule.fill_opacity);
  };

  Renderer.prototype.build = function () {
    var self = this;
    var m = this.model, p = this.program;
    var opts = this.opts;
    var vb = opts.viewBox || this.computeViewBox();
    var s = this.scale(vb);

    var svg = this.svg || document.createElementNS(SVG_NS, 'svg');
    this.svg = svg;
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('viewBox', vb.join(' '));
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('preserveAspectRatio', this.canvas.scale_fit === false ? 'none' : 'xMidYMid meet');
    svg.setAttribute('class', 'geo-svg');
    // 高亮描边宽度与字号一样需要按「单位/像素」比例换算（CSS 里的 stroke-width 是用户单位）
    svg.style.setProperty('--svg-hl-width', (3.2 * s).toFixed(4));
    svg.style.setProperty('--svg-hl-label-width', (3.5 * s).toFixed(4));
    if (p.styles && p.styles.global) {
      var g = p.styles.global;
      if (g.background) svg.style.background = g.background;
      if (g.label_color) svg.style.setProperty('--svg-label', g.label_color);
      if (g.font_family) svg.style.setProperty('--font', g.font_family);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    // 箭头 marker
    var defs = el('defs', null, svg);
    var mk = el('marker', { id: 'geo-arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 5, markerHeight: 5, orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'g-arrow-fill' }, mk);

    /* ---- 网格与坐标轴 ---- */
    if (this.canvas.grid) this.buildGrid(svg, vb, s);
    if (this.canvas.axis) this.buildAxis(svg, vb, s);

    /* ---- 数据层 ---- */
    var dataG = el('g', { class: 'g-data' }, svg);

    // 1) 填充多边形
    var fills = el('g', { class: 'g-fills' }, dataG);
    (m.objects || []).forEach(function (o) {
      if (o.kind === 'triangle' || o.kind === 'quad' || o.kind === 'regular_polygon' || o.kind === 'polygon') {
        var pts = o.pts.map(function (nm) { return flip(self.px(nm)); });
        var d = 'M ' + pts.map(function (q) { return q[0] + ' ' + q[1]; }).join(' L ') + ' Z';
        var path = el('path', {
          d: d, class: 'g-shape', 'data-name': o.name,
          fill: 'var(--svg-fill)', stroke: 'var(--svg-line)',
          'stroke-width': (1.8 * s).toFixed(2), 'stroke-linejoin': 'round'
        }, fills);
        self.applyStyle(path, o);
        self.reg(o.name, path);
      }
    });

    // 2) 圆
    (m.objects || []).forEach(function (o) {
      if (o.kind === 'circle') {
        var c = self.px(o.center);
        var cir = el('circle', {
          cx: c[0], cy: -c[1], r: o.r,
          class: 'g-circle', 'data-name': o.name,
          fill: 'none', stroke: 'var(--svg-line)', 'stroke-width': (1.8 * s).toFixed(2)
        }, dataG);
        self.applyStyle(cir, o);
        self.reg(o.name, cir);
      }
    });

    // 3) 线段/直线/射线/弦
    var edges = el('g', { class: 'g-edges' }, dataG);
    (m.objects || []).forEach(function (o) {
      var a, b;
      if (o.kind === 'segment' || o.kind === 'chord') {
        a = flip(self.px(o.pts[0])); b = flip(self.px(o.pts[1]));
        var ln = el('line', {
          x1: a[0], y1: a[1], x2: b[0], y2: b[1],
          class: 'g-seg', 'data-name': o.name,
          stroke: 'var(--svg-line)', 'stroke-width': (2 * s).toFixed(2), 'stroke-linecap': 'round'
        }, edges);
        self.applyStyle(ln, o);
        self.reg(o.name, ln);
      } else if (o.kind === 'ray') {
        a = self.px(o.pts[0]); b = self.px(o.pts[1]);
        var d = sub2(b, a), L = dist2(a, b);
        var far = [a[0] + d[0] / L * (L * 1.6), a[1] + d[1] / L * (L * 1.6)];
        var f1 = flip(a), f2 = flip(far);
        var ray = el('line', {
          x1: f1[0], y1: f1[1], x2: f2[0], y2: f2[1],
          class: 'g-seg', 'data-name': o.name,
          stroke: 'var(--svg-line)', 'stroke-width': (1.8 * s).toFixed(2),
          'marker-end': 'url(#geo-arrow)'
        }, edges);
        self.applyStyle(ray, o);
        self.reg(o.name, ray);
      } else if (o.kind === 'line') {
        a = self.px(o.pts[0]); b = self.px(o.pts[1]);
        var d2 = sub2(b, a), L2 = dist2(a, b);
        var p1 = [a[0] - d2[0] / L2 * (L2 * 0.45), a[1] - d2[1] / L2 * (L2 * 0.45)];
        var p2 = [b[0] + d2[0] / L2 * (L2 * 0.45), b[1] + d2[1] / L2 * (L2 * 0.45)];
        var q1 = flip(p1), q2 = flip(p2);
        var ln2 = el('line', {
          x1: q1[0], y1: q1[1], x2: q2[0], y2: q2[1],
          class: 'g-seg', 'data-name': o.name,
          stroke: 'var(--svg-line)', 'stroke-width': (1.6 * s).toFixed(2),
          'marker-start': 'url(#geo-arrow)', 'marker-end': 'url(#geo-arrow)'
        }, edges);
        self.applyStyle(ln2, o);
        self.reg(o.name, ln2);
      }
    });

    // 4) 弧与扇形
    (m.objects || []).forEach(function (o) {
      if (o.kind === 'arc') {
        var A = self.px(o.pts[0]), B = self.px(o.pts[1]);
        var O = self.px(o.center);
        var r = dist2(O, A);
        var thA = Math.atan2(A[1] - O[1], A[0] - O[0]);
        var thB = Math.atan2(B[1] - O[1], B[0] - O[0]);
        var dlt = thB - thA;
        while (dlt > Math.PI) dlt -= TAU;
        while (dlt < -Math.PI) dlt += TAU; // 劣弧
        var fa = flip(A), fb = flip(B);
        var path = el('path', {
          d: 'M ' + fa[0] + ' ' + fa[1] +
             ' A ' + r + ' ' + r + ' 0 ' + (Math.abs(dlt) > Math.PI ? 1 : 0) + ' ' + (dlt < 0 ? 1 : 0) +
             ' ' + fb[0] + ' ' + fb[1],
          class: 'g-seg', 'data-name': o.name,
          fill: 'none', stroke: 'var(--svg-line)', 'stroke-width': (1.8 * s).toFixed(2)
        }, dataG);
        self.applyStyle(path, o);
        self.reg(o.name, path);
      } else if (o.kind === 'sector') {
        var O2 = self.px(o.pts[0]), A2 = self.px(o.pts[1]), B2 = self.px(o.pts[2]);
        var r2 = dist2(O2, A2);
        var thA2 = Math.atan2(A2[1] - O2[1], A2[0] - O2[0]);
        var thB2 = Math.atan2(B2[1] - O2[1], B2[0] - O2[0]);
        var dlt2 = thB2 - thA2;
        while (dlt2 > Math.PI) dlt2 -= TAU;
        while (dlt2 < -Math.PI) dlt2 += TAU;
        var fA = flip(A2), fB = flip(B2), fO = flip(O2);
        var path2 = el('path', {
          d: 'M ' + fO[0] + ' ' + fO[1] +
             ' L ' + fA[0] + ' ' + fA[1] +
             ' A ' + r2 + ' ' + r2 + ' 0 ' + (Math.abs(dlt2) > Math.PI ? 1 : 0) + ' ' + (dlt2 < 0 ? 1 : 0) +
             ' ' + fB[0] + ' ' + fB[1] + ' Z',
          class: 'g-shape', 'data-name': o.name,
          fill: 'var(--svg-fill)', stroke: 'var(--svg-line)', 'stroke-width': (1.8 * s).toFixed(2)
        }, dataG);
        self.applyStyle(path2, o);
        self.reg(o.name, path2);
      }
    });

    // 5) 显式定义的角（小弧）
    (m.objects || []).forEach(function (o) {
      if (o.kind === 'angle') self.drawAngleArc(dataG, o.pts, s, o.name, 'g-angle');
    });

    // 6) 点与标签
    var ptsG = el('g', { class: 'g-points' }, dataG);
    var labelsG = el('g', { class: 'g-labels' }, dataG);
    var autoLabel = this.canvas.auto_label !== false;
    var shown = 0;
    Object.keys(m.points).forEach(function (nm) {
      var pt = m.points[nm];
      var c = [pt.x, -pt.y];
      var pr = pt.draggable ? 4.2 * s : 3.2 * s;
      var cir = el('circle', {
        cx: c[0], cy: c[1], r: pr,
        class: 'g-point' + (pt.draggable ? ' g-draggable' : ''),
        'data-name': nm, 'data-point': nm,
        fill: 'var(--svg-point)', stroke: 'none'
      }, ptsG);
      self.applyStyle(cir, { styleKey: nm });
      self.reg(nm, cir);
      if (pt.draggable) cir.setAttribute('data-draggable', 'true');
      if (pt.hidden || !autoLabel) return;
      shown++;
      var off = pt.offset;
      var lx, ly;
      if (off) {
        lx = c[0] + off[0] * s;
        ly = c[1] - off[1] * s;
      } else {
        lx = c[0] + 7 * s;
        ly = c[1] - 8 * s;
      }
      var txt = el('text', {
        x: lx, y: ly,
        class: 'g-label' + (pt.isDerived ? ' g-label-derived' : ''),
        'data-name': nm, 'data-label-for': nm,
        'font-size': ((pt.isDerived ? 10.5 : 13) * s).toFixed(2),
        'text-anchor': 'middle',
        fill: 'var(--svg-label)',
        stroke: 'var(--svg-bg)',
        'stroke-width': (3.5 * s).toFixed(2),
        'paint-order': 'stroke',
        'font-family': 'var(--font)'
      }, labelsG, pt.label);
      self.applyStyle(txt, { styleKey: nm });
      self.reg(nm, txt);
    });
    if (!shown && m.pointOrder.length) {
      // 至少显示一个标签的兜底（auto_label=false 时完全隐藏）
    }

    /* ---- 辅助线层 ---- */
    var auxG = el('g', { class: 'g-aux' }, svg);
    var auxStyle = (p.styles && p.styles.aux) || {};
    var auxStroke = auxStyle.stroke || 'var(--svg-aux)';
    var auxWidth = (auxStyle.stroke_width !== undefined ? auxStyle.stroke_width : 1.4) * s;
    var auxDash = Array.isArray(auxStyle.stroke_dash) ? auxStyle.stroke_dash.join(',') : (6 * s).toFixed(2) + ',' + (5 * s).toFixed(2);
    (m.auxObjects || []).forEach(function (seg) {
      var a = self.px(seg.from), b = self.px(seg.to);
      if (!a || !b) return;
      var f1 = flip(a), f2 = flip(b);
      var ln = el('line', {
        x1: f1[0], y1: f1[1], x2: f2[0], y2: f2[1],
        class: 'g-aux-seg', 'data-name': seg.from + seg.to,
        stroke: auxStroke, 'stroke-width': auxWidth.toFixed(2),
        'stroke-dasharray': auxDash, 'stroke-linecap': 'round'
      }, auxG);
      self.reg('aux:' + seg.from + seg.to, ln);
    });
    // 辅助线上的点
    (m.auxObjects || []).forEach(function (seg) {
      var t = self.px(seg.to);
      if (!t) return;
      var c = flip(t);
      el('circle', {
        cx: c[0], cy: c[1], r: (2.6 * s).toFixed(2),
        class: 'g-point g-aux-point', 'data-name': seg.to,
        fill: 'var(--svg-point)'
      }, auxG);
    });
    this.applyAuxVisibility();

    /* ---- 标注层 ---- */
    var markG = el('g', { class: 'g-marks' }, svg);
    this.buildMarks(markG, s);
    return this.finalize();
  };

  Renderer.prototype.drawAngleArc = function (parent, pts, s, name, cls) {
    var A = this.px(pts[0]), B = this.px(pts[1]), C = this.px(pts[2]);
    if (!A || !B || !C) return null;
    var u = unit(sub2(A, B)), v = unit(sub2(C, B));
    var r = Math.min(18 * s, 0.3 * Math.min(dist2(A, B), dist2(C, B)));
    var p1 = [B[0] + u[0] * r, B[1] + u[1] * r];
    var p2 = [B[0] + v[0] * r, B[1] + v[1] * r];
    var th1 = Math.atan2(u[1], u[0]), th2 = Math.atan2(v[1], v[0]);
    var dlt = th2 - th1;
    while (dlt > Math.PI) dlt -= TAU;
    while (dlt < -Math.PI) dlt += TAU;
    var f1 = flip(p1), f2 = flip(p2);
    var path = el('path', {
      d: 'M ' + f1[0] + ' ' + f1[1] +
         ' A ' + r + ' ' + r + ' 0 ' + (Math.abs(dlt) > Math.PI ? 1 : 0) + ' ' + (dlt < 0 ? 1 : 0) +
         ' ' + f2[0] + ' ' + f2[1],
      class: cls || 'g-mark', 'data-name': name,
      fill: 'none', stroke: 'var(--svg-line)', 'stroke-width': (1.3 * s).toFixed(2)
    }, parent);
    return path;
  };

  Renderer.prototype.buildMarks = function (parent, s) {
    var self = this, m = this.model, p = this.program;
    var angleMarkIdx = 0;
    (p.marks || []).forEach(function (mk) {
      if (mk.kind === 'right_angle') {
        var B = self.px(mk.at);
        var A = self.px(mk.angle.pts[0]), C = self.px(mk.angle.pts[2]);
        if (!A || !B || !C) return;
        var u = unit(sub2(A, B)), v = unit(sub2(C, B));
        var side = Math.min(14 * s, 0.28 * Math.min(dist2(A, B), dist2(C, B)));
        var p1 = [B[0] + u[0] * side, B[1] + u[1] * side];
        var p3 = [B[0] + v[0] * side, B[1] + v[1] * side];
        var p2 = [p1[0] + v[0] * side, p1[1] + v[1] * side];
        var f1 = flip(p1), f2 = flip(p2), f3 = flip(p3);
        el('path', {
          d: 'M ' + f1[0] + ' ' + f1[1] + ' L ' + f2[0] + ' ' + f2[1] + ' L ' + f3[0] + ' ' + f3[1],
          class: 'g-mark', 'data-name': 'right_angle:' + mk.at,
          fill: 'none', stroke: 'var(--svg-mark)', 'stroke-width': (1.3 * s).toFixed(2), 'stroke-linejoin': 'round'
        }, parent);
      } else if (mk.kind === 'equal_mark') {
        (mk.objs || []).forEach(function (o) {
          var A = self.px(o.pts[0]), B = self.px(o.pts[1]);
          if (!A || !B) return;
          var mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
          var u = unit(sub2(B, A));
          var n = [-u[1], u[0]];
          var level = mk.level || 1;
          var half = 3.5 * s, gap = 3 * s;
          for (var k = 0; k < level; k++) {
            var d0 = (k - (level - 1) / 2) * gap;
            var p1 = [mid[0] + n[0] * d0 - u[0] * half, mid[1] + n[1] * d0 - u[1] * half];
            var p2 = [mid[0] + n[0] * d0 + u[0] * half, mid[1] + n[1] * d0 + u[1] * half];
            var f1 = flip(p1), f2 = flip(p2);
            el('line', {
              x1: f1[0], y1: f1[1], x2: f2[0], y2: f2[1],
              class: 'g-mark', 'data-name': 'equal_mark:' + o.name,
              stroke: 'var(--svg-mark)', 'stroke-width': (1.4 * s).toFixed(2), 'stroke-linecap': 'round'
            }, parent);
          }
        });
      } else if (mk.kind === 'equal_angle_mark') {
        angleMarkIdx++;
        var arcs = (angleMarkIdx % 3) + 1;
        (mk.angles || []).forEach(function (a) {
          var B = self.px(a.pts[1]);
          if (!B) return;
          var A = self.px(a.pts[0]), C = self.px(a.pts[2]);
          var u = unit(sub2(A, B)), v = unit(sub2(C, B));
          var base = Math.min(15 * s, 0.32 * Math.min(dist2(A, B), dist2(C, B)));
          var th1 = Math.atan2(u[1], u[0]), th2 = Math.atan2(v[1], v[0]);
          var dlt = th2 - th1;
          while (dlt > Math.PI) dlt -= TAU;
          while (dlt < -Math.PI) dlt += TAU;
          for (var k = 0; k < arcs; k++) {
            var r = base - k * 2.6 * s;
            var p1 = [B[0] + Math.cos(th1) * r, B[1] + Math.sin(th1) * r];
            var p2 = [B[0] + Math.cos(th2) * r, B[1] + Math.sin(th2) * r];
            var f1 = flip(p1), f2 = flip(p2);
            el('path', {
              d: 'M ' + f1[0] + ' ' + f1[1] +
                 ' A ' + r + ' ' + r + ' 0 ' + (Math.abs(dlt) > Math.PI ? 1 : 0) + ' ' + (dlt < 0 ? 1 : 0) +
                 ' ' + f2[0] + ' ' + f2[1],
              class: 'g-mark', 'data-name': 'equal_angle:' + a.name,
              fill: 'none', stroke: 'var(--svg-mark)', 'stroke-width': (1.2 * s).toFixed(2)
            }, parent);
          }
        });
      } else if (mk.kind === 'parallel_mark') {
        (mk.objs || []).forEach(function (o) {
          var A = self.px(o.pts[0]), B = self.px(o.pts[1]);
          if (!A || !B) return;
          var mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
          var u = unit(sub2(B, A));
          var n = [-u[1], u[0]];
          for (var side = -1; side <= 1; side += 2) {
            var base = [mid[0] + n[0] * side * 2.2 * s, mid[1] + n[1] * side * 2.2 * s];
            var tip = [base[0] + u[0] * 4 * s, base[1] + u[1] * 4 * s];
            var f1 = flip(base), f2 = flip(tip);
            el('line', {
              x1: f1[0], y1: f1[1], x2: f2[0], y2: f2[1],
              class: 'g-mark', 'data-name': 'parallel_mark:' + o.name,
              stroke: 'var(--svg-mark)', 'stroke-width': (1.4 * s).toFixed(2), 'stroke-linecap': 'round'
            }, parent);
          }
        });
      } else if (mk.kind === 'length_label') {
        var A2 = self.px(mk.obj.pts[0]), B2 = self.px(mk.obj.pts[1]);
        if (!A2 || !B2) return;
        var mid2 = [(A2[0] + B2[0]) / 2, (A2[1] + B2[1]) / 2];
        var u2 = unit(sub2(B2, A2));
        var n2 = [-u2[1], u2[0]];
        var txt = (mk.value !== undefined ? mk.value : self.fmt(self.measureLen(mk.obj))) + (mk.unit || 'cm');
        var f3 = flip([mid2[0] + n2[0] * 11 * s, mid2[1] + n2[1] * 11 * s]);
        el('text', {
          x: f3[0], y: f3[1], class: 'g-mark-label', 'data-name': 'len:' + mk.obj.name,
          'font-size': (11.5 * s).toFixed(2), 'text-anchor': 'middle',
          fill: 'var(--svg-mark)', stroke: 'var(--svg-bg)', 'stroke-width': (3 * s).toFixed(2),
          'paint-order': 'stroke', 'font-family': 'var(--font)'
        }, parent, txt);
      } else if (mk.kind === 'angle_label') {
        var B3 = self.px(mk.angle.pts[1]);
        if (!B3) return;
        var A3 = self.px(mk.angle.pts[0]), C3 = self.px(mk.angle.pts[2]);
        var u3 = unit(sub2(A3, B3)), v3 = unit(sub2(C3, B3));
        var bis = unit([u3[0] + v3[0], u3[1] + v3[1]]);
        var r3 = Math.min(26 * s, 0.45 * Math.min(dist2(A3, B3), dist2(C3, B3)));
        var p3 = [B3[0] + bis[0] * r3, B3[1] + bis[1] * r3];
        var txt3 = (mk.value !== undefined ? mk.value : self.fmt(Math.abs(self.measureAng(mk.angle)))) + (mk.unit || '°');
        var f4 = flip(p3);
        el('text', {
          x: f4[0], y: f4[1], class: 'g-mark-label', 'data-name': 'ang:' + mk.angle.name,
          'font-size': (11.5 * s).toFixed(2), 'text-anchor': 'middle',
          fill: 'var(--svg-mark)', stroke: 'var(--svg-bg)', 'stroke-width': (3 * s).toFixed(2),
          'paint-order': 'stroke', 'font-family': 'var(--font)'
        }, parent, txt3);
      } else if (mk.kind === 'area_label') {
        var pts = mk.obj.pts.map(function (nm) { return self.px(nm); });
        if (!pts.length || pts.some(function (q) { return !q; })) return;
        var cx = 0, cy = 0;
        pts.forEach(function (q) { cx += q[0]; cy += q[1]; });
        cx /= pts.length; cy /= pts.length;
        var txt4 = (mk.value !== undefined ? mk.value : self.fmt(self.measureArea(mk.obj))) + (mk.unit || 'cm²');
        var f5 = flip([cx, cy]);
        el('text', {
          x: f5[0], y: f5[1], class: 'g-mark-label', 'data-name': 'area:' + mk.obj.name,
          'font-size': (11.5 * s).toFixed(2), 'text-anchor': 'middle',
          fill: 'var(--svg-mark)', stroke: 'var(--svg-bg)', 'stroke-width': (3 * s).toFixed(2),
          'paint-order': 'stroke', 'font-family': 'var(--font)'
        }, parent, txt4);
      }
    });
  };

  Renderer.prototype.measureLen = function (ref) {
    var L = this.model.measures.lengths;
    var k = ref.pts[0] + ref.pts[1], r = ref.pts[1] + ref.pts[0];
    return L[k] !== undefined ? L[k] : L[r];
  };

  Renderer.prototype.measureAng = function (ref) {
    return this.model.measures.angles[ref.pts.join('')];
  };

  Renderer.prototype.measureArea = function (ref) {
    return this.model.measures.areas[ref.name];
  };

  Renderer.prototype.fmt = function (v) {
    if (v === undefined || !isFinite(v)) return '—';
    return Math.round(v * 10) / 10;
  };

  Renderer.prototype.buildGrid = function (svg, vb, s) {
    var g = el('g', { class: 'g-grid' }, svg);
    var step = niceStep(vb[2] / 12);
    var x0 = Math.floor(vb[0] / step) * step;
    var x1 = vb[0] + vb[2];
    var y0 = Math.floor(vb[1] / step) * step;
    var y1 = vb[1] + vb[3];
    for (var x = x0; x <= x1 + 1e-9; x += step) {
      el('line', { x1: x, y1: vb[1], x2: x, y2: y1, class: 'g-grid-line', 'stroke-width': (0.5 * s).toFixed(2) }, g);
    }
    for (var y = y0; y <= y1 + 1e-9; y += step) {
      el('line', { x1: vb[0], y1: y, x2: x1, y2: y, class: 'g-grid-line', 'stroke-width': (0.5 * s).toFixed(2) }, g);
    }
  };

  Renderer.prototype.buildAxis = function (svg, vb, s) {
    var g = el('g', { class: 'g-axis' }, svg);
    var zeroY = 0; // 数学 y=0 → 翻转后仍为 0
    var zeroX = 0;
    if (zeroY >= vb[1] && zeroY <= vb[1] + vb[3]) {
      el('line', { x1: vb[0], y1: zeroY, x2: vb[0] + vb[2], y2: zeroY, class: 'g-axis-line', 'stroke-width': (1 * s).toFixed(2), 'marker-end': 'url(#geo-arrow)' }, g);
    }
    if (zeroX >= vb[0] && zeroX <= vb[0] + vb[2]) {
      el('line', { x1: zeroX, y1: vb[1], x2: zeroX, y2: vb[1] + vb[3], class: 'g-axis-line', 'stroke-width': (1 * s).toFixed(2), 'marker-end': 'url(#geo-arrow)' }, g);
    }
    // 刻度数字（坐标模式）
    var step = niceStep(vb[2] / 10);
    var x0 = Math.ceil(vb[0] / step) * step;
    for (var x = x0; x <= vb[0] + vb[2] + 1e-9; x += step) {
      if (Math.abs(x) < step * 1e-6) continue;
      el('text', {
        x: x, y: Math.min(Math.max(zeroY + 13 * s, vb[1] + 12 * s), vb[1] + vb[3] - 4 * s),
        class: 'g-axis-num', 'font-size': (10 * s).toFixed(2), 'text-anchor': 'middle',
        fill: 'var(--svg-label)', 'font-family': 'var(--font)'
      }, g, String(Math.round(x * 100) / 100));
    }
  };

  Renderer.prototype.applyAuxVisibility = function () {
    var g = this.svg && this.svg.querySelector('.g-aux');
    if (g) g.style.display = this.auxVisible ? '' : 'none';
  };

  Renderer.prototype.setAux = function (v) {
    this.auxVisible = !!v;
    this.applyAuxVisibility();
  };

  Renderer.prototype.reg = function (name, node) {
    if (!this.byName[name]) this.byName[name] = [];
    this.byName[name].push(node);
  };

  Renderer.prototype.normalizeName = function (nm) {
    return String(nm).replace(/^[∠△]\s*/, '');
  };

  Renderer.prototype.setHighlight = function (names) {
    var self = this;
    if (!this.svg) return;
    var nodes = this.svg.querySelectorAll('.hl');
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove('hl');
    this.highlighted = [];
    (names || []).forEach(function (nm) {
      var key = self.normalizeName(nm);
      var list = self.byName[key];
      if (!list) return;
      list.forEach(function (node) {
        node.classList.add('hl');
        self.highlighted.push(key);
      });
    });
  };

  Renderer.prototype.clearHighlight = function () {
    this.setHighlight([]);
  };

  Renderer.prototype.finalize = function () {
    return {
      svg: this.svg,
      byName: this.byName,
      viewBox: this.computeViewBox(),
      setHighlight: this.setHighlight.bind(this),
      clearHighlight: this.clearHighlight.bind(this),
      setAux: this.setAux.bind(this),
      isAuxVisible: function () { return this.auxVisible; }.bind(this)
    };
  };

  /* ================= 对外接口 ================= */

  NS.render = function (model, program, opts) {
    if (typeof document === 'undefined') {
      return { svg: null, error: '渲染器需要在浏览器环境运行' };
    }
    try {
      var r = new Renderer(model, program, opts || {});
      return r.build();
    } catch (e) {
      return { svg: null, error: '渲染失败：' + (e && e.message ? e.message : '未知错误') };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);

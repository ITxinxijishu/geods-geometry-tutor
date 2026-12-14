/**
 * GeoDSL 几何约束求解器（纯 JavaScript，无依赖）
 * ==============================================
 * 职责：把解析后的 AST（program）转成具有唯一坐标的几何模型（model）。
 *
 * 唯一性保证策略（自动拓扑模式）：
 *  1. 所有点/派生点/变换目标点都是求解变量（含内部辅助点，如反射垂足）；
 *  2. 已知条件（长度、角度、平行、垂直、共线、面积、周长、切线等）全部转为
 *     硬约束方程，用 Levenberg-Marquardt 法迭代求解；
 *  3. 每个变量带一个「软锚点」（权重远小于硬约束），当约束欠定时自动收敛到
 *     最接近确定性种子布局的解 —— 同一输入永远得到同一结果；
 *  4. 方位提示（horizontal / is_left_of / is_above / is_acute / is_on_minor_arc）
 *     在求解后依次校验，不满足则对全图做镜像/反射变换并复查硬约束，消除多解；
 *  5. 坐标模式（mode=coordinate）直接使用 GIVEN 中的 A = (x, y) 坐标，绝对唯一。
 *
 * 内部表示：所有坐标按 1/S 归一化后求解（S 为已知长度的中位数），
 * 长度类残差再乘 1/S 缩放，保证数值稳定；表达式统一按「真实单位」求值。
 */
(function (global) {
  'use strict';
  var NS = global.GeoDSL = global.GeoDSL || {};

  var TAU = Math.PI * 2;

  function wrapPi(a) { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; }
  function dist2d(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function cross2(a, b) { return a[0] * b[1] - a[1] * b[0]; }
  function dot2(a, b) { return a[0] * b[0] + a[1] * b[1]; }
  function sub2(a, b) { return [a[0] - b[0], a[1] - b[1]]; }

  var DERIVED_RE = /^(midpoint|foot|intersection|circumcenter|incenter|centroid|reflect|divide)\((.+)\)$/;

  /* ================= 求解器 ================= */

  function Solver(program, opts) {
    this.program = program;
    this.opts = opts || {};
    this.fixedPoints = this.opts.fixedPoints || {};   // {A: [x, y]}（真实单位）
    this.sliderValues = this.opts.sliderValues || {}; // {t: 值}
    this.coordMode = program.canvas.mode === 'coordinate';
    // 种子类型（0=关系感知BFS；1=圆环；2=镜像BFS；>=3=方向角偏置多起点）
    this.seedKind = this.opts.seedKind || 0;

    this.pts = [];            // 全部点（公开 + 内部）
    this.pointIndex = {};     // 点名 -> 序号
    this.internal = {};       // 内部点标记
    this.radiusVars = [];     // 圆名（半径作为变量）
    this.radiusIndex = {};
    this.radiusFixed = {};    // 圆名 -> 固定半径
    this.eqs = [];            // 硬约束 {f, w, desc}
    this.hints = [];          // 方位提示（后处理）
    this.auxSegs = [];        // 辅助线段 {from, to}
    this.segRefs = {};        // 线段引用 name -> [a, b]
    this.angleRefs = {};      // 角引用 name -> [A, B, C]
    this.derivedRefs = {};    // 派生点 raw -> ref
    this.builtDerived = {};   // 已构造方程的派生点
    this.knownLens = {};      // 成对点 -> 已知长度（种子用）
    this.scale = 1;
    this.warnings = [];
    this.solved = null;
  }

  Solver.prototype.addPoint = function (name, isInternal) {
    if (name && !(name in this.pointIndex)) {
      this.pointIndex[name] = this.pts.length;
      this.pts.push(name);
      if (isInternal) this.internal[name] = true;
    }
  };

  Solver.prototype.addInternal = function () {
    var name = '$$' + Object.keys(this.internal).length;
    this.addPoint(name, true);
    return name;
  };

  Solver.prototype.radiusVar = function (name) {
    if (name in this.radiusIndex) return;
    this.radiusIndex[name] = this.radiusVars.length;
    this.radiusVars.push(name);
  };

  Solver.prototype.registerSeg = function (ref) {
    if (ref && ref.pts && ref.pts.length === 2) {
      var key = ref.pts[0] + ref.pts[1];
      var rev = ref.pts[1] + ref.pts[0];
      if (!(key in this.segRefs) && !(rev in this.segRefs)) this.segRefs[key] = [ref.pts[0], ref.pts[1]];
    }
  };

  Solver.prototype.registerAngle = function (ref) {
    if (ref && ref.pts && ref.pts.length === 3) {
      var key = ref.pts.join('');
      if (!(key in this.angleRefs)) this.angleRefs[key] = [ref.pts[0], ref.pts[1], ref.pts[2]];
    }
  };

  /* ---- 表达式 ---- */

  function exprDim(e) {
    if (!e) return 'none';
    switch (e.t) {
      case 'num': return 'none';
      case 'slider': return 'len';
      case 'len': return 'len';
      case 'ang': return 'ang';
      case 'neg': return exprDim(e.a);
      case 'bin': { var d = exprDim(e.a); return d !== 'none' ? d : exprDim(e.b); }
      case 'func': return e.f === 'area' ? 'area' : 'len';
      default: return 'none';
    }
  }

  // ref 转表达式节点（equality 链中第一项可能是 ref）
  Solver.prototype.toExpr = function (item) {
    if (!item) return null;
    if (item.t) return item;
    if (item.type === 'seg') return { t: 'len', ref: item };
    if (item.type === 'angle') return { t: 'ang', ref: item };
    if (item.type === 'tri' || item.type === 'polygon') return { t: 'len', ref: { type: 'seg', name: item.name, pts: item.pts } };
    if (item.type === 'derived') return { t: 'len', ref: { type: 'seg', name: item.raw, pts: [item.raw, item.raw] } };
    return null;
  };

  /* ---- 表达式求值（真实单位） ---- */
  Solver.prototype.evalExpr = function (e, ctx) {
    if (!e) return NaN;
    switch (e.t) {
      case 'num': {
        if (e.unit === '°') return e.v * Math.PI / 180; // 角度 -> 弧度
        return e.v; // cm / rad / cm² / 无单位
      }
      case 'slider': {
        var sv = this.sliderValues[e.id];
        if (sv === undefined) {
          var sl = this.program.interactive.slider;
          sv = (sl && sl.id === e.id) ? sl.value : 0;
        }
        return sv;
      }
      case 'neg': return -this.evalExpr(e.a, ctx);
      case 'len': {
        var r = e.ref; if (!r || !r.pts || r.pts.length < 2) return NaN;
        return ctx.len(r.pts[0], r.pts[1]);
      }
      case 'ang': {
        var a = e.ref; if (!a || !a.pts || a.pts.length < 3) return NaN;
        return ctx.ang(a.pts[0], a.pts[1], a.pts[2]);
      }
      case 'bin': {
        var x = this.evalExpr(e.a, ctx), y = this.evalExpr(e.b, ctx);
        switch (e.op) {
          case '+': return x + y;
          case '-': return x - y;
          case '*': return x * y;
          case '/': return y === 0 ? 0 : x / y;
          case ':': return y === 0 ? 0 : x / y;
        }
        return NaN;
      }
      case 'func': {
        var f = e.ref;
        if (!f) return NaN;
        if (e.f === 'radius') return ctx.radius(f.name);
        var pts = f.pts;
        if (!pts || pts.length < 2) return NaN;
        if (e.f === 'area') return ctx.area(pts);
        if (e.f === 'perimeter') return ctx.perimeter(pts);
        return NaN;
      }
      default: return NaN;
    }
  };

  /* ---- 硬约束 ---- */

  Solver.prototype.push = function (f, w, desc) {
    this.eqs.push({ f: f, w: w === undefined ? 1 : w, desc: desc || '' });
  };

  Solver.prototype.px = function (x, name, k) {
    return x[2 * this.pointIndex[name] + (k || 0)];
  };

  Solver.prototype.eqLen = function (a, b, value) {
    var S = this.scale, self = this;
    var v = value / S;
    this.push(function (x) {
      var dx = self.px(x, a) - self.px(x, b);
      var dy = self.px(x, a, 1) - self.px(x, b, 1);
      return (dx * dx + dy * dy - v * v) / S;
    }, 1, '|' + a + b + '| = ' + value);
  };

  Solver.prototype.eqLenRatio = function (p1, p2, q1, q2, m, n) {
    var S = this.scale, self = this;
    this.push(function (x) {
      var a = Math.hypot(self.px(x, p1) - self.px(x, p2), self.px(x, p1, 1) - self.px(x, p2, 1));
      var b = Math.hypot(self.px(x, q1) - self.px(x, q2), self.px(x, q1, 1) - self.px(x, q2, 1));
      return (m * b - n * a) / S;
    }, 1, p1 + p2 + ':' + q1 + q2 + ' = ' + m + ':' + n);
  };

  Solver.prototype.eqParallel = function (a1, a2, b1, b2) {
    var self = this;
    this.push(function (x) {
      var v1 = [self.px(x, a2) - self.px(x, a1), self.px(x, a2, 1) - self.px(x, a1, 1)];
      var v2 = [self.px(x, b2) - self.px(x, b1), self.px(x, b2, 1) - self.px(x, b1, 1)];
      var l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
      if (l1 < 1e-9 || l2 < 1e-9) return 0;
      return cross2(v1, v2) / (l1 * l2);
    }, 1, a1 + a2 + ' // ' + b1 + b2);
  };

  Solver.prototype.eqPerp = function (a1, a2, b1, b2) {
    var self = this;
    this.push(function (x) {
      var v1 = [self.px(x, a2) - self.px(x, a1), self.px(x, a2, 1) - self.px(x, a1, 1)];
      var v2 = [self.px(x, b2) - self.px(x, b1), self.px(x, b2, 1) - self.px(x, b1, 1)];
      var l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
      if (l1 < 1e-9 || l2 < 1e-9) return 0;
      return dot2(v1, v2) / (l1 * l2);
    }, 1, a1 + a2 + ' ⊥ ' + b1 + b2);
  };

  // 三点共线（直线）
  Solver.prototype.eqCollinear = function (a, b, c) {
    var S = this.scale, self = this;
    this.push(function (x) {
      var v = [self.px(x, b) - self.px(x, a), self.px(x, b, 1) - self.px(x, a, 1)];
      var w = [self.px(x, c) - self.px(x, a), self.px(x, c, 1) - self.px(x, a, 1)];
      var l = Math.hypot(v[0], v[1]);
      if (l < 1e-9) return 0;
      return cross2(v, w) / (l * S);
    }, 1, a + ',' + b + ',' + c + ' 共线');
  };

  // D 在线段 BC 上（共线 + 越界惩罚）
  Solver.prototype.eqOnSegment = function (d, b, c) {
    var S = this.scale, self = this;
    this.push(function (x) {
      var v = [self.px(x, c) - self.px(x, b), self.px(x, c, 1) - self.px(x, b, 1)];
      var w = [self.px(x, d) - self.px(x, b), self.px(x, d, 1) - self.px(x, b, 1)];
      var l = Math.hypot(v[0], v[1]);
      if (l < 1e-9) return 0;
      var t = dot2(w, v) / (l * l);
      var d0 = cross2(v, w) / l;
      var pen = (t < 0 ? -t : t > 1 ? t - 1 : 0) * l;
      // 距离与越界惩罚同号叠加，避免正负抵消造成“假满足”
      return (Math.abs(d0) + pen) / S;
    }, 1, d + ' 在线段 ' + b + c + ' 上');
  };

  // 点在圆上（支持固定半径圆与变量半径圆）
  Solver.prototype.eqOnCircle = function (p, circleName) {
    var S = this.scale, self = this;
    var ri = this.radiusIndex[circleName];
    var hasVar = circleName in this.radiusIndex;
    var rf = this.radiusFixed[circleName];
    this.push(function (x) {
      var dx = self.px(x, p) - self.px(x, circleName);
      var dy = self.px(x, p, 1) - self.px(x, circleName, 1);
      var r = hasVar ? x[2 * self.pts.length + ri] : rf / S;
      return (dx * dx + dy * dy - r * r) / (S * S);
    }, 1, p + ' 在圆 ' + circleName + ' 上');
  };

  Solver.prototype.eqHorizontal = function (a, b) {
    var self = this, S = this.scale;
    this.push(function (x) {
      return (self.px(x, a, 1) - self.px(x, b, 1)) / S;
    }, 1, a + b + ' 水平');
  };

  // ∠abc = 角度值（度），无符号内角：cos 方程 + |sin| 方程。
  // 镜像二义性由方位提示（is_above 等）与确定性种子共同消除，保证唯一。
  Solver.prototype.eqAngle = function (a, b, c, valueDeg) {
    var self = this;
    var theta = valueDeg * Math.PI / 180;
    this.push(function (x) {
      var u = [self.px(x, a) - self.px(x, b), self.px(x, a, 1) - self.px(x, b, 1)];
      var v = [self.px(x, c) - self.px(x, b), self.px(x, c, 1) - self.px(x, b, 1)];
      var lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
      if (lu < 1e-9 || lv < 1e-9) return 0;
      return (dot2(u, v) / (lu * lv)) - Math.cos(theta);
    }, 1, '∠' + a + b + c + ' = ' + valueDeg + '°');
    this.push(function (x) {
      var u = [self.px(x, a) - self.px(x, b), self.px(x, a, 1) - self.px(x, b, 1)];
      var v = [self.px(x, c) - self.px(x, b), self.px(x, c, 1) - self.px(x, b, 1)];
      var lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
      if (lu < 1e-9 || lv < 1e-9) return 0;
      return Math.abs(cross2(u, v) / (lu * lv)) - Math.sin(theta);
    }, 1, '∠' + a + b + c + ' = ' + valueDeg + '°');
  };

  // ∠abc = 表达式（弧度）
  Solver.prototype.eqAngleExpr = function (a, b, c, e) {
    var self = this;
    this.push(function (x) {
      var ctx = self.mkCtx(x);
      var ang = ctx.ang(a, b, c);
      var rhs = self.evalExpr(e, ctx);
      if (!isFinite(ang) || !isFinite(rhs)) return 0;
      return wrapPi(ang - rhs);
    }, 1, '∠' + a + b + c + ' = 表达式');
  };

  // 两角之和 = 度数（如平行四边形邻角互补 180°、梯形同旁内角互补）
  Solver.prototype.eqAngleSum = function (t1, t2, sumDeg) {
    var self = this;
    var sum = sumDeg * Math.PI / 180;
    this.push(function (x) {
      var ctx = self.mkCtx(x);
      var a1 = ctx.ang(t1[0], t1[1], t1[2]);
      var a2 = ctx.ang(t2[0], t2[1], t2[2]);
      return wrapPi(a1 + a2 - sum);
    }, 1, '邻角互补');
  };

  // 线性方程：Σ coef_i * x[i] = cst（缩放空间，cst 以缩放空间计）
  Solver.prototype.eqLinear = function (coefs, cst, desc) {
    var S = this.scale;
    this.push(function (x) {
      var s = 0;
      for (var k in coefs) if (Object.prototype.hasOwnProperty.call(coefs, k)) s += coefs[k] * x[k];
      return (s - cst) / S;
    }, 1, desc || '线性关系');
  };

  // 把 [变量索引, 系数] 数对合并成系数表（同名索引累加）
  function map() {
    var o = {};
    for (var i = 0; i < arguments.length; i++) {
      var pair = arguments[i];
      o[pair[0]] = (o[pair[0]] || 0) + pair[1];
    }
    return o;
  }

  Solver.prototype.eqPointEquals = function (a, b) {
    var self = this;
    if (a === b) return;
    this.eqLinear(map([2 * self.pointIndex[a], 1], [2 * self.pointIndex[b], -1]), 0, a + ' = ' + b);
    this.eqLinear(map([2 * self.pointIndex[a] + 1, 1], [2 * self.pointIndex[b] + 1, -1]), 0, a + ' = ' + b);
  };

  // q = c + Rθ(p - c)
  Solver.prototype.eqRotate = function (p, q, c, cosT, sinT) {
    var self = this, S = this.scale;
    this.push(function (x) {
      var P = [self.px(x, p), self.px(x, p, 1)];
      var C = [self.px(x, c), self.px(x, c, 1)];
      var Q = [self.px(x, q), self.px(x, q, 1)];
      return (Q[0] - C[0] - cosT * (P[0] - C[0]) + sinT * (P[1] - C[1])) / S;
    }, 1, '旋转x');
    this.push(function (x) {
      var P = [self.px(x, p), self.px(x, p, 1)];
      var C = [self.px(x, c), self.px(x, c, 1)];
      var Q = [self.px(x, q), self.px(x, q, 1)];
      return (Q[1] - C[1] - sinT * (P[0] - C[0]) - cosT * (P[1] - C[1])) / S;
    }, 1, '旋转y');
  };

  // q = 反射(p, 直线 ab)：引入内部垂足 F，q = 2F - p
  Solver.prototype.eqReflect = function (p, q, a, b) {
    var self = this;
    if (q === p) { this.eqPointEquals(p, q); return; }
    var F = this.addInternal();
    this.eqCollinear(F, a, b);
    this.eqPerp(F, p, a, b);
    this.eqLinear(map([2 * this.pointIndex[q], 1], [2 * this.pointIndex[F], -2], [2 * this.pointIndex[p], 1]), 0, '反射x');
    this.eqLinear(map([2 * this.pointIndex[q] + 1, 1], [2 * this.pointIndex[F] + 1, -2], [2 * this.pointIndex[p] + 1, 1]), 0, '反射y');
  };

  // q - p = b - a（平移）
  Solver.prototype.eqTranslate = function (p, q, a, b) {
    var self = this;
    this.eqLinear(map([2 * this.pointIndex[q], 1], [2 * this.pointIndex[p], -1], [2 * this.pointIndex[b], -1], [2 * this.pointIndex[a], 1]), 0, '平移x');
    this.eqLinear(map([2 * this.pointIndex[q] + 1, 1], [2 * this.pointIndex[p] + 1, -1], [2 * this.pointIndex[b] + 1, -1], [2 * this.pointIndex[a] + 1, 1]), 0, '平移y');
  };

  // 直径：2r = |AB|
  Solver.prototype.eqDiameter = function (a, b, circle) {
    var self = this, S = this.scale;
    var ri = 2 * this.pts.length + this.radiusIndex[circle];
    this.push(function (x) {
      var d = Math.hypot(self.px(x, a) - self.px(x, b), self.px(x, a, 1) - self.px(x, b, 1));
      return (d - 2 * x[ri]) / S;
    }, 1, '直径 ' + a + b);
  };

  // D = 2B - A
  Solver.prototype.eqDoubleFrom = function (d, b, a) {
    var self = this;
    this.eqLinear(map([2 * this.pointIndex[d], 1], [2 * this.pointIndex[b], -2], [2 * this.pointIndex[a], 1]), 0, d + ' 在 ' + a + b + ' 延长线上');
    this.eqLinear(map([2 * this.pointIndex[d] + 1, 1], [2 * this.pointIndex[b] + 1, -2], [2 * this.pointIndex[a] + 1, 1]), 0, d + ' 在 ' + a + b + ' 延长线上');
  };

  /* ---- 求值上下文（真实单位） ---- */
  Solver.prototype.mkCtx = function (x) {
    var self = this, S = this.scale;
    return {
      len: function (a, b) {
        return Math.hypot(self.px(x, a) - self.px(x, b), self.px(x, a, 1) - self.px(x, b, 1)) * S;
      },
      ang: function (a, b, c) {
        var u = [self.px(x, a) - self.px(x, b), self.px(x, a, 1) - self.px(x, b, 1)];
        var v = [self.px(x, c) - self.px(x, b), self.px(x, c, 1) - self.px(x, b, 1)];
        return Math.atan2(cross2(u, v), dot2(u, v));
      },
      area: function (pts) {
        var s = 0, n = pts.length;
        for (var i = 0; i < n; i++) {
          s += self.px(x, pts[i]) * self.px(x, pts[(i + 1) % n], 1) - self.px(x, pts[(i + 1) % n]) * self.px(x, pts[i], 1);
        }
        return Math.abs(s) / 2 * S * S;
      },
      perimeter: function (pts) {
        var s = 0, n = pts.length;
        for (var i = 0; i < n; i++) {
          s += Math.hypot(self.px(x, pts[i]) - self.px(x, pts[(i + 1) % n]),
                          self.px(x, pts[i], 1) - self.px(x, pts[(i + 1) % n], 1));
        }
        return s * S;
      },
      radius: function (name) {
        if (name in self.radiusFixed) return self.radiusFixed[name];
        if (name in self.radiusIndex) return x[2 * self.pts.length + self.radiusIndex[name]] * S;
        return NaN;
      }
    };
  };

  /* ---- 收集点 / 派生点引用 ---- */
  Solver.prototype.collectPoints = function () {
    var self = this, p = this.program;
    function walkRef(ref) {
      if (!ref) return;
      if (ref.type === 'derived') {
        self.derivedRefs[ref.raw] = ref;
        ref.args.forEach(function (a) { if (a.pts) a.pts.forEach(function (q) { self.addPoint(q); }); });
        return;
      }
      if (ref.pts) ref.pts.forEach(function (q) { self.addPoint(q); });
      else if (ref.name) self.addPoint(ref.name);
    }
    p.defs.forEach(function (d) {
      if (d.kind === 'point') {
        if (d.derived) { self.derivedRefs[d.derived.raw] = d.derived; self.addPoint(d.derived.raw); }
        else self.addPoint(d.name);
        return;
      }
      (d.pts || []).forEach(function (q) { self.addPoint(q); });
      if (d.opts) {
        if (d.opts.diameterPts) d.opts.diameterPts.forEach(function (q) { self.addPoint(q); });
        if (d.opts.passes) self.addPoint(d.opts.passes);
        if (d.opts.center) self.addPoint(d.opts.center);
      }
    });
    p.givens.forEach(function (g) {
      walkRef(g.a); walkRef(g.b); walkRef(g.seg); walkRef(g.point); walkRef(g.obj);
      walkRef(g.angle); walkRef(g.arc); walkRef(g.line); walkRef(g.on);
      walkRef(g.src); walkRef(g.dst); walkRef(g.over); walkRef(g.vector);
      if (g.pts) g.pts.forEach(function (q) { self.addPoint(q); });
      if (g.at) self.addPoint(g.at);
      if (g.around) self.addPoint(g.around);
      if (g.circle) self.addPoint(g.circle);
      if (g.abovePoint) self.addPoint(g.abovePoint);
      if (g.belowPoint) self.addPoint(g.belowPoint);
      if (g.kind === 'equality') g.eqs.forEach(function (e) { self.collectExprPts(e); });
      if (g.kind === 'sum') { g.parts.forEach(walkRef); self.collectExprPts(g.rhs); }
    });
    p.aux.forEach(function (a) {
      walkRef(a.from); walkRef(a.on); walkRef(a.perpTo); walkRef(a.seg);
      walkRef(a.parallelTo); walkRef(a.meets); walkRef(a.relLeft); walkRef(a.relRight);
      if (a.to && typeof a.to === 'string') self.addPoint(a.to);
      else if (a.to) walkRef(a.to);
      if (a.foot) self.addPoint(a.foot);
      if (a.at) self.addPoint(a.at);
      if (a.touch) self.addPoint(a.touch);
      if (a.circle) self.addPoint(a.circle);
    });
    p.marks.forEach(function (mk) {
      if (mk.angle) walkRef(mk.angle);
      (mk.objs || []).forEach(walkRef);
      (mk.angles || []).forEach(walkRef);
      if (mk.obj) walkRef(mk.obj);
      if (mk.point) self.addPoint(mk.point);
      if (mk.at) self.addPoint(mk.at);
    });
  };

  Solver.prototype.collectExprPts = function (e) {
    var self = this;
    if (!e) return;
    if (e.t === 'len' || e.t === 'ang' || e.t === 'func') {
      if (e.ref && e.ref.pts) e.ref.pts.forEach(function (q) { self.addPoint(q); });
      if (e.ref && e.ref.name && !e.ref.pts) self.addPoint(e.ref.name);
    } else if (e.t === 'bin') { this.collectExprPts(e.a); this.collectExprPts(e.b); }
    else if (e.t === 'neg') { this.collectExprPts(e.a); }
  };

  Solver.prototype.computeScale = function () {
    var lens = [], p = this.program;
    p.defs.forEach(function (d) {
      if (d.kind === 'circle' && d.opts && d.opts.r) lens.push(d.opts.r);
    });
    p.givens.forEach(function (g) {
      if (g.kind === 'length' && typeof g.value === 'number') lens.push(g.value);
      if (g.kind === 'radius' && typeof g.value === 'number') lens.push(g.value);
      if (g.kind === 'sum' && g.rhs && g.rhs.t === 'num') lens.push(g.rhs.v);
      if (g.kind === 'equality') {
        g.eqs.forEach(function (e) { if (e && e.t === 'num' && isFinite(e.v)) lens.push(Math.abs(e.v)); });
      }
    });
    if (!lens.length) { this.scale = 1; return; }
    lens.sort(function (a, b) { return a - b; });
    this.scale = Math.max(1.2, lens[Math.floor(lens.length / 2)]);
  };

  /* ---- 构造约束 ---- */
  Solver.prototype.buildConstraints = function () {
    var self = this, p = this.program;
    var QUAD_KINDS = ['parallelogram', 'rectangle', 'rhombus', 'square', 'trapezoid', 'right_trapezoid', 'isosceles_trapezoid'];

    // ---- DEF ----
    p.defs.forEach(function (d) {
      switch (d.kind) {
        case 'point': break; // 派生点统一在下方处理
        case 'segment': case 'ray': case 'line': case 'vector':
          if (d.pts) self.registerSeg(d);
          break;
        case 'angle':
          if (d.pts) self.registerAngle(d);
          break;
        case 'triangle': case 'polygon': break;
        case 'right_triangle': {
          var v = d.opts && d.opts.rightVertex ? d.opts.rightVertex : d.pts[1];
          var o1 = d.pts.filter(function (q) { return q !== v; });
          // 带符号直角：sin 方程固定直角边的旋转方向，保证渲染唯一且凸性正确
          self.eqAngle(o1[0], v, o1[1], 90);
          self.registerAngle({ pts: [o1[0], v, o1[1]] });
          break;
        }
        case 'isosceles_triangle': {
          var apex = d.opts && d.opts.apex ? d.opts.apex : d.pts[0];
          var legs = d.pts.filter(function (q) { return q !== apex; });
          self.eqLenRatio(apex, legs[0], apex, legs[1], 1, 1);
          break;
        }
        case 'equilateral_triangle': {
          self.eqLenRatio(d.pts[0], d.pts[1], d.pts[1], d.pts[2], 1, 1);
          self.eqLenRatio(d.pts[1], d.pts[2], d.pts[2], d.pts[0], 1, 1);
          break;
        }
        case 'parallelogram': {
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqParallel(d.pts[1], d.pts[2], d.pts[3], d.pts[0]);
          self.eqLenRatio(d.pts[0], d.pts[1], d.pts[2], d.pts[3], 1, 1);
          self.eqLenRatio(d.pts[1], d.pts[2], d.pts[3], d.pts[0], 1, 1);
          self.eqAngleSum([d.pts[3], d.pts[0], d.pts[1]], [d.pts[0], d.pts[1], d.pts[2]], 180);
          break;
        }
        case 'rectangle': {
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqParallel(d.pts[1], d.pts[2], d.pts[3], d.pts[0]);
          self.eqLenRatio(d.pts[0], d.pts[1], d.pts[2], d.pts[3], 1, 1);
          self.eqLenRatio(d.pts[1], d.pts[2], d.pts[3], d.pts[0], 1, 1);
          self.eqAngle(d.pts[3], d.pts[0], d.pts[1], 90);
          self.eqAngle(d.pts[0], d.pts[1], d.pts[2], 90);
          self.registerAngle({ pts: [d.pts[3], d.pts[0], d.pts[1]] });
          self.registerAngle({ pts: [d.pts[0], d.pts[1], d.pts[2]] });
          self.registerAngle({ pts: [d.pts[1], d.pts[2], d.pts[3]] });
          self.registerAngle({ pts: [d.pts[2], d.pts[3], d.pts[0]] });
          break;
        }
        case 'rhombus': {
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqParallel(d.pts[1], d.pts[2], d.pts[3], d.pts[0]);
          self.eqLenRatio(d.pts[0], d.pts[1], d.pts[1], d.pts[2], 1, 1);
          self.eqLenRatio(d.pts[1], d.pts[2], d.pts[2], d.pts[3], 1, 1);
          self.eqAngleSum([d.pts[3], d.pts[0], d.pts[1]], [d.pts[0], d.pts[1], d.pts[2]], 180);
          break;
        }
        case 'square': {
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqParallel(d.pts[1], d.pts[2], d.pts[3], d.pts[0]);
          self.eqLenRatio(d.pts[0], d.pts[1], d.pts[2], d.pts[3], 1, 1);
          self.eqLenRatio(d.pts[1], d.pts[2], d.pts[3], d.pts[0], 1, 1);
          self.eqLenRatio(d.pts[0], d.pts[1], d.pts[1], d.pts[2], 1, 1);
          self.eqAngle(d.pts[3], d.pts[0], d.pts[1], 90);
          self.eqAngle(d.pts[0], d.pts[1], d.pts[2], 90);
          self.registerAngle({ pts: [d.pts[3], d.pts[0], d.pts[1]] });
          self.registerAngle({ pts: [d.pts[0], d.pts[1], d.pts[2]] });
          self.registerAngle({ pts: [d.pts[1], d.pts[2], d.pts[3]] });
          self.registerAngle({ pts: [d.pts[2], d.pts[3], d.pts[0]] });
          break;
        }
        case 'trapezoid': {
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqAngleSum([d.pts[3], d.pts[0], d.pts[1]], [d.pts[2], d.pts[3], d.pts[0]], 180);
          break;
        }
        case 'right_trapezoid': {
          var rv = d.opts && d.opts.rightVertex ? d.opts.rightVertex : d.pts[0];
          var idx = d.pts.indexOf(rv);
          if (idx < 0) idx = 0;
          var n1 = d.pts[(idx + 3) % 4], n2 = d.pts[(idx + 1) % 4], op = d.pts[(idx + 2) % 4];
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqAngle(n1, rv, n2, 90);
          self.eqAngleSum([n1, rv, n2], [n2, op, n1], 180);
          self.registerAngle({ pts: [n1, rv, n2] });
          break;
        }
        case 'isosceles_trapezoid': {
          self.eqParallel(d.pts[0], d.pts[1], d.pts[2], d.pts[3]);
          self.eqLenRatio(d.pts[0], d.pts[3], d.pts[1], d.pts[2], 1, 1);
          self.eqAngleSum([d.pts[3], d.pts[0], d.pts[1]], [d.pts[2], d.pts[3], d.pts[0]], 180);
          break;
        }
        case 'regular_polygon': {
          var n = d.pts.length;
          for (var i = 0; i < n - 1; i++) {
            self.eqLenRatio(d.pts[i], d.pts[i + 1], d.pts[i + 1], d.pts[(i + 2) % n], 1, 1);
          }
          var interior = (n - 2) * 180 / n;
          for (var j = 0; j < n; j++) {
            self.eqAngle(d.pts[(j - 1 + n) % n], d.pts[j], d.pts[(j + 1) % n], interior);
            self.registerAngle({ pts: [d.pts[(j - 1 + n) % n], d.pts[j], d.pts[(j + 1) % n]] });
          }
          break;
        }
        case 'circle': {
          if (d.opts && d.opts.r) self.radiusFixed[d.name] = d.opts.r;
          else self.radiusVar(d.name);
          if (d.opts && d.opts.diameterPts) {
            self.radiusVar(d.name);
            self.eqDiameter(d.opts.diameterPts[0], d.opts.diameterPts[1], d.name);
          }
          if (d.opts && d.opts.passes) {
            self.radiusVar(d.name);
            self.eqOnCircle(d.opts.passes, d.name);
          }
          break;
        }
        case 'arc': {
          var c = d.opts && d.opts.center ? d.opts.center : null;
          var cirName = null;
          if (c) {
            p.defs.forEach(function (cd) { if (cd.kind === 'circle' && cd.name === c) cirName = c; });
          }
          if (!cirName) { self.radiusVar('@' + d.name); cirName = '@' + d.name; }
          self.eqOnCircle(d.pts[0], cirName);
          self.eqOnCircle(d.pts[1], cirName);
          d._circle = cirName; d._center = c;
          break;
        }
        case 'sector': {
          var c2 = d.pts[0];
          var cir2 = null;
          p.defs.forEach(function (cd) { if (cd.kind === 'circle' && cd.name === c2) cir2 = c2; });
          if (!cir2) { self.radiusVar('@' + d.name); cir2 = '@' + d.name; }
          self.eqOnCircle(d.pts[1], cir2);
          self.eqOnCircle(d.pts[2], cir2);
          d._circle = cir2;
          break;
        }
        case 'chord': {
          if (d.opts && d.opts.circle) {
            var cn = d.opts.circle;
            var cdef = null;
            p.defs.forEach(function (cd) { if (cd.kind === 'circle' && cd.name === cn) cdef = cd; });
            if (!cdef) { self.radiusVar('@' + d.name); cn = '@' + d.name; }
            self.eqOnCircle(d.pts[0], cn);
            self.eqOnCircle(d.pts[1], cn);
            d._circle = cn;
          }
          break;
        }
      }
    });

    // ---- GIVEN ----
    p.givens.forEach(function (g) {
      switch (g.kind) {
        case 'parallel': self.eqParallel(g.a.pts[0], g.a.pts[1], g.b.pts[0], g.b.pts[1]); self.registerSeg(g.a); self.registerSeg(g.b); break;
        case 'perpendicular': {
          self.eqPerp(g.a.pts[0], g.a.pts[1], g.b.pts[0], g.b.pts[1]);
          self.registerSeg(g.a); self.registerSeg(g.b);
          // 兼容 "DE ⊥ AB at E"：E 为交点/垂足，需同时落在两条线段所在直线上
          if (g.at) { self.eqCollinear(g.at, g.a.pts[0], g.a.pts[1]); self.eqCollinear(g.at, g.b.pts[0], g.b.pts[1]); }
          break;
        }
        case 'intersects': {
          self.eqCollinear(g.at, g.a.pts[0], g.a.pts[1]);
          self.eqCollinear(g.at, g.b.pts[0], g.b.pts[1]);
          self.registerSeg(g.a); self.registerSeg(g.b);
          break;
        }
        case 'collinear': {
          for (var i = 0; i + 2 < g.pts.length; i++) self.eqCollinear(g.pts[i], g.pts[i + 1], g.pts[i + 2]);
          break;
        }
        case 'lies_on': {
          if (g.on.type === 'circle') { self.eqOnCircle(g.point.name || g.point.raw, g.on.name); }
          else if (g.on.type === 'segment') { self.eqOnSegment(g.point.name || g.point.raw, g.on.pts[0], g.on.pts[1]); self.registerSeg(g.on); }
          else { self.eqCollinear(g.point.name || g.point.raw, g.on.pts[0], g.on.pts[1]); self.registerSeg(g.on); }
          break;
        }
        case 'tangent': {
          if (!g.at) { self.warnings.push('切线条件缺少切点（at C），已跳过'); break; }
          self.eqOnCircle(g.at, g.circle);
          self.eqCollinear(g.at, g.seg.pts[0], g.seg.pts[1]);
          self.eqPerp(g.circle, g.at, g.seg.pts[0], g.seg.pts[1]);
          self.registerSeg(g.seg);
          break;
        }
        case 'is_center': break;
        case 'horizontal': self.eqHorizontal(g.obj.pts[0], g.obj.pts[1]); self.registerSeg(g.obj); break;
        case 'left_of': case 'above': case 'below': case 'acute': case 'minor_arc': self.hints.push(g); break;
        case 'length': self.eqLen(g.obj.pts[0], g.obj.pts[1], g.value); self.registerSeg(g.obj); break;
        case 'ratio': {
          self.eqLenRatio(g.a.pts[0], g.a.pts[1], g.b.pts[0], g.b.pts[1], g.m, g.n);
          self.registerSeg(g.a); self.registerSeg(g.b);
          break;
        }
        case 'sum': {
          var self2 = self;
          self.push(function (x) {
            var ctx = self2.mkCtx(x);
            var s = 0;
            g.parts.forEach(function (r) { s += ctx.len(r.pts[0], r.pts[1]); });
            var rhs = self2.evalExpr(g.rhs, ctx);
            return (s - rhs) / self2.scale;
          }, 1, '长度和');
          g.parts.forEach(function (r) { self2.registerSeg(r); });
          break;
        }
        case 'equality': {
          var self3 = self;
          for (var k = 0; k + 1 < g.eqs.length; k++) {
            (function (a, b) {
              var ea = self3.toExpr(a), eb = self3.toExpr(b);
              if (!ea || !eb) return;
              if (ea.t === 'len' && eb.t === 'len') self3.registerSeg(ea.ref);
              if (ea.t === 'ang' && ea.ref) self3.registerAngle(ea.ref);
              if (eb.t === 'ang' && eb.ref) self3.registerAngle(eb.ref);
              if (eb.t === 'len' && eb.ref && eb.ref.pts && eb.ref.pts.length === 2) self3.registerSeg(eb.ref);
              var dA = exprDim(ea), dB = exprDim(eb);
              var dim = dA !== 'none' ? dA : dB;
              self3.push(function (x) {
                var ctx = self3.mkCtx(x);
                var va = self3.evalExpr(ea, ctx), vb = self3.evalExpr(eb, ctx);
                if (!isFinite(va) || !isFinite(vb)) return 0;
                var sc = dim === 'ang' ? 1 : (dim === 'area' ? 1 / (self3.scale * self3.scale) : 1 / self3.scale);
                // 角的等式比较「无符号角」：atan2 带正负，∠BAD=∠CAD 这类两侧射线顺序不同的情况
                // 直接相减会误判为不相等
                if (dim === 'ang') return (Math.abs(va) - Math.abs(vb)) * sc;
                return (va - vb) * sc;
              }, 1, '相等关系');
            })(g.eqs[k], g.eqs[k + 1]);
          }
          break;
        }
        case 'angle_value': {
          if (g.rhs) self.eqAngleExpr(g.angle.pts[0], g.angle.pts[1], g.angle.pts[2], g.rhs);
          else self.eqAngle(g.angle.pts[0], g.angle.pts[1], g.angle.pts[2], g.value);
          self.registerAngle(g.angle);
          break;
        }
        case 'area': {
          var self4 = self;
          self.push(function (x) {
            var ctx = self4.mkCtx(x);
            return (ctx.area(g.obj.pts) - g.value) / (self4.scale * self4.scale);
          }, 1, '面积');
          break;
        }
        case 'perimeter': {
          var self5 = self;
          self.push(function (x) {
            var ctx = self5.mkCtx(x);
            return (ctx.perimeter(g.obj.pts) - g.value) / self5.scale;
          }, 1, '周长');
          break;
        }
        case 'radius': {
          var rname = g.circle;
          if (!(rname in self.radiusFixed)) {
            self.radiusVar(rname);
            self.push(function (x) {
              var r = x[2 * self.pts.length + self.radiusIndex[rname]];
              return (r - g.value / self.scale) / self.scale;
            }, 1, '半径');
          }
          break;
        }
        case 'coordinate': {
          if (self.coordMode) self.fixedPoints[g.point] = [g.x, g.y];
          else self.warnings.push('坐标语句 A = (x, y) 仅用于坐标模式（CANVAS mode = coordinate），已忽略');
          break;
        }
        case 'rotate': {
          var th = g.by * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
          for (var i2 = 0; i2 < g.src.pts.length; i2++) {
            self.eqRotate(g.src.pts[i2], g.dst.pts[i2], g.around, c, s);
            self.registerSeg({ pts: [g.dst.pts[i2], g.around] });
            self.registerAngle({ pts: [g.src.pts[i2], g.around, g.dst.pts[i2]] });
          }
          for (var e2 = 0; e2 < g.dst.pts.length; e2++) {
            self.registerSeg({ pts: [g.dst.pts[e2], g.dst.pts[(e2 + 1) % g.dst.pts.length]] });
          }
          break;
        }
        case 'reflect': {
          var ov = g.over.pts;
          for (var i3 = 0; i3 < g.src.pts.length; i3++) {
            self.eqReflect(g.src.pts[i3], g.dst.pts[i3], ov[0], ov[1]);
            self.registerSeg({ pts: [g.dst.pts[i3], g.dst.pts[(i3 + 1) % g.dst.pts.length]] });
          }
          break;
        }
        case 'translate': {
          var vec = g.vector.pts;
          for (var i4 = 0; i4 < g.src.pts.length; i4++) {
            self.eqTranslate(g.src.pts[i4], g.dst.pts[i4], vec[0], vec[1]);
            self.registerSeg({ pts: [g.dst.pts[i4], g.dst.pts[(i4 + 1) % g.dst.pts.length]] });
          }
          break;
        }
      }
    });

    // ---- AUX ----
    p.aux.forEach(function (a) {
      switch (a.kind) {
        case 'connect': {
          if (a.on && a.on.pts) {
            self.eqOnSegment(a.to, a.on.pts[0], a.on.pts[1]);
            self.registerSeg(a.on);
          }
          self.auxSegs.push({ from: a.from.name || a.from.raw, to: a.to });
          self.registerSeg({ pts: [a.from.name || a.from.raw, a.to] });
          break;
        }
        case 'perp_foot': {
          self.eqCollinear(a.foot, a.to.pts[0], a.to.pts[1]);
          self.eqPerp(a.foot, a.from, a.to.pts[0], a.to.pts[1]);
          self.registerSeg(a.to);
          self.auxSegs.push({ from: a.from, to: a.foot });
          self.registerSeg({ pts: [a.from, a.foot] });
          break;
        }
        case 'perp_meet': {
          self.eqOnSegment(a.at, a.on.pts[0], a.on.pts[1]);
          self.eqPerp(a.seg.pts[0], a.at, a.perpTo.pts[0], a.perpTo.pts[1]);
          self.registerSeg(a.on); self.registerSeg(a.perpTo);
          self.auxSegs.push({ from: a.seg.pts[0], to: a.at });
          self.registerSeg({ pts: [a.seg.pts[0], a.at] });
          break;
        }
        case 'extend': {
          self.eqDoubleFrom(a.to, a.from.pts[1], a.from.pts[0]); // D = 2B - A
          self.registerSeg(a.from);
          self.auxSegs.push({ from: a.from.pts[1], to: a.to });
          self.registerSeg({ pts: [a.from.pts[1], a.to] });
          break;
        }
        case 'parallel_meet': {
          self.eqCollinear(a.at, a.meets.pts[0], a.meets.pts[1]);
          self.eqParallel(a.at, a.through, a.parallelTo.pts[0], a.parallelTo.pts[1]);
          self.registerSeg(a.meets); self.registerSeg(a.parallelTo);
          self.auxSegs.push({ from: a.through, to: a.at });
          self.registerSeg({ pts: [a.through, a.at] });
          break;
        }
        case 'tangent_draw': {
          self.eqOnCircle(a.touch, a.circle);
          self.eqPerp(a.circle, a.touch, a.touch, a.from);
          self.auxSegs.push({ from: a.from, to: a.touch });
          self.registerSeg({ pts: [a.from, a.touch] });
          break;
        }
      }
    });

    // 多边形/三角形/四边形边注册（用于度量与种子邻接）
    p.defs.forEach(function (d) {
      var shapeKinds = ['triangle', 'right_triangle', 'isosceles_triangle', 'equilateral_triangle',
        'parallelogram', 'rectangle', 'rhombus', 'square', 'trapezoid', 'right_trapezoid',
        'isosceles_trapezoid', 'regular_polygon', 'polygon'];
      if (shapeKinds.indexOf(d.kind) >= 0 && d.pts && d.pts.length >= 3) {
        for (var i = 0; i < d.pts.length; i++) {
          self.registerSeg({ pts: [d.pts[i], d.pts[(i + 1) % d.pts.length]] });
        }
      }
    });
    // 标注中引用的角（用于度量）
    p.marks.forEach(function (mk) {
      if (mk.angle) self.registerAngle(mk.angle);
      (mk.angles || []).forEach(function (a) { self.registerAngle(a); });
    });

    // ---- 派生点（DEF 声明 + GIVEN/AUX 中直接使用） ----
    Object.keys(this.derivedRefs).forEach(function (raw) {
      if (self.builtDerived[raw]) return;
      self.builtDerived[raw] = true;
      self.buildDerived(self.derivedRefs[raw], raw);
    });

    // ---- 拖动/坐标固定点 ----
    var self6 = self, S = self.scale;
    Object.keys(self.fixedPoints).forEach(function (name) {
      if (!(name in self6.pointIndex)) return;
      var i = self6.pointIndex[name];
      (function (i2, vx, vy) {
        self6.push(function (x) { return (x[2 * i2] - vx / S) * 3; }, 3, name + ' 固定x');
        self6.push(function (x) { return (x[2 * i2 + 1] - vy / S) * 3; }, 3, name + ' 固定y');
      })(i, self6.fixedPoints[name][0], self6.fixedPoints[name][1]);
    });
  };

  Solver.prototype.buildDerived = function (ref, name) {
    var self = this;
    var f = ref.f, args = ref.args;
    if (f === 'midpoint') {
      self.eqLinear(map([2 * this.pointIndex[name], 2], [2 * this.pointIndex[args[0].pts[0]], -1], [2 * this.pointIndex[args[0].pts[1]], -1]), 0, name);
      self.eqLinear(map([2 * this.pointIndex[name] + 1, 2], [2 * this.pointIndex[args[0].pts[0]] + 1, -1], [2 * this.pointIndex[args[0].pts[1]] + 1, -1]), 0, name);
      self.registerSeg(args[0]);
    } else if (f === 'foot') {
      self.eqCollinear(name, args[1].pts[0], args[1].pts[1]);
      self.eqPerp(name, args[0].name, args[1].pts[0], args[1].pts[1]);
      self.registerSeg(args[1]);
    } else if (f === 'intersection') {
      self.eqCollinear(name, args[0].pts[0], args[0].pts[1]);
      self.eqCollinear(name, args[1].pts[0], args[1].pts[1]);
      self.registerSeg(args[0]); self.registerSeg(args[1]);
    } else if (f === 'circumcenter') {
      self.eqCircum(name, args[0].pts[0], args[0].pts[1], args[0].pts[2]);
    } else if (f === 'incenter') {
      self.eqIncenter(name, args[0].pts[0], args[0].pts[1], args[0].pts[2]);
    } else if (f === 'centroid') {
      self.eqLinear(map([2 * this.pointIndex[name], 3], [2 * this.pointIndex[args[0].pts[0]], -1], [2 * this.pointIndex[args[0].pts[1]], -1], [2 * this.pointIndex[args[0].pts[2]], -1]), 0, name);
      self.eqLinear(map([2 * this.pointIndex[name] + 1, 3], [2 * this.pointIndex[args[0].pts[0]] + 1, -1], [2 * this.pointIndex[args[0].pts[1]] + 1, -1], [2 * this.pointIndex[args[0].pts[2]] + 1, -1]), 0, name);
    } else if (f === 'reflect') {
      self.eqReflect(args[0].name, name, args[1].pts[0], args[1].pts[1]);
      self.registerSeg(args[1]);
    } else if (f === 'divide') {
      var t = args[1].m / (args[1].m + args[1].n);
      var P = args[0].pts[0], Q = args[0].pts[1];
      self.eqLinear(map([2 * this.pointIndex[name], 1], [2 * this.pointIndex[P], -(1 - t)], [2 * this.pointIndex[Q], -t]), 0, name);
      self.eqLinear(map([2 * this.pointIndex[name] + 1, 1], [2 * this.pointIndex[P] + 1, -(1 - t)], [2 * this.pointIndex[Q] + 1, -t]), 0, name);
      self.registerSeg(args[0]);
    }
  };

  // 外心：到两条边的垂直平分线
  Solver.prototype.eqCircum = function (o, a, b, c) {
    var self = this, S = this.scale;
    this.push(function (x) {
      var A = [self.px(x, a), self.px(x, a, 1)], B = [self.px(x, b), self.px(x, b, 1)];
      var O = [self.px(x, o), self.px(x, o, 1)];
      var mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
      var v = [B[0] - A[0], B[1] - A[1]];
      return dot2(sub2(O, mid), v) / (S * S);
    }, 1, '外心·AB');
    this.push(function (x) {
      var A = [self.px(x, a), self.px(x, a, 1)], C = [self.px(x, c), self.px(x, c, 1)];
      var O = [self.px(x, o), self.px(x, o, 1)];
      var mid = [(A[0] + C[0]) / 2, (A[1] + C[1]) / 2];
      var v = [C[0] - A[0], C[1] - A[1]];
      return dot2(sub2(O, mid), v) / (S * S);
    }, 1, '外心·AC');
  };

  // 内心：(aA + bB + cC) / (a+b+c)，a=|BC| 等
  Solver.prototype.eqIncenter = function (i, a, b, c) {
    var self = this, S = this.scale;
    this.push(function (x) {
      var A = [self.px(x, a), self.px(x, a, 1)], B = [self.px(x, b), self.px(x, b, 1)], C = [self.px(x, c), self.px(x, c, 1)];
      var la = dist2d(B, C), lb = dist2d(C, A), lc = dist2d(A, B);
      var s = la + lb + lc;
      if (s < 1e-9) return 0;
      return ((la * A[0] + lb * B[0] + lc * C[0]) / s - self.px(x, i)) / S;
    }, 1, '内心x');
    this.push(function (x) {
      var A = [self.px(x, a), self.px(x, a, 1)], B = [self.px(x, b), self.px(x, b, 1)], C = [self.px(x, c), self.px(x, c, 1)];
      var la = dist2d(B, C), lb = dist2d(C, A), lc = dist2d(A, B);
      var s = la + lb + lc;
      if (s < 1e-9) return 0;
      return ((la * A[1] + lb * B[1] + lc * C[1]) / s - self.px(x, i, 1)) / S;
    }, 1, '内心y');
  };

  /* ---- 种子布局（确定性、约束感知） ----
   * 1) 水平基准边优先：有 horizontal 条件时把该边两个端点放在 (0,0) 与 (L,0)；
   * 2) BFS 沿邻接边放置：优先复用「平行」关系方向、其次「垂直」关系方向（逆时针 90°），
   *    否则用黄金角方向的确定性默认值；
   * 3) 无邻接的点放在黄金角圆环上。
   * seedKind：0=关系感知 BFS；1=纯圆环；2=关系感知 BFS（垂直方向取顺时针、默认角取反）。 */
  Solver.prototype.seed = function () {
    var self = this, S = this.scale, p = this.program;
    var kind = this.seedKind || 0;
    // kind>=3 时为「方向角偏置」种子：用不同的默认方向角多起点尝试，降低陷入局部极小的概率
    var BIASES = [Math.PI / 3, 2 * Math.PI / 3, Math.PI / 4, 3 * Math.PI / 4, Math.PI / 6, 5 * Math.PI / 6, -Math.PI / 3, -2 * Math.PI / 3];
    var biasAngle = kind >= 3 ? BIASES[(kind - 3) % BIASES.length] : null;
    var parEdge = {}, perpEdge = {};
    function setBoth(map, k1, k2, ref) { map[k1] = ref; map[k2] = ref; }
    p.givens.forEach(function (g) {
      if (g.kind === 'parallel') { setBoth(parEdge, g.a.name, g.b.name, g.b.pts); setBoth(parEdge, g.b.name, g.a.name, g.a.pts); }
      if (g.kind === 'perpendicular') { setBoth(perpEdge, g.a.name, g.b.name, g.b.pts); setBoth(perpEdge, g.b.name, g.a.name, g.a.pts); }
    });
    p.defs.forEach(function (d) {
      var pts = d.pts || [];
      if (pts.length === 4) {
        var isQuad = ['trapezoid', 'right_trapezoid', 'isosceles_trapezoid',
          'parallelogram', 'rectangle', 'square', 'rhombus'].indexOf(d.kind) >= 0;
        if (isQuad) {
          // 底边 AB ∥ CD（凸四边形中方向相反）：AB 方向 = -(CD 方向) = C - D
          var qa = pts[0], qb = pts[1], qc = pts[2], qd = pts[3];
          parEdge[qa + qb] = [qd, qc];
          parEdge[qb + qa] = [qc, qd];
          parEdge[qc + qd] = [qb, qa];
          parEdge[qd + qc] = [qa, qb];
          if (d.kind === 'parallelogram' || d.kind === 'rectangle' || d.kind === 'square' || d.kind === 'rhombus') {
            // 侧边 BC ∥ AD（方向相反）：BC 方向 = D - A；AD 方向 = C - B
            parEdge[qb + qc] = [qa, qd];
            parEdge[qc + qb] = [qd, qa];
            parEdge[qd + qa] = [qb, qc];
            parEdge[qa + qd] = [qc, qb];
          }
          if (d.kind === 'rectangle' || d.kind === 'square') {
            // 直角：BC ⊥ AB、AD ⊥ AB —— 放置 C 从 B / D 从 A 都取 rot90(AB)
            perpEdge[qb + qc] = [qa, qb];
            perpEdge[qa + qd] = [qa, qb];
          }
          if (d.kind === 'right_trapezoid') {
            var rv = d.opts && d.opts.rightVertex ? d.opts.rightVertex : pts[0];
            var idx = pts.indexOf(rv); if (idx < 0) idx = 0;
            var n1 = pts[(idx + 3) % 4], n2 = pts[(idx + 1) % 4];
            // 直角边 rv→n1 ⊥ rv→n2：放置 n1 从 rv 时取 rot90(rv→n2)
            perpEdge[rv + n1] = [n2, rv];
            perpEdge[n1 + rv] = [rv, n2];
          }
        }
      }
      if (pts.length === 3 && d.kind === 'right_triangle') {
        var v = d.opts && d.opts.rightVertex ? d.opts.rightVertex : pts[1];
        var o1 = pts.filter(function (q) { return q !== v; });
        setBoth(perpEdge, v + o1[0], v + o1[1], [v, o1[1]]);
        setBoth(perpEdge, v + o1[1], v + o1[0], [v, o1[0]]);
      }
    });

    var adj = {};
    this.pts.forEach(function (q) { adj[q] = []; });
    Object.keys(this.segRefs).forEach(function (k) {
      var e = self.segRefs[k];
      if (adj[e[0]].indexOf(e[1]) < 0) adj[e[0]].push(e[1]);
      if (adj[e[1]].indexOf(e[0]) < 0) adj[e[1]].push(e[0]);
    });
    function lenOf(a, b) {
      return self.knownLens[a + b] !== undefined ? self.knownLens[a + b]
        : self.knownLens[b + a] !== undefined ? self.knownLens[b + a] : 2.5;
    }
    function norm(d) {
      var l = Math.hypot(d[0], d[1]);
      if (l < 1e-9) return [1, 0];
      return [d[0] / l, d[1] / l];
    }

    var pos = {}, visited = {};
    if (kind === 1) {
      // 纯圆环
      var ring0 = 0;
      this.pts.forEach(function (q) {
        var r = 2.2 + 0.35 * (ring0 % 3);
        var a = ring0 * 2.399963229728653;
        pos[q] = [r * Math.cos(a), r * Math.sin(a)];
        ring0++;
      });
      this.seedPos = pos;
      return pos;
    }

    function placeFrom(u, v, idx) {
      var L = lenOf(u, v) / S;
      var key = u + v, rev = v + u;
      var dir = null;
      var pr = parEdge[key] || parEdge[rev];
      var qr = perpEdge[key] || perpEdge[rev];
      if (pr && visited[pr[0]] && visited[pr[1]]) {
        dir = norm([pos[pr[1]][0] - pos[pr[0]][0], pos[pr[1]][1] - pos[pr[0]][1]]);
      } else if (qr && visited[qr[0]] && visited[qr[1]]) {
        var n2 = norm([pos[qr[1]][0] - pos[qr[0]][0], pos[qr[1]][1] - pos[qr[0]][1]]);
        dir = (kind === 2 || (kind >= 3 && (kind % 2 === 0))) ? [n2[1], -n2[0]] : [-n2[1], n2[0]];
      }
      if (!dir) {
        var ang;
        if (biasAngle !== null) ang = biasAngle + 0.6 * ((idx * 0.6180339887) % 1) - 0.3;
        else if (kind === 2) ang = -(0.35 + 2.1 * ((idx * 0.6180339887) % 1));
        else ang = 0.35 + 2.1 * ((idx * 0.6180339887) % 1);
        dir = [Math.cos(ang), Math.sin(ang)];
      }
      return [pos[u][0] + L * dir[0], pos[u][1] + L * dir[1]];
    }
    var hSeg = null;
    p.givens.forEach(function (g) { if (g.kind === 'horizontal' && !hSeg) hSeg = g.obj.pts; });
    var startA = null, startB = null;
    if (hSeg && adj[hSeg[0]].length && adj[hSeg[1]] !== undefined) { startA = hSeg[0]; startB = hSeg[1]; }
    else startA = this.pts.length ? this.pts[0] : null;
    if (startA) {
      pos[startA] = [0, 0];
      visited[startA] = true;
      var queue = [startA];
      if (startB) {
        pos[startB] = [lenOf(startA, startB) / S, 0];
        visited[startB] = true;
        queue.push(startB);
      }
      var idx = 0;
      while (queue.length) {
        var u = queue.shift();
        (adj[u] || []).forEach(function (v) {
          if (visited[v]) return;
          pos[v] = placeFrom(u, v, idx);
          visited[v] = true;
          queue.push(v);
        });
        idx++;
      }
      // 多轮松弛：每轮用当前坐标重新计算各点位置，让平行/垂直关系信息充分传播
      for (var pass = 0; pass < 3; pass++) {
        this.pts.forEach(function (q) {
          if (q === startA || q === startB) return;
          if (!visited[q]) return;
          var best = null, bi = 0;
          (adj[q] || []).forEach(function (u2) {
            if (visited[u2]) {
              var cand = placeFrom(u2, q, bi);
              if (!best) best = cand;
              bi++;
            }
          });
          if (best) pos[q] = best;
        });
      }
    }
    var ring = 0;
    this.pts.forEach(function (q) {
      if (!visited[q]) {
        var r = 2.2 + 0.35 * (ring % 3);
        var a = ring * 2.399963229728653;
        pos[q] = [r * Math.cos(a), r * Math.sin(a)];
        ring++;
      }
    });
    this.pts.forEach(function (q) {
      if (self.internal[q] && !pos[q]) pos[q] = [0.6, 0.4];
    });
    this.seedPos = pos;
    return pos;
  };

  /* ---- LM 求解 ---- */
  Solver.prototype.addSoftAnchors = function () {
    var self = this, S = this.scale;
    var pos = this.seedPos;
    this.pts.forEach(function (p) {
      var i = self.pointIndex[p];
      (function (i2, tx, ty) {
        self.push(function (x) { return (x[2 * i2] - tx) * 0.02; }, 0.02, '软锚x');
        self.push(function (x) { return (x[2 * i2 + 1] - ty) * 0.02; }, 0.02, '软锚y');
      })(i, pos[p][0], pos[p][1]);
    });
    var riBase = 2 * this.pts.length;
    this.radiusVars.forEach(function (name, j) {
      (function (j2) {
        self.push(function (x) { return (x[riBase + j2] - 2.0 / S) * 0.02; }, 0.02, '软锚r');
      })(j);
    });
    // 反退化软约束：平行/垂直/共线等约束在「零长度线段」处会被免费满足，
    // 无长度条件的题目（如纯证明题）可能坍缩成退化图形。这里给每条已注册线段
    // 一个最小长度惩罚，保证图形保持可辨识的形状（权重 0.5，不计入 hardErr）。
    var MIN_SEG = 0.3; // 归一化单位（×S）
    Object.keys(this.segRefs).forEach(function (k) {
      var e = self.segRefs[k];
      self.push(function (x) {
        var d = Math.hypot(self.px(x, e[0]) - self.px(x, e[1]), self.px(x, e[0], 1) - self.px(x, e[1], 1));
        return d < MIN_SEG ? (MIN_SEG - d) * 0.5 : 0;
      }, 0.5, '反退化');
    });
  };

  Solver.prototype.residuals = function (x) {
    var r = new Array(this.eqs.length);
    for (var i = 0; i < this.eqs.length; i++) {
      var v = this.eqs[i].f(x);
      r[i] = isFinite(v) ? v * this.eqs[i].w : 0;
    }
    return r;
  };

  Solver.prototype.lmSolve = function () {
    var self = this;
    var nVars = 2 * this.pts.length + this.radiusVars.length;
    if (!nVars) return null;
    var x = new Array(nVars).fill(0);
    this.pts.forEach(function (p) {
      x[2 * self.pointIndex[p]] = self.seedPos[p][0];
      x[2 * self.pointIndex[p] + 1] = self.seedPos[p][1];
    });
    this.radiusVars.forEach(function (nm, j) {
      x[2 * self.pts.length + j] = 2.0 / self.scale;
    });
    Object.keys(this.fixedPoints).forEach(function (nm) {
      if (!(nm in self.pointIndex)) return;
      var i = self.pointIndex[nm];
      x[2 * i] = self.fixedPoints[nm][0] / self.scale;
      x[2 * i + 1] = self.fixedPoints[nm][1] / self.scale;
    });

    var r = this.residuals(x);
    var err = 0, i;
    for (i = 0; i < r.length; i++) err += r[i] * r[i];
    var best = x.slice(), bestErr = err;
    var lambda = 1e-3, h = 1e-4, maxIter = 400, converged = false;
    // 平移是硬约束的零空间方向：LM 容易沿它漂移，导致整体图形跑飞。
    // 每步接受后把点集质心平移回种子质心（平移不影响任何硬约束；有固定点时不做）。
    var doRecenter = Object.keys(this.fixedPoints).length === 0;
    function recenter(vec) {
      if (!doRecenter) return;
      var n = self.pts.length;
      if (!n) return;
      var sx = 0, sy = 0, tx = 0, ty = 0;
      for (var ri = 0; ri < n; ri++) {
        sx += vec[2 * ri]; sy += vec[2 * ri + 1];
        tx += self.seedPos[self.pts[ri]][0]; ty += self.seedPos[self.pts[ri]][1];
      }
      var rdx = (tx - sx) / n, rdy = (ty - sy) / n;
      for (var rj = 0; rj < n; rj++) { vec[2 * rj] += rdx; vec[2 * rj + 1] += rdy; }
    }
    this.diag = { iterations: 0, bestErr: err, hardErr: NaN, converged: false };

    function hardError(x) {
      var e = 0;
      for (var k = 0; k < self.eqs.length; k++) {
        if (self.eqs[k].w < 0.9) continue;
        var v = self.eqs[k].f(x);
        if (isFinite(v)) e += v * v;
      }
      return e;
    }

    function solveLinear(A, b) {
      var n = b.length;
      var M = new Array(n);
      for (var i2 = 0; i2 < n; i2++) {
        M[i2] = A[i2].slice();
        M[i2].push(b[i2]);
      }
      for (var col = 0; col < n; col++) {
        var piv = col;
        for (var row = col + 1; row < n; row++) if (Math.abs(M[row][col]) > Math.abs(M[piv][col])) piv = row;
        if (Math.abs(M[piv][col]) < 1e-14) continue;
        var tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
        for (var row2 = 0; row2 < n; row2++) {
          if (row2 === col) continue;
          var f = M[row2][col] / M[col][col];
          if (f === 0) continue;
          for (var k = col; k <= n; k++) M[row2][k] -= f * M[col][k];
        }
      }
      var sol = new Array(n).fill(0);
      for (var j = 0; j < n; j++) sol[j] = M[j][n] / (Math.abs(M[j][j]) < 1e-14 ? 1 : M[j][j]);
      return sol;
    }

    for (var iter = 0; iter < maxIter; iter++) {
      var J = new Array(r.length);
      for (var j = 0; j < nVars; j++) {
        var xh = x.slice();
        xh[j] += h;
        var rp = this.residuals(xh);
        for (var row = 0; row < r.length; row++) {
          if (!J[row]) J[row] = new Array(nVars);
          J[row][j] = (rp[row] - r[row]) / h;
        }
      }
      var A = new Array(nVars), b = new Array(nVars).fill(0);
      for (var j1 = 0; j1 < nVars; j1++) {
        A[j1] = new Array(nVars).fill(0);
        for (var k1 = 0; k1 < r.length; k1++) b[j1] -= J[k1][j1] * r[k1];
        for (var j2 = 0; j2 < nVars; j2++) {
          var s = 0;
          for (var k2 = 0; k2 < r.length; k2++) s += J[k2][j1] * J[k2][j2];
          A[j1][j2] = s;
        }
        A[j1][j1] += lambda * (A[j1][j1] + 1e-10);
      }
      var delta = solveLinear(A, b);
      var xTry = x.slice();
      var maxD = 0;
      for (var j3 = 0; j3 < nVars; j3++) {
        maxD = Math.max(maxD, Math.abs(delta[j3]));
      }
      // 信赖域：限制单步最大位移，避免跨入退化/镜像吸引子
      var maxStep = 1.0;
      var clamp = maxD > maxStep ? maxStep / maxD : 1;
      for (var j4 = 0; j4 < nVars; j4++) xTry[j4] = x[j4] + delta[j4] * clamp;
      maxD = maxD * clamp;
      recenter(xTry);
      var rTry = this.residuals(xTry);
      var errTry = 0;
      for (var k3 = 0; k3 < rTry.length; k3++) errTry += rTry[k3] * rTry[k3];
      if (errTry < err) {
        x = xTry; r = rTry; err = errTry;
        lambda = Math.max(1e-12, lambda * 0.35);
        if (err < bestErr) { bestErr = err; best = x.slice(); }
        if (maxD < 1e-8) { converged = true; break; }
      } else {
        lambda *= 6;
        if (lambda > 1e11) break;
      }
    }
    this.diag.iterations = iter + 1;
    this.diag.bestErr = bestErr;
    this.diag.hardErr = hardError(best);
    this.diag.converged = converged;
    if (NS.debugSolve) {
      console.log('[solver] iter=' + this.diag.iterations + ' converged=' + converged +
        ' bestErr=' + bestErr.toExponential(2) + ' hardErr=' + this.diag.hardErr.toExponential(2));
    }
    if (this.diag.hardErr > 1e-3) {
      this.warnings.push('部分约束未能完全满足（已按确定性布局给出最接近解），请检查已知条件是否自相矛盾');
    }
    return best;
  };

  /* ---- 方位提示后处理 ---- */
  Solver.prototype.applyHints = function (x) {
    var self = this;
    function P(name) { return [self.px(x, name), self.px(x, name, 1)]; }
    function setP(name, v) {
      var i = self.pointIndex[name];
      x[2 * i] = v[0]; x[2 * i + 1] = v[1];
    }
    function hardErr() {
      var r = self.residuals(x);
      var e = 0;
      for (var i = 0; i < r.length; i++) e += r[i] * r[i];
      return e;
    }
    var baseErr = hardErr();
    var passes = 0;
    while (passes < 6) {
      var changed = false;
      for (var hi = 0; hi < this.hints.length; hi++) {
        var g = this.hints[hi];
        if (g.kind === 'left_of') {
          if (P(g.a)[0] > P(g.b)[0] + 1e-9) {
            var snap = x.slice();
            for (var k = 0; k < x.length; k += 2) x[k] = -x[k];
            var e1 = hardErr();
            if (e1 > baseErr * 1.5 + 1e-10) x = snap; else changed = true;
          }
        } else if (g.kind === 'above') {
          if (!g.line || !g.line.pts) {
            // 兼容写法：E is_above A —— 点 E 必须位于点 A 上方
            if (!g.abovePoint) continue;
            var ref = P(g.abovePoint), pp = P(g.point);
            if (!ref || !pp) continue;
            if (pp[1] < ref[1] - 1e-9) {
              var snapY = x.slice();
              for (var ky = 0; ky < x.length; ky += 2) x[ky + 1] = 2 * ref[1] - x[ky + 1];
              var eY = hardErr();
              if (eY > baseErr * 1.5 + 1e-10) x = snapY; else changed = true;
            }
            continue;
          }
          var ln = g.line.pts;
          var A = P(ln[0]), B = P(ln[1]);
          var u = sub2(B, A), L = Math.hypot(u[0], u[1]);
          if (L < 1e-9) continue;
          var sdist = cross2(u, sub2(P(g.point), A)) / L;
          if (sdist < -1e-9) {
            var snap2 = x.slice();
            var nx = -u[1] / L, ny = u[0] / L;
            for (var k2 = 0; k2 < x.length; k2 += 2) {
              var d = (x[k2] - A[0]) * nx + (x[k2 + 1] - A[1]) * ny;
              x[k2] -= 2 * d * nx;
              x[k2 + 1] -= 2 * d * ny;
            }
            var e2 = hardErr();
            if (e2 > baseErr * 1.5 + 1e-10) x = snap2; else changed = true;
          }
        } else if (g.kind === 'below') {
          if (!g.line || !g.line.pts) {
            if (!g.belowPoint) continue;
            var bref = P(g.belowPoint), bpp = P(g.point);
            if (!bref || !bpp) continue;
            if (bpp[1] > bref[1] + 1e-9) {
              var snapBY = x.slice();
              for (var kby = 0; kby < x.length; kby += 2) x[kby + 1] = 2 * bref[1] - x[kby + 1];
              var eBY = hardErr();
              if (eBY > baseErr * 1.5 + 1e-10) x = snapBY; else changed = true;
            }
            continue;
          }
          var bln = g.line.pts;
          var bA = P(bln[0]), bB = P(bln[1]);
          var bu = sub2(bB, bA), bL = Math.hypot(bu[0], bu[1]);
          if (bL < 1e-9) continue;
          var bsdist = cross2(bu, sub2(P(g.point), bA)) / bL;
          if (bsdist > 1e-9) {
            var snapB2 = x.slice();
            var bnx = -bu[1] / bL, bny = bu[0] / bL;
            for (var kb2 = 0; kb2 < x.length; kb2 += 2) {
              var bd = (x[kb2] - bA[0]) * bnx + (x[kb2 + 1] - bA[1]) * bny;
              x[kb2] -= 2 * bd * bnx;
              x[kb2 + 1] -= 2 * bd * bny;
            }
            var eB2 = hardErr();
            if (eB2 > baseErr * 1.5 + 1e-10) x = snapB2; else changed = true;
          }
        } else if (g.kind === 'acute') {
          var pts = g.angle.pts;
          var ang = Math.atan2(cross2(sub2(P(pts[0]), P(pts[1])), sub2(P(pts[2]), P(pts[1]))),
                               dot2(sub2(P(pts[0]), P(pts[1])), sub2(P(pts[2]), P(pts[1]))));
          if (Math.abs(ang) > Math.PI / 2 + 1e-6) {
            var C = P(pts[2]), A2 = P(pts[0]), B2 = P(pts[1]);
            var ac = sub2(C, A2), lac = Math.hypot(ac[0], ac[1]);
            if (lac > 1e-9) {
              var t = dot2(sub2(B2, A2), ac) / (lac * lac);
              var H = [A2[0] + t * ac[0], A2[1] + t * ac[1]];
              var snap3 = x.slice();
              setP(pts[2], [2 * H[0] - C[0], 2 * H[1] - C[1]]);
              var e3 = hardErr();
              var angNew = Math.abs(Math.atan2(cross2(sub2(P(pts[0]), P(pts[1])), sub2(P(pts[2]), P(pts[1]))),
                                                 dot2(sub2(P(pts[0]), P(pts[1])), sub2(P(pts[2]), P(pts[1])))));
              if (e3 > baseErr * 1.5 + 1e-10 || angNew >= Math.abs(ang)) x = snap3;
              else changed = true;
            }
          }
        } else if (g.kind === 'minor_arc') {
          var Pn = g.point, An = g.arc.pts[0], Bn = g.arc.pts[1];
          var circleName = null;
          this.program.givens.forEach(function (gg) {
            if (gg.kind === 'lies_on' && gg.on.type === 'circle') {
              var nm = gg.point.name || gg.point.raw;
              if (nm === An || nm === Bn || nm === Pn) {
                if (!circleName || circleName === gg.on.name) circleName = gg.on.name;
              }
            }
          });
          if (!circleName) continue;
          var O = P(circleName);
          var thA = Math.atan2(P(An)[1] - O[1], P(An)[0] - O[0]);
          var thB = Math.atan2(P(Bn)[1] - O[1], P(Bn)[0] - O[0]);
          var thP = Math.atan2(P(Pn)[1] - O[1], P(Pn)[0] - O[0]);
          var dAB = wrapPi(thB - thA);
          var onMinor = dAB >= 0
            ? (wrapPi(thP - thA) >= -1e-9 && wrapPi(thP - thA) <= dAB + 1e-9)
            : (wrapPi(thP - thA) <= 1e-9 && wrapPi(thP - thA) >= dAB - 1e-9);
          if (!onMinor) {
            var snap4 = x.slice();
            var a4 = P(An), b4 = P(Bn);
            var u4 = sub2(b4, a4), L4 = Math.hypot(u4[0], u4[1]);
            if (L4 > 1e-9) {
              var nx4 = -u4[1] / L4, ny4 = u4[0] / L4;
              var pv = P(Pn);
              var d4 = (pv[0] - a4[0]) * nx4 + (pv[1] - a4[1]) * ny4;
              setP(Pn, [pv[0] - 2 * d4 * nx4, pv[1] - 2 * d4 * ny4]);
              var e4 = hardErr();
              if (e4 > baseErr * 1.5 + 1e-10) x = snap4; else changed = true;
            }
          }
        }
      }
      if (!changed) break;
      passes++;
    }
  };

  /* ---- 主流程 ---- */
  Solver.prototype.run = function () {
    var self = this, p = this.program;
    this.computeScale();
    this.collectPoints();

    p.givens.forEach(function (g) {
      if (g.kind === 'length') self.knownLens[g.obj.pts[0] + g.obj.pts[1]] = g.value;
      // 等式里的长度也纳入种子长度表，例如 AB = AC = 10cm、AB = 10cm
      if (g.kind === 'equality') {
        for (var ki = 0; ki + 1 < g.eqs.length; ki++) {
          var a = g.eqs[ki], b = g.eqs[ki + 1];
          var pick = function (x, y) {
            if (x && x.t === 'len' && x.ref && x.ref.pts && x.ref.pts.length === 2 && y && y.t === 'num' && isFinite(y.v)) {
              self.knownLens[x.ref.pts[0] + x.ref.pts[1]] = y.v;
              self.knownLens[x.ref.pts[1] + x.ref.pts[0]] = y.v;
            }
          };
          pick(a, b); pick(b, a);
        }
      }
    });

    this.buildConstraints();
    this.seed();
    this.addSoftAnchors();

    var solved;
    if (this.coordMode) {
      solved = new Array(2 * this.pts.length + this.radiusVars.length).fill(0);
      this.pts.forEach(function (nm) {
        var i = self.pointIndex[nm];
        var fp = self.fixedPoints[nm];
        solved[2 * i] = fp ? fp[0] / self.scale : self.seedPos[nm][0];
        solved[2 * i + 1] = fp ? fp[1] / self.scale : self.seedPos[nm][1];
      });
      this.radiusVars.forEach(function (nm, j) {
        solved[2 * self.pts.length + j] = 2.0 / self.scale;
      });
      var missing = [];
      this.pts.forEach(function (nm) {
        if (!self.internal[nm] && !(nm in self.fixedPoints) && !DERIVED_RE.test(nm)) missing.push(nm);
      });
      if (missing.length) {
        this.warnings.push('坐标模式：点 ' + missing.join('、') + ' 未给出坐标 A = (x, y)，已用确定性默认位置渲染');
      }
    } else {
      solved = this.lmSolve();
      if (!solved) {
        solved = new Array(2 * this.pts.length + this.radiusVars.length).fill(0);
        this.pts.forEach(function (nm) {
          var i = self.pointIndex[nm];
          solved[2 * i] = self.seedPos[nm][0];
          solved[2 * i + 1] = self.seedPos[nm][1];
        });
      } else {
        this.applyHints(solved);
      }
    }

    this.solved = solved;
    return this.buildModel();
  };

  /* ---- 组装模型 ---- */
  Solver.prototype.pt = function (name) {
    var S = this.scale;
    var i = this.pointIndex[name];
    if (i === undefined) return [0, 0];
    return [this.solved[2 * i] * S, this.solved[2 * i + 1] * S];
  };

  Solver.prototype.circleRadius = function (name) {
    var S = this.scale;
    if (name in this.radiusFixed) return this.radiusFixed[name];
    if (name in this.radiusIndex) return this.solved[2 * this.pts.length + this.radiusIndex[name]] * S;
    return 0;
  };

  Solver.prototype.buildModel = function () {
    var self = this, p = this.program;
    var QUAD_KINDS = ['parallelogram', 'rectangle', 'rhombus', 'square', 'trapezoid', 'right_trapezoid', 'isosceles_trapezoid'];
    var model = {
      mode: p.canvas.mode,
      canvas: p.canvas,
      points: {},
      pointOrder: this.pts.filter(function (nm) { return !self.internal[nm]; }),
      objects: [],
      auxObjects: this.auxSegs.slice(),
      measures: { lengths: {}, angles: {}, areas: {}, perimeters: {}, radius: {} },
      warnings: this.warnings.slice(),
      bbox: null,
      scale: this.scale,
      diagnostics: this.diag || null
    };

    var hidden = {}, offset = {}, draggable = {};
    p.marks.forEach(function (mk) {
      if (mk.kind === 'hide_label') hidden[mk.point] = true;
      if (mk.kind === 'offset_label') offset[mk.point] = [mk.dx, mk.dy];
    });
    p.interactive.draggable.forEach(function (nm) { draggable[nm] = true; });
    this.pts.forEach(function (nm) {
      if (self.internal[nm]) return;
      var c = self.pt(nm);
      model.points[nm] = {
        x: c[0], y: c[1],
        label: nm,
        hidden: !!hidden[nm],
        offset: offset[nm] || null,
        draggable: !!draggable[nm],
        isDerived: DERIVED_RE.test(nm)
      };
    });

    p.defs.forEach(function (d) {
      switch (d.kind) {
        case 'point': break;
        case 'segment': model.objects.push({ kind: 'segment', name: d.name, pts: d.pts, styleKey: d.name }); break;
        case 'line': if (d.pts) model.objects.push({ kind: 'line', name: d.name, pts: d.pts, styleKey: d.name }); break;
        case 'ray': model.objects.push({ kind: 'ray', name: d.name, pts: d.pts, styleKey: d.name }); break;
        case 'angle': if (d.pts) model.objects.push({ kind: 'angle', name: d.name, pts: d.pts, styleKey: d.name }); break;
        case 'vector': break;
        case 'triangle': case 'right_triangle': case 'isosceles_triangle': case 'equilateral_triangle':
          model.objects.push({ kind: 'triangle', name: d.name, pts: d.pts, styleKey: d.name, variant: d.kind }); break;
        case 'parallelogram': case 'rectangle': case 'rhombus': case 'square':
        case 'trapezoid': case 'right_trapezoid': case 'isosceles_trapezoid':
          model.objects.push({ kind: 'quad', name: d.name, pts: d.pts, styleKey: d.name, variant: d.kind }); break;
        case 'regular_polygon': model.objects.push({ kind: 'regular_polygon', name: d.name, pts: d.pts, styleKey: d.name, n: d.pts.length }); break;
        case 'polygon': model.objects.push({ kind: 'polygon', name: d.name, pts: d.pts, styleKey: d.name }); break;
        case 'circle': model.objects.push({ kind: 'circle', name: d.name, center: d.name, styleKey: d.name, r: self.circleRadius(d.name) }); break;
        case 'arc': model.objects.push({ kind: 'arc', name: d.name, pts: d.pts, styleKey: d.name, center: d.opts.center, circle: d._circle }); break;
        case 'sector': model.objects.push({ kind: 'sector', name: d.name, pts: d.pts, styleKey: d.name, circle: d._circle }); break;
        case 'chord': model.objects.push({ kind: 'chord', name: d.name, pts: d.pts, styleKey: d.name }); break;
      }
    });

    var M = model.measures;
    Object.keys(this.segRefs).forEach(function (k) {
      var e = self.segRefs[k];
      var a = self.pt(e[0]), b = self.pt(e[1]);
      M.lengths[e[0] + e[1]] = dist2d(a, b);
    });
    Object.keys(this.angleRefs).forEach(function (k) {
      var t = self.angleRefs[k];
      var A = self.pt(t[0]), B = self.pt(t[1]), C = self.pt(t[2]);
      var u = sub2(A, B), v = sub2(C, B);
      M.angles[t[0] + t[1] + t[2]] = Math.abs(Math.atan2(cross2(u, v), dot2(u, v))) * 180 / Math.PI;
    });
    p.defs.forEach(function (d) {
      var isShape = d.kind === 'triangle' || d.kind === 'right_triangle' || d.kind === 'isosceles_triangle' || d.kind === 'equilateral_triangle' ||
        QUAD_KINDS.indexOf(d.kind) >= 0 || d.kind === 'regular_polygon' || d.kind === 'polygon';
      if (!isShape) return;
      var pts = d.pts.map(function (nm) { return self.pt(nm); });
      var area = 0, per = 0;
      for (var i = 0; i < pts.length; i++) {
        var q = pts[(i + 1) % pts.length];
        area += pts[i][0] * q[1] - q[0] * pts[i][1];
        per += dist2d(pts[i], q);
      }
      M.areas[d.name] = Math.abs(area) / 2;
      M.perimeters[d.name] = per;
    });
    // 退化检测：形状面积接近 0 时给出提示（通常是条件矛盾或欠定导致）
    p.defs.forEach(function (d) {
      var isShape = d.kind === 'triangle' || d.kind === 'right_triangle' || d.kind === 'isosceles_triangle' || d.kind === 'equilateral_triangle' ||
        QUAD_KINDS.indexOf(d.kind) >= 0 || d.kind === 'regular_polygon' || d.kind === 'polygon';
      if (!isShape) return;
      var area = M.areas[d.name];
      if (area !== undefined && area < 1e-4 * self.scale * self.scale) {
        self.warnings.push('图形 ' + d.name + ' 接近退化（面积≈0），请检查已知条件是否矛盾或不完整');
      }
    });
    p.defs.forEach(function (d) {
      if (d.kind === 'sector') {
        var O = self.pt(d.pts[0]), A = self.pt(d.pts[1]), B = self.pt(d.pts[2]);
        var r = dist2d(O, A);
        var th = Math.abs(Math.atan2(cross2(sub2(A, O), sub2(B, O)), dot2(sub2(A, O), sub2(B, O))));
        M.areas[d.name] = 0.5 * r * r * Math.min(th, TAU - th);
      }
    });
    p.defs.forEach(function (d) {
      if (d.kind === 'circle') M.radius[d.name] = self.circleRadius(d.name);
    });

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    this.pts.forEach(function (nm) {
      if (self.internal[nm]) return;
      var c = self.pt(nm);
      minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
    });
    p.defs.forEach(function (d) {
      if (d.kind === 'circle') {
        var c = self.pt(d.name), r = self.circleRadius(d.name);
        minX = Math.min(minX, c[0] - r); maxX = Math.max(maxX, c[0] + r);
        minY = Math.min(minY, c[1] - r); maxY = Math.max(maxY, c[1] + r);
      }
    });
    if (isFinite(minX)) model.bbox = { minX: minX, maxX: maxX, minY: minY, maxY: maxY };
    return model;
  };

  /* ================= 对外接口 ================= */

  NS.solve = function (program, opts) {
    opts = opts || {};
    var attempts = 1;
    if (!opts.fixedPoints || !Object.keys(opts.fixedPoints).length) attempts = 11;
    var best = null;
    for (var attempt = 0; attempt < attempts; attempt++) {
      try {
        var o = {};
        for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
        o.seedKind = attempt;
        var m = new Solver(program, o).run();
        if (!best) best = m;
        if (m.diagnostics && (m.diagnostics.hardErr || 0) < 1e-3) return m;
        if (m.diagnostics && m.diagnostics.hardErr < (best.diagnostics ? best.diagnostics.hardErr : Infinity)) best = m;
      } catch (e) {
        /* 尝试下一种种子 */
      }
    }
    if (best) return best;
    return {
      mode: program.canvas.mode, canvas: program.canvas, points: {}, pointOrder: [],
      objects: [], auxObjects: [], measures: { lengths: {}, angles: {}, areas: {}, perimeters: {}, radius: {} },
      warnings: ['图形求解失败'], bbox: null, scale: 1, diagnostics: null
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);

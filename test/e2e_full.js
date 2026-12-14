'use strict';
/**
 * 全功能端到端测试（真实浏览器 + CDP 鼠标事件模拟用户操作）
 * 运行：node test/e2e_full.js
 * 前置：服务运行在 http://127.0.0.1:8010
 */
const fs = require('fs');
const path = require('path');
const { launch, sleep } = require('./cdp_lib');

const BASE = process.env.GEODSL_BASE || 'http://127.0.0.1:8010';
const SHOTS = path.join(__dirname, 'shots');
if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; failures.push(name + (extra ? ' — ' + extra : '')); console.log('  FAIL', name, extra || ''); }
}
function section(t) { console.log('\n== ' + t); }

(async () => {
  const { cdp, close } = await launch(BASE + '/', { port: 9346 });
  const exceptions = [];
  const netErrors = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails;
    exceptions.push((d.exception && d.exception.description) || d.text);
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') exceptions.push('console.error: ' + p.args.map(a => a.value || a.description || '').join(' '));
  });
  cdp.on('Network.responseReceived', (p) => {
    const u = p.response.url || '';
    if ((u.indexOf('/api/') >= 0 || u.indexOf('/static/') >= 0) && p.response.status >= 400) {
      netErrors.push(p.response.status + ' ' + u);
    }
  });

  async function ev(expr) {
    return await cdp.evaluate(expr);
  }
  async function mouseClickAt(x, y) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async function realClick(selector) {
    const rect = await ev(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!rect || !isFinite(rect.x) || rect.w === 0) throw new Error('元素不可见: ' + selector);
    await mouseClickAt(rect.x, rect.y);
    return rect;
  }
  async function waitFor(expr, timeoutMs, pollMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 15000)) {
      const v = await ev(expr).catch(() => null);
      if (v) return v;
      await sleep(pollMs || 250);
    }
    return null;
  }
  async function toastText() {
    return await ev(`document.querySelector('#toast').textContent`);
  }
  async function setSelect(sel, value) {
    return await ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
  }
  async function typeText(text) {
    await cdp.send('Input.insertText', { text });
  }

  try {
    /* ================= 1. 首屏 ================= */
    section('1. 首屏与筛选控件');
    await waitFor(`document.querySelector('#qTitle') && document.querySelector('#qTitle').textContent !== '—'`, 20000);
    // 知识点目录是异步加载的，等待下拉填充完成（避免测试竞态）
    await waitFor(`document.querySelectorAll('#stageSel option').length >= 2 && document.querySelectorAll('#gradeSel option').length >= 1`, 10000);
    let st = JSON.parse(await ev(`JSON.stringify({
      title: document.querySelector('#qTitle').textContent,
      stageOpts: document.querySelectorAll('#stageSel option').length,
      gradeOpts: document.querySelectorAll('#gradeSel option').length,
      topicOpts: document.querySelectorAll('#topicSel option').length,
      circles: document.querySelectorAll('#svgWrap svg circle').length,
      texts: document.querySelectorAll('#svgWrap svg text').length,
      err: document.querySelector('#errList').innerHTML.indexOf('语法检查通过') >= 0,
      qCount: document.querySelectorAll('#qList li').length,
      setup: window.__geodsErrors || []
    })`));
    ok('默认示例题已加载', st.title === '长方形周长的计算', st.title);
    ok('学段下拉有选项', st.stageOpts === 2, 'opts=' + st.stageOpts);
    ok('年级下拉有选项', st.gradeOpts >= 3, 'opts=' + st.gradeOpts);
    ok('知识点下拉有选项', st.topicOpts >= 1, 'opts=' + st.topicOpts);
    ok('SVG 图形已渲染', st.circles >= 4 && st.texts >= 4, 'circles=' + st.circles + ' texts=' + st.texts);
    ok('语法检查通过', st.err);
    ok('问题列表非空', st.qCount >= 1, 'q=' + st.qCount);
    ok('无启动 JS 错误', st.setup.length === 0, JSON.stringify(st.setup));
    await cdp.screenshot(path.join(SHOTS, '01-home.png'));

    /* ================= 2. 主题切换 ================= */
    section('2. 主题切换');
    const themeBefore = await ev(`document.documentElement.getAttribute('data-theme')`);
    await realClick('#btnTheme');
    await sleep(200);
    let theme = await ev(`document.documentElement.getAttribute('data-theme')`);
    ok('主题切换生效', theme !== themeBefore, themeBefore + '→' + theme);
    await cdp.screenshot(path.join(SHOTS, '02-dark.png'));
    await realClick('#btnTheme');
    await sleep(200);
    theme = await ev(`document.documentElement.getAttribute('data-theme')`);
    ok('主题切回原样', theme === themeBefore, theme);

    /* ================= 3. 示例题弹窗 ================= */
    section('3. 示例题弹窗与加载');
    await realClick('#btnExamples');
    await sleep(300);
    let exSt = JSON.parse(await ev(`JSON.stringify({
      open: document.querySelector('#examplesDialog').open,
      cards: document.querySelectorAll('#examplesList .example-card').length
    })`));
    ok('示例弹窗打开', exSt.open);
    ok('示例题有 3 道', exSt.cards === 3, 'cards=' + exSt.cards);
    await cdp.screenshot(path.join(SHOTS, '03-examples.png'));
    await ev(`document.querySelectorAll('#examplesList .example-card')[1].click()`);
    await sleep(800);
    st = JSON.parse(await ev(`JSON.stringify({
      title: document.querySelector('#qTitle').textContent,
      q: Array.prototype.map.call(document.querySelectorAll('#qList li'), li => li.textContent).join('|'),
      open: document.querySelector('#examplesDialog').open,
      circles: document.querySelectorAll('#svgWrap svg circle').length,
      lines: document.querySelectorAll('#svgWrap svg line').length
    })`));
    ok('点击示例卡片加载第二题', st.title === '等腰三角形高的计算', st.title);
    ok('示例弹窗自动关闭', st.open === false);
    ok('题目内容更新', st.q.indexOf('AD') >= 0 && st.q.indexOf('BE') >= 0, st.q);
    ok('图形重新渲染', st.circles >= 5 && st.lines >= 4, 'c=' + st.circles + ' l=' + st.lines);

    /* ================= 4. Tab 切换 ================= */
    section('4. 三个 Tab 切换');
    await realClick('.tab-btn[data-tab="editor"]');
    await sleep(200);
    ok('进入编辑器面板', await ev(`document.querySelector('#tab-editor').classList.contains('active')`));
    await realClick('.tab-btn[data-tab="explain"]');
    await sleep(200);
    ok('进入讲解面板', await ev(`document.querySelector('#tab-explain').classList.contains('active')`));
    await realClick('.tab-btn[data-tab="question"]');
    await sleep(200);
    ok('回到题目面板', await ev(`document.querySelector('#tab-question').classList.contains('active')`));

    /* ================= 5. AI 讲解（先测讲解，使用示例题2） ================= */
    section('5. AI 讲解流式输出 + 步骤高亮 + 显示答案');
    await realClick('#btnExplain');
    await sleep(500);
    const t0 = Date.now();
    let exDone = null;
    while (Date.now() - t0 < 180000) {
      exDone = JSON.parse(await ev(`JSON.stringify({
        completed: window.GeoApp.state.explain.completed,
        streaming: window.GeoApp.state.explain.streaming,
        steps: document.querySelectorAll('#explainOut .ex-step').length,
        hasFinal: document.querySelector('#explainOut').textContent.indexOf('最终结论') >= 0,
        chips: document.querySelectorAll('#explainOut .hl-chip').length
      })`));
      if (exDone.completed && !exDone.streaming) break;
      await sleep(1000);
    }
    await sleep(600);
    exDone = JSON.parse(await ev(`JSON.stringify({
      completed: window.GeoApp.state.explain.completed,
      steps: document.querySelectorAll('#explainOut .ex-step').length,
      hasIdea: document.querySelector('#explainOut').textContent.indexOf('思路分析') >= 0,
      hasFinal: document.querySelector('#explainOut').textContent.indexOf('最终结论') >= 0,
      chips: document.querySelectorAll('#explainOut .hl-chip').length,
      followupDisabled: document.querySelector('#btnFollowup').disabled,
      finalHidden: (function(){ const f = document.querySelector('#explainOut .ex-final'); return f ? f.style.display === 'none' : null; })()
    })`));
    ok('讲解流式完成', exDone.completed === true);
    ok('含「思路分析」', exDone.hasIdea);
    ok('含「最终结论」', exDone.hasFinal);
    ok('分步解答有步骤', exDone.steps >= 2, 'steps=' + exDone.steps);
    ok('步骤含图形高亮指令', exDone.chips >= 1, 'chips=' + exDone.chips);
    ok('讲解完成后追问可用', exDone.followupDisabled === false);
    ok('最终结论默认隐藏（显示答案）', exDone.finalHidden === true, String(exDone.finalHidden));
    await cdp.screenshot(path.join(SHOTS, '04-explain.png'));

    // 点击步骤 → 图形高亮
    await ev(`document.querySelectorAll('#explainOut .ex-step')[0].click()`);
    await sleep(300);
    ok('点击步骤高亮图形', (await ev(`document.querySelectorAll('#svgWrap svg .hl').length`)) > 0);

    // 显示答案
    await realClick('#btnAnswer');
    await sleep(200);
    ok('显示答案按钮切换最终结论可见', await ev(`(function(){ const f = document.querySelector('#explainOut .ex-final'); return !!f && f.style.display !== 'none'; })()`));
    await realClick('#btnAnswer');

    // 追问
    section('6. 追问');
    await realClick('#followupInput');
    await typeText('为什么 AD 是三角形的高？');
    await sleep(200);
    await realClick('#btnFollowup');
    await sleep(500);
    const t1 = Date.now();
    let fuOk = false;
    while (Date.now() - t1 < 120000) {
      fuOk = await ev(`(function(){
        const a = document.querySelectorAll('#explainOut .fu-a');
        if (!a.length) return false;
        const t = a[a.length - 1].textContent;
        return t.length > 20 && t.indexOf('正在思考') < 0;
      })()`);
      if (fuOk) break;
      await sleep(1000);
    }
    ok('追问得到回答', fuOk);
    await cdp.screenshot(path.join(SHOTS, '05-followup.png'));

    /* ================= 7. 编辑器：输入、实时校验、错误提示、滑块、拖点 ================= */
    section('7. 编辑器实时校验与高级交互');
    await realClick('.tab-btn[data-tab="editor"]');
    await sleep(300);
    ok('编辑器 textarea 存在', await ev(`!!document.querySelector('.ed-input')`));
    const newCode = [
      'META:',
      '  title = "编辑测试：正方形与滑块"',
      '  grade = 8',
      '  type = calc',
      'CANVAS:',
      '  mode = auto',
      '  width = 500',
      '  height = 400',
      '  auto_label = true',
      '  scale_fit = true',
      '  padding = 25',
      'DEF:',
      '  square ABCD',
      'GIVEN:',
      '  AB = t',
      '  AB horizontal',
      '  A is_left_of B',
      '  D is_above line AB',
      'INTERACTIVE:',
      '  draggable = [A, B]',
      '  toggle_aux = true',
      '  realtime_calc = true',
      '  slider t: [1, 8, 0.5] = 4',
      'QUESTION:',
      '  1: find length of AC'
    ].join('\n');
    await ev(`(() => { const ta = document.querySelector('.ed-input'); ta.focus(); ta.value = ${JSON.stringify(newCode)}; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(700);
    st = JSON.parse(await ev(`JSON.stringify({
      errOk: document.querySelector('#errList').innerHTML.indexOf('语法检查通过') >= 0,
      title: document.querySelector('#qTitle').textContent,
      circle: document.querySelectorAll('#svgWrap svg circle').length,
      hasHighlightSpans: document.querySelectorAll('.ed-highlight .tk-kw').length,
      lineNums: document.querySelectorAll('.ed-gutter .ed-ln').length,
      slider: !!document.querySelector('#paramSlider'),
      ac: (function(){ const m = window.GeoApp.state.current.model; if (!m) return 0; const A = m.points.A, C = m.points.C; return Math.hypot(A.x - C.x, A.y - C.y); })(),
      ab: (window.GeoApp.state.current.model && window.GeoApp.state.current.model.measures.lengths.AB) || 0
    })`));
    ok('新代码校验通过', st.errOk);
    ok('编辑后标题更新', st.title === '编辑测试：正方形与滑块', st.title);
    ok('语法高亮生效', st.hasHighlightSpans > 5, 'kw=' + st.hasHighlightSpans);
    ok('行号显示', st.lineNums >= 10, 'lines=' + st.lineNums);
    ok('滑块控件出现', st.slider);
    ok('滑块初始 AB=4 → AC≈5.66', Math.abs(st.ab - 4) < 0.05 && Math.abs(st.ac - 4 * Math.SQRT2) < 0.1, 'AB=' + st.ab + ' AC=' + st.ac);

    // 滑块拖动
    await ev(`(() => { const s = document.querySelector('#paramSlider'); s.value = '2'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(600);
    st = JSON.parse(await ev(`JSON.stringify({
      ac: (function(){ const m = window.GeoApp.state.current.model; const A = m.points.A, C = m.points.C; return Math.hypot(A.x - C.x, A.y - C.y); })(),
      ab: window.GeoApp.state.current.model.measures.lengths.AB,
      label: document.querySelector('#sliderVal').textContent
    })`));
    ok('滑块变化 → 图形实时重算（AB=2 → AC≈2.83）', Math.abs(st.ab - 2) < 0.05 && Math.abs(st.ac - 2 * Math.SQRT2) < 0.1, 'AB=' + st.ab + ' AC=' + st.ac + ' label=' + st.label);

    // 语法错误提示
    await ev(`(() => { const ta = document.querySelector('.ed-input'); ta.value = ta.value + '\\nDEF:\\n  triangle XYZ\\n  bogus_keyword Q';; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(600);
    st = JSON.parse(await ev(`JSON.stringify({
      errOk: document.querySelector('#errList').innerHTML.indexOf('语法检查通过') >= 0,
      errItems: document.querySelectorAll('#errList .err-item').length,
      hasHint: document.querySelector('#errList').innerHTML.indexOf('err-hint') >= 0,
      lineErr: document.querySelectorAll('.ed-highlight .ed-line-err').length
    })`));
    ok('非法代码校验失败', st.errOk === false);
    ok('错误列表展示中文提示', st.errItems >= 1 && st.hasHint, 'items=' + st.errItems);
    ok('错误行高亮', st.lineErr >= 1, 'lines=' + st.lineErr);

    // 恢复合法代码（同时测全角中文输入不崩）
    await ev(`(() => { const ta = document.querySelector('.ed-input'); ta.value = ${JSON.stringify(newCode)}; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(700);
    ok('恢复合法代码后校验通过', await ev(`document.querySelector('#errList').innerHTML.indexOf('语法检查通过') >= 0`));

    // 拖动点（真实鼠标拖动 A 点）
    section('8. 拖拽点 / 测量 / 缩放 / 辅助线');
    const dragInfo = JSON.parse(await ev(`(() => {
      const c = document.querySelector('circle[data-draggable][data-point="A"]');
      if (!c) return JSON.stringify(null);
      const r = c.getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width/2, y: r.top + r.height/2 });
    })()`)) || {};
    let moved = false;
    if (dragInfo.x) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragInfo.x, y: dragInfo.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragInfo.x, y: dragInfo.y, button: 'left', clickCount: 1 });
      await sleep(100);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragInfo.x + 60, y: dragInfo.y + 30, button: 'left' });
      await sleep(200);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragInfo.x + 60, y: dragInfo.y + 30, button: 'left', clickCount: 1 });
      await sleep(500);
      moved = await ev(`(function(){ const p = window.GeoApp.state.current.model.points.A; return Math.abs(p.x) + Math.abs(p.y) > 0.5; })()`);
      ok('拖动 A 点后坐标变化', moved);
      await cdp.screenshot(path.join(SHOTS, '06-dragged.png'));
      // 重置
      await ev(`document.querySelector('#btnReset').click()`);
      await sleep(400);
    } else {
      ok('可拖动点存在', false, 'no draggable circle');
    }

    // 辅助线
    const auxBefore = await ev(`(function(){ const g = document.querySelector('.g-aux'); return !g || g.style.display !== 'none'; })()`);
    await ev(`document.querySelector('#btnAux').click()`);
    await sleep(200);
    const auxAfter = await ev(`(function(){ const g = document.querySelector('.g-aux'); return !!(g && g.style.display !== 'none'); })()`);
    ok('辅助线显示/隐藏切换', auxBefore !== auxAfter, auxBefore + '→' + auxAfter);
    await ev(`document.querySelector('#btnAux').click()`);

    // 缩放
    const vb0 = await ev(`(() => { const vb = document.querySelector('#svgWrap svg').viewBox.baseVal; return [vb.x, vb.y, vb.width].join(','); })()`);
    await ev(`document.querySelector('#btnZoomIn').click()`);
    await sleep(200);
    const vb1 = await ev(`(() => { const vb = document.querySelector('#svgWrap svg').viewBox.baseVal; return [vb.x, vb.y, vb.width].join(','); })()`);
    ok('放大按钮改变视图', vb0 !== vb1);
    await ev(`document.querySelector('#btnFit').click()`);
    await sleep(300);
    const vb2 = await ev(`(() => { const vb = document.querySelector('#svgWrap svg').viewBox.baseVal; return [vb.x, vb.y, vb.width].join(','); })()`);
    ok('适应按钮恢复视图', Math.abs(parseFloat(vb2.split(',')[2]) - parseFloat(vb0.split(',')[2])) < 0.01, vb2);

    // 测量两点距离（真实点击两个点）
    await ev(`document.querySelector('#btnMeasure').click()`);
    await sleep(400);
    const measureRes = await ev(`(() => {
      const c1 = document.querySelector('circle[data-point="A"]').getBoundingClientRect();
      const c2 = document.querySelector('circle[data-point="B"]').getBoundingClientRect();
      return JSON.stringify([
        { x: c1.left + c1.width/2, y: c1.top + c1.height/2 },
        { x: c2.left + c2.width/2, y: c2.top + c2.height/2 }
      ]);
    })()`);
    const mp = JSON.parse(measureRes);
    await mouseClickAt(mp[0].x, mp[0].y);
    await sleep(150);
    await mouseClickAt(mp[1].x, mp[1].y);
    await sleep(300);
    const measureToast = await toastText();
    ok('测量两点显示距离', /距离/.test(measureToast), measureToast);
    await ev(`document.querySelector('#btnMeasure').click()`);
    await sleep(200);

    // 保存手动题目到历史
    section('9. 保存到历史 / 历史抽屉 / 收藏');
    await ev(`document.querySelector('#btnSaveManual').click()`);
    await sleep(800);
    ok('保存手动题目成功', /已保存/.test(await toastText()), await toastText());

    await realClick('#btnHistory');
    await sleep(700);
    let hist = JSON.parse(await ev(`JSON.stringify({
      open: document.querySelector('#historyDrawer').classList.contains('open'),
      items: document.querySelectorAll('#historyList .history-item').length
    })`));
    ok('历史抽屉打开', hist.open);
    ok('历史列表非空', hist.items >= 1, 'items=' + hist.items);
    await cdp.screenshot(path.join(SHOTS, '07-history.png'));

    // 收藏第一条
    const favIconBefore = await ev(`document.querySelector('#historyList .hi-fav').textContent`);
    await ev(`document.querySelector('#historyList .hi-fav').click()`);
    await sleep(600);
    const favIconAfter = await ev(`document.querySelector('#historyList .hi-fav').textContent`);
    ok('历史收藏切换生效', favIconBefore !== favIconAfter, favIconBefore + '→' + favIconAfter);

    // 只看收藏筛选
    await ev(`document.querySelector('#historyFavFilter').click()`);
    await sleep(600);
    const favOnlyCount = await ev(`document.querySelectorAll('#historyList .history-item').length`);
    ok('只看收藏筛选生效', favOnlyCount >= 1, 'fav=' + favOnlyCount);
    await ev(`document.querySelector('#historyFavFilter').click()`);
    await sleep(500);

    // 打开一条历史
    const firstTitle = await ev(`document.querySelector('#historyList .hi-title').textContent`);
    await ev(`document.querySelector('#historyList .hi-load').click()`);
    await sleep(800);
    st = JSON.parse(await ev(`JSON.stringify({
      title: document.querySelector('#qTitle').textContent,
      open: document.querySelector('#historyDrawer').classList.contains('open')
    })`));
    ok('点击历史记录加载题目', st.title === firstTitle, st.title + ' vs ' + firstTitle);
    ok('加载后抽屉关闭', st.open === false);

    // 删除一条（mock confirm）
    await realClick('#btnHistory');
    await sleep(600);
    const beforeDel = await ev(`document.querySelectorAll('#historyList .history-item').length`);
    await ev(`window.confirm = () => true; document.querySelector('#historyList .hi-del').click()`);
    await sleep(800);
    const afterDel = await ev(`document.querySelectorAll('#historyList .history-item').length`);
    ok('删除历史记录', afterDel === beforeDel - 1, beforeDel + '→' + afterDel);
    await ev(`document.querySelector('#historyClose').click()`);
    await sleep(300);

    /* ================= 10. AI 出题 ================= */
    section('10. AI 出题（筛选 + 生成）');
    await sleep(500);
    await setSelect('#stageSel', 'junior');
    await sleep(200);
    await setSelect('#gradeSel', '8');
    await sleep(200);
    const topicVal = await ev(`(function(){ const s = document.querySelector('#topicSel'); return s.options.length ? s.options[0].value : ''; })()`);
    await setSelect('#topicSel', topicVal);
    await ev(`document.querySelector('#diffSeg button[data-diff="hard"]').click()`);
    await ev(`document.querySelector('#qtypeSeg button[data-qtype="proof"]').click()`);
    await sleep(200);
    const prevTitle = await ev(`document.querySelector('#qTitle').textContent`);
    await realClick('#btnGenerate');
    await sleep(1000);
    const genBtnState = await ev(`(function(){ const b = document.querySelector('#btnGenerate'); return b.disabled; })()`);
    ok('出题中按钮禁用', genBtnState === true);
    const t2 = Date.now();
    let genDone = null;
    while (Date.now() - t2 < 150000) {
      genDone = JSON.parse(await ev(`JSON.stringify({
        title: document.querySelector('#qTitle').textContent,
        id: window.GeoApp.state.current.record && window.GeoApp.state.current.record.id,
        src: window.GeoApp.state.current.record && window.GeoApp.state.current.record.source,
        disabled: document.querySelector('#btnGenerate').disabled
      })`));
      if (genDone.id && genDone.src === 'ai' && genDone.title !== prevTitle && !genDone.disabled) break;
      await sleep(1000);
    }
    ok('AI 出题成功（真实接口）', !!genDone && genDone.src === 'ai' && genDone.title !== prevTitle, JSON.stringify(genDone));
    await sleep(800);
    st = JSON.parse(await ev(`JSON.stringify({
      qCount: document.querySelectorAll('#qList li').length,
      circles: document.querySelectorAll('#svgWrap svg circle').length,
      texts: document.querySelectorAll('#svgWrap svg text').length,
      errOk: document.querySelector('#errList').innerHTML.indexOf('语法检查通过') >= 0,
      errors: document.querySelectorAll('#errList .err-item').length
    })`));
    ok('AI 生成题目已渲染图形', st.circles >= 3, 'circles=' + st.circles);
    ok('AI 生成题目问题列表非空', st.qCount >= 1, 'q=' + st.qCount);
    ok('AI 生成 GeoDSL 解析通过', st.errOk, 'errItems=' + st.errors);
    await cdp.screenshot(path.join(SHOTS, '08-generated.png'));

    // 收藏当前题目
    const favBefore = await ev(`document.querySelector('#btnFav').textContent`);
    await ev(`document.querySelector('#btnFav').click()`);
    await sleep(700);
    const favAfter = await ev(`document.querySelector('#btnFav').textContent`);
    ok('当前题目收藏切换', favBefore !== favAfter, favBefore + '→' + favAfter);

    // 讲解新题目（再测一次主流程的稳定性）
    section('11. 对 AI 新题讲解 + 复制/其他按钮');
    await ev(`document.querySelector('#btnExplain').click()`);
    await sleep(400);
    const t3 = Date.now();
    let ex2 = null;
    while (Date.now() - t3 < 180000) {
      ex2 = JSON.parse(await ev(`JSON.stringify({
        completed: window.GeoApp.state.explain.completed,
        streaming: window.GeoApp.state.explain.streaming,
        hasFinal: document.querySelector('#explainOut').textContent.indexOf('最终结论') >= 0
      })`));
      if (ex2.completed && !ex2.streaming) break;
      await sleep(1000);
    }
    ok('AI 新题讲解完成', ex2.completed === true && ex2.hasFinal === true, JSON.stringify(ex2));

    // 复制按钮
    await ev(`document.querySelector('#btnCopy').click()`);
    await sleep(500);
    ok('复制按钮弹提示', /复制/.test(await toastText()), await toastText());

    // 讲解 tab 空状态开始按钮（先回题目，再进讲解）
    await ev(`document.querySelector('#btnEdit').click()`);
    await sleep(200);
    ok('「编辑代码」按钮切换 tab', await ev(`document.querySelector('#tab-editor').classList.contains('active')`));

    /* ================= 12. 移动端布局 ================= */
    section('12. 移动端响应式布局');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(600);
    let layout = JSON.parse(await ev(`JSON.stringify({
      figTop: document.querySelector('.figure-pane').getBoundingClientRect().top,
      contentTop: document.querySelector('.content-pane').getBoundingClientRect().top,
      figW: document.querySelector('.figure-pane').getBoundingClientRect().width,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    })`));
    ok('移动端上下布局（图形在上）', layout.figTop < layout.contentTop, JSON.stringify(layout));
    ok('移动端无横向溢出', layout.overflowX === false, 'overflowX=' + layout.overflowX);
    await cdp.screenshot(path.join(SHOTS, '09-mobile.png'));
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await sleep(400);

    /* ================= 13. 收尾检查 ================= */
    section('13. 运行期错误检查');
    ok('全程无未捕获 JS 异常', exceptions.length === 0, exceptions.join(' | '));
    ok('全程无 4xx/5xx 请求', netErrors.length === 0, netErrors.join(' | '));
    const runtimeErrs = await ev(`JSON.stringify(window.__geodsErrors || [])`);
    ok('window.__geodsErrors 为空', runtimeErrs === '[]', runtimeErrs);

  } catch (e) {
    fail++;
    failures.push('脚本异常: ' + e.message);
    console.log('  FAIL 脚本异常:', e.message, e.stack ? e.stack.split('\n')[1] : '');
    try { await cdp.screenshot(path.join(SHOTS, 'error.png')); } catch (e2) { /* */ }
  } finally {
    console.log('\n==================================');
    console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
    if (failures.length) {
      console.log('失败项:');
      failures.forEach(f => console.log('  - ' + f));
    }
    close();
    process.exit(fail ? 1 : 0);
  }
})();

'use strict';
const { launch, sleep } = require('./cdp_lib');
(async () => {
  const { cdp, close } = await launch('http://127.0.0.1:8010/', { port: 9355 });
  const exc = [];
  cdp.on('Runtime.exceptionThrown', p => exc.push((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text));
  cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') exc.push(p.args.map(a => a.value || a.description).join(' ')); });
  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:8010/' });
  await sleep(2500);
  const before = await cdp.evaluate(`JSON.stringify({
    stage: document.querySelector('#stageSel').value,
    grade: document.querySelector('#gradeSel').value,
    topic: document.querySelector('#topicSel').value,
    opts: document.querySelectorAll('#stageSel option').length,
    title: document.querySelector('#qTitle').textContent
  })`);
  console.log('BEFORE:', before);
  await cdp.evaluate(`document.querySelector('#btnExamples').click()`);
  await sleep(300);
  await cdp.evaluate(`document.querySelectorAll('#examplesList .example-card')[1].click()`);
  await sleep(900);
  const after = await cdp.evaluate(`JSON.stringify({
    stage: document.querySelector('#stageSel').value,
    grade: document.querySelector('#gradeSel').value,
    topicLabel: (document.querySelector('#topicSel').selectedOptions[0] || {}).textContent || '',
    title: document.querySelector('#qTitle').textContent,
    circles: document.querySelectorAll('#svgWrap svg circle').length,
    errs: (window.__geodsErrors || []).length,
    hint: document.querySelector('#figureHint').style.display
  })`);
  console.log('AFTER example2:', after);
  console.log('EXCEPTIONS:', JSON.stringify(exc));
  close();
  process.exit(0);
})();

'use strict';
/**
 * 极简 CDP 客户端（零依赖，用 Node 24 内置 WebSocket / fetch）
 * 启动无头 Edge → 连接 DevTools Protocol → 提供 evaluate / click / screenshot。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// 浏览器可执行文件路径：优先读环境变量 EDGE_PATH，其次按平台探测常见安装位置
function findEdge() {
  if (process.env.EDGE_PATH && fs.existsSync(process.env.EDGE_PATH)) return process.env.EDGE_PATH;
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
          'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env['ProgramFiles'] || 'C:\\Program Files',
          'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      ]
    : [
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/microsoft-edge',
        '/usr/bin/google-chrome',
      ];
  return candidates.find(p => fs.existsSync(p)) || candidates[0];
}

const EDGE = findEdge();

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = {};
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message + ' ' + (msg.error.data || '')));
        else resolve(msg.result);
      } else if (msg.method) {
        (this.handlers[msg.method] || []).forEach(fn => fn(msg.params));
      }
    });
  }
  on(method, fn) { (this.handlers[method] = this.handlers[method] || []).push(fn); }
  send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async evaluate(expression, opts) {
    const r = await this.send('Runtime.evaluate', Object.assign({
      expression, awaitPromise: true, returnByValue: true, userGesture: true
    }, opts || {}));
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('evaluate failed: ' + (d.exception && d.exception.description || d.text));
    }
    return r.result ? r.result.value : undefined;
  }
  async waitFor(expression, timeoutMs, pollMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 15000)) {
      const v = await this.evaluate(expression).catch(() => null);
      if (v) return v;
      await sleep(pollMs || 300);
    }
    return null;
  }
  async screenshot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }
  close() { try { this.ws.close(); } catch (e) { /* */ } }
}

/**
 * 启动 Edge 无头模式并连接页面。
 * @returns {Promise<{cdp: CDP, proc: ChildProcess, close: Function}>}
 */
async function launch(url, opts) {
  opts = opts || {};
  const port = opts.port || 9345;
  const profileDir = opts.profileDir || path.join(process.cwd(), '.edge-profile');
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-sandbox',
    '--disable-crash-reporter', '--disable-breakpad',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    '--window-size=1440,1000',
    '--force-device-scale-factor=1',
    'about:blank'
  ];
  const proc = spawn(EDGE, args, { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/json/version');
      version = await r.json();
      break;
    } catch (e) { /* retry */ }
  }
  if (!version) throw new Error('Edge 未启动（DevTools 端口不可达）');
  // 新建标签页
  let target = null;
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent(url), { method: 'PUT' });
    target = await r.json();
  } catch (e) {
    // 老版本需要 GET
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent(url));
      target = await r.json();
    } catch (e2) { /* */ }
  }
  if (!target || !target.webSocketDebuggerUrl) {
    const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const page = list.find(t => t.type === 'page');
    if (page) target = page;
  }
  if (!target || !target.webSocketDebuggerUrl) throw new Error('无法创建页面目标');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')));
  });
  const cdp = new CDP(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  try { await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }); } catch (e) { /* */ }
  if (!target.url || target.url === 'about:blank') {
    await cdp.send('Page.navigate', { url: url });
  }
  return {
    cdp, proc,
    close: () => {
      cdp.close();
      try { proc.kill(); } catch (e) { /* */ }
    }
  };
}

module.exports = { launch, sleep, EDGE };

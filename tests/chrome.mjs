// A Chrome of its own for a check: started without a window, driven over its debugging port, and gone with its settings at the end.
// It needs Node 22 and Chrome (or CHROME, the path of a browser like it); without one the process ends with exit code 2.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const wait = ms => new Promise(r => setTimeout(r, ms));
// What every script in the page may use: M(name), one of the page's own modules, W(ms), until(condition) and press(text of a button).
const IN_PAGE = `
  const src = document.querySelector('script[type=module]').src, M = n => import(src.replace('main.js', n + '.js')), W = ms => new Promise(r => setTimeout(r, ms));
  const until = async (f, s = 60) => { for (let k = 0; k < s * 20; k++) { if (f()) return; await W(50); } throw new Error('waited in vain for ' + f); };
  const press = t => { const b = [...document.querySelectorAll('button')].find(x => x.offsetParent && x.textContent.trim() === t); if (!b) throw new Error('no button ' + t); b.click(); };`;

// gpu: draw on the graphics card, else in software. bars: show scrollbars as a user on Windows has them. more: code put before every script. Returns {send(method, params), run(script): its value,
// on(method, f): called with every such event, errors: Set, stop(code)}.
export async function openChrome({ gpu = false, bars = false, more = '' } = {}) {
  const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
  if (!chrome) { console.error('no Chrome: set CHROME to its path'); process.exit(2); }
  const dir = mkdtempSync(join(tmpdir(), 'rtv_chrome_')), draw = gpu ? (process.platform === 'win32' ? ['--use-angle=d3d11'] : []) : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', ...(bars ? [] : ['--hide-scrollbars']), ...draw, '--ignore-gpu-blocklist', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const stop = code => { browser.kill(); setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold a file a little longer */ } process.exit(code); }, 500); };
  const port = await new Promise((yes, no) => { let said = ''; browser.stderr.on('data', d => { said += d; const m = said.match(/127\.0\.0\.1:(\d+)/); if (m) yes(m[1]); }); setTimeout(() => no(new Error('Chrome did not start: ' + said.slice(-300))), 20000); }).catch(e => { console.error(String(e)); stop(2); });
  if (!port) await new Promise(() => {});                          // stop() ends the process
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'), ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
  let id = 0; const open = new Map(), errors = new Set(), heard = new Map();
  const send = (method, params = {}) => new Promise((yes, no) => { open.set(++id, m => m.error ? no(new Error(`${method}: ${m.error.message}`)) : yes(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { open.get(m.id)(m); open.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') errors.add((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
    else if (heard.has(m.method)) heard.get(m.method)(m.params);
  };
  const run = async body => { const r = await send('Runtime.evaluate', { expression: `(async () => { ${IN_PAGE} ${more} ${body} })()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 400)); return r.result.value; };
  for (const d of ['Page', 'Runtime', 'Network']) await send(d + '.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true }); await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  return { send, run, on: (method, f) => heard.set(method, f), errors, stop };
}

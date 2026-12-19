// Run from the repository root. Uses a disposable Edge profile, never your real inventory.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const port = 4191, debugPort = 9229;
const profile = await mkdtemp(join(tmpdir(), 'yarnvault-test-'));
const server = spawn(process.execPath, ['tools/serve.mjs'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`http://localhost:${port}/tests/yarnvault-store.html`)).ok) break; } catch {}
  await delay(100);
}
const browser = spawn(process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
  '--headless', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`,
  `--remote-debugging-port=${debugPort}`, `http://localhost:${port}/tests/yarnvault-store.html`,
], { stdio: 'ignore' });
try {
  let tabs;
  for (let i = 0; i < 50; i++) {
    try { tabs = await (await fetch(`http://localhost:${debugPort}/json`)).json(); if (tabs.length) break; } catch {}
    await delay(200);
  }
  if (!tabs?.length) throw new Error('Could not connect to Edge');
  const tab = tabs.find(entry => entry.type === 'page' && entry.url.includes('/tests/yarnvault-store.html')) || tabs.find(entry => entry.type === 'page');
  if (!tab) throw new Error(`No page found: ${JSON.stringify(tabs)}`);
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const evaluate = expression => new Promise((resolve, reject) => {
    const requestId = ++id;
    const listener = event => {
      const response = JSON.parse(event.data);
      if (response.id !== requestId) return;
      socket.removeEventListener('message', listener);
      if (response.error) reject(new Error(response.error.message));
      else if (response.result.exceptionDetails) reject(new Error(JSON.stringify(response.result.exceptionDetails)));
      else resolve(response.result.result.value);
    };
    socket.addEventListener('message', listener);
    socket.send(JSON.stringify({ id: requestId, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
  let state;
  for (let i = 0; i < 100; i++) {
    state = await evaluate("({status: document.documentElement?.dataset.testResult, output: document.querySelector('#output')?.textContent})");
    if (state?.status) break;
    await delay(100);
  }
  console.log(state?.output || 'No test output');
  if (state?.status !== 'pass') process.exitCode = 1;
  socket.close();
} finally {
  browser.kill(); server.kill();
  await delay(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

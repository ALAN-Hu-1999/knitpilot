// Allowlisted public shell only; inventory and original photos stay in the browser.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const allowed = new Map(Object.entries({
  '/': ['yarnvault.html', 'text/html; charset=utf-8'],
  '/yarnvault.html': ['yarnvault.html', 'text/html; charset=utf-8'],
  '/yarnvault.webmanifest': ['yarnvault.webmanifest', 'application/manifest+json'],
  '/yarnvault-sw.js': ['yarnvault-sw.js', 'text/javascript; charset=utf-8'],
  '/css/yarnvault.css': ['css/yarnvault.css', 'text/css; charset=utf-8'],
  '/js/yarnvault-ui.js': ['js/yarnvault-ui.js', 'text/javascript; charset=utf-8'],
  '/js/yarnvault-store.js': ['js/yarnvault-store.js', 'text/javascript; charset=utf-8'],
  '/js/yarnvault-recovery.js': ['js/yarnvault-recovery.js', 'text/javascript; charset=utf-8'],
  '/js/yarn-intake.js': ['js/yarn-intake.js', 'text/javascript; charset=utf-8'],
  '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
  '/icons/icon-512.png': ['icons/icon-512.png', 'image/png'],
  '/icons/apple-touch-icon.png': ['icons/apple-touch-icon.png', 'image/png'],
  '/yarnvault-local-ca.cer': ['knitpilot-local-ca.cer', 'application/x-x509-ca-cert'],
}));
createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const entry = allowed.get(pathname);
  if (!entry || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404); res.end('Not found'); return; }
  try {
    const data = await readFile(join(root, entry[0]));
    res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Service-Worker-Allowed': '/' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(Number(process.env.YARNVAULT_PORT || 4188), '127.0.0.1', () => console.log('YarnVault allowlisted server started'));

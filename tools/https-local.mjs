// LAN HTTPS proxy. Certificate private keys live outside the served directory.
import https from 'node:https';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const certDir = join(process.env.LOCALAPPDATA, 'KnitPilot', 'tls');
https.createServer({
  key: readFileSync(join(certDir, 'server.key')),
  cert: readFileSync(join(certDir, 'server.crt')),
}, (req, res) => {
  const upstream = http.request({ hostname: '127.0.0.1', port: 4173, path: req.url, method: req.method, headers: req.headers }, response => {
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => { res.writeHead(502); res.end('KnitPilot server unavailable'); });
  req.pipe(upstream);
}).listen(4443, '0.0.0.0', () => console.log('KnitPilot HTTPS listening on port 4443'));

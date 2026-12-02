// Tiny local server for trying the app on your own computer: `node dev-server.js`.
// It serves the static files and runs the functions in /api the way Vercel does.
const http = require('http');
const fs = require('fs');
const path = require('path');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PORT = process.env.PORT || 3000;

http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname.startsWith('/api/')) {
    const file = path.join(__dirname, 'api', path.basename(pathname) + '.js');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { req.body = raw ? JSON.parse(raw) : {}; } catch (e) { req.body = {}; }
      res.status = (code) => { res.statusCode = code; return res; };
      res.json = (obj) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
      Promise.resolve(require(file)(req, res)).catch(() => { res.statusCode = 500; res.end('Error'); });
    });
    return;
  }
  // Addresses without a file extension (like /2026-doggos) all show the app, as on Vercel.
  const wanted = pathname === '/' || !path.extname(pathname) ? 'index.html' : path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const file = path.join(__dirname, wanted);
  if (!file.startsWith(__dirname) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log('Secret Santa running at http://localhost:' + PORT));

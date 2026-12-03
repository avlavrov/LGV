// A tiny stand-in for an LGV server, for testing server mode (no dependencies, local only).
// Run: node tools/test-server.js [port]   (after node tools/build.js). Used by tools/test-server-mode.py.
//   /viewer/        dist/LGV.html with an lgv-host block (server mode)
//   /bad/           dist/LGV.html with a broken lgv-host block (must fall back to the normal mode)
//   /plain/         dist/LGV.html as it is (normal mode)
//   /d/<token>/<sample>/<file>   the demo BAM and index, with Range; 401 without the session cookie or
//                   with a token other than tok123
//   /ref/demo/demo.fa(.fai)      the demo reference, also only with the cookie
//   /pub/<file>     the same demo files without any check (read from another origin in the test)
//   /catalog, /login, /open      plain pages
//   /__log          every request seen: path, whether it carried the cookie, its Origin header
// The same files are also served with CORS (for the "other origin" check: the page on 127.0.0.1
// reading localhost, which must get no cookie).
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const R = p => path.join(__dirname, '..', p);
const PORT = +process.argv[2] || 8765;
const COOKIE = 'lgv_session=s3cr3t';
const HOST_BLOCK = JSON.stringify({
  references: [{ id: 'demo38', label: 'Demo reference', fa: '/ref/demo/demo.fa', fai: '/ref/demo/demo.fa.fai' }],
  dataPaths: ['/d/', '/ref/'], geneBase: '/genes/', catalogUrl: '/catalog', linkTemplate: '/open?sample={sample}&locus={locus}&ref={ref}', updateCheck: false,
});
const FILES = { 'demo.bam': 'demo/demo.bam', 'demo.bam.bai': 'demo/demo.bam.bai', 'demo.fa': 'demo/demo.fa', 'demo.fa.fai': 'demo/demo.fa.fai' };
const log = [];
// the block goes right after <body>, before LGV's scripts (which read it as they start)
const page = block => {
  const h = fs.readFileSync(R('dist/LGV.html'), 'utf8');
  return block === null ? h : h.replace('<body>\n', () => '<body>\n<script type="application/json" id="lgv-host">' + block.replace(/</g, '\\u003c') + '</script>\n');
};
function sendFile(req, res, file) {
  const buf = fs.readFileSync(R(file)), m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const hdr = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  if (!m) { res.writeHead(200, Object.assign(hdr, { 'Content-Length': buf.length })); res.end(buf); return; }
  const a = +m[1], b = Math.min(buf.length - 1, m[2] ? +m[2] : buf.length - 1);
  if (a >= buf.length) { res.writeHead(416, { 'Content-Range': 'bytes */' + buf.length }); res.end(); return; }
  res.writeHead(206, Object.assign(hdr, { 'Content-Range': `bytes ${a}-${b}/${buf.length}`, 'Content-Length': b - a + 1 }));
  res.end(buf.subarray(a, b + 1));
}
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), cookie = (req.headers.cookie || '').split(/;\s*/).includes(COOKIE);
  if (u.pathname !== '/__log') log.push({ path: u.pathname + u.search, cookie, origin: req.headers.origin || '' });
  // CORS for reads from another origin (credentials are never allowed: the page must not send any)
  if (req.headers.origin) { res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length'); }
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Headers': 'Range, Authorization', 'Access-Control-Allow-Methods': 'GET' }); res.end(); return; }
  const html = body => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  if (u.pathname === '/__log') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(log)); return; }
  if (u.pathname === '/__clear') { log.length = 0; res.end('ok'); return; }
  if (u.pathname === '/viewer/') return html(page(HOST_BLOCK));
  if (u.pathname === '/bad/') return html(page('{"references": ['));
  if (u.pathname === '/plain/') return html(page(null));
  if (u.pathname === '/catalog' || u.pathname === '/login' || u.pathname === '/open') return html('<!doctype html><title>' + u.pathname.slice(1) + '</title><p>' + u.pathname.slice(1));
  let m = /^\/d\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(u.pathname);
  if (m && FILES[m[3]]) { if (!cookie || m[1] !== 'tok123') { res.writeHead(401); res.end('sign in'); return; } return sendFile(req, res, FILES[m[3]]); }
  m = /^\/ref\/demo\/([^/]+)$/.exec(u.pathname);
  if (m && FILES[m[1]]) { if (!cookie) { res.writeHead(401); res.end('sign in'); return; } return sendFile(req, res, FILES[m[1]]); }
  m = /^\/pub\/([^/]+)$/.exec(u.pathname);
  if (m && FILES[m[1]]) return sendFile(req, res, FILES[m[1]]);
  res.writeHead(404); res.end('not found');
}).listen(PORT, '127.0.0.1', () => console.log('test server on http://127.0.0.1:' + PORT));

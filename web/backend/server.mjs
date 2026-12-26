#!/usr/bin/env node
// OpenLR2 Web lightweight backend.
//
// Serves the static site (web/site) and provides an allowlisted/validated HTTP
// streaming proxy for resources that do not send CORS headers:
//   - Internet Archive (LR2 Beta 3 asset ZIP)
//   - GingerRush package lookup API (gingerrush.com)
//   - Pixeldrain package downloads (pixeldrain.net / pixeldrain.com)
//   - Difficulty table URLs (HTML / header.json / data.json)
//
// The backend never runs gameplay; the game is the original OpenLR2 engine
// compiled to WebAssembly in the browser. Only Node.js built-in modules are
// used (Node 18+).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(__dirname, '..', 'site');
const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_REDIRECTS = 5;
const USER_AGENT = 'OpenLR2-Web/1.0 (+lightweight download proxy)';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
};

function isPrivateIpv4(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (!m) return true;
  const a = +m[1], b = +m[2];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (+m[3] === 0 || +m[3] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && +m[3] === 100) return true;
  if (a === 203 && b === 0 && +m[3] === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  const s = ip.toLowerCase();
  if (s === '::' || s === '::1') return true;
  if (s.startsWith('::ffff:')) {
    const v4 = s.slice(7);
    if (net.isIPv4(v4)) return isPrivateIpv4(v4);
  }
  if (s.startsWith('fc') || s.startsWith('fd')) return true; // unique local
  if (s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true; // link local
  if (s.startsWith('ff')) return true; // multicast
  return false;
}

async function validateTargetUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch (e) {
    throw Object.assign(new Error('Invalid URL'), { status: 400 });
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw Object.assign(new Error('Only http and https URLs are allowed'), { status: 400 });
  }
  const host = u.hostname;
  if (!host) throw Object.assign(new Error('URL has no host'), { status: 400 });
  // Block obvious local names before DNS resolution.
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    throw Object.assign(new Error('Local network hosts are not allowed'), { status: 403 });
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw Object.assign(new Error('Private network addresses are not allowed'), { status: 403 });
    return u;
  }
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true, verbatim: true });
  } catch (e) {
    throw Object.assign(new Error('DNS lookup failed for ' + host), { status: 502 });
  }
  if (!addrs || addrs.length === 0) throw Object.assign(new Error('No DNS records for ' + host), { status: 502 });
  for (const a of addrs) {
    if (isPrivateIp(a.address)) {
      throw Object.assign(new Error('Host ' + host + ' resolves to a private address'), { status: 403 });
    }
  }
  return u;
}

function copyResponseHeaders(upstream, res, finalUrl) {
  const status = upstream.statusCode || 502;
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'X-OpenLR2-Final-Url': finalUrl,
  };
  if (upstream.headers['content-type']) headers['Content-Type'] = upstream.headers['content-type'];
  if (upstream.headers['content-length']) {
    headers['Content-Length'] = upstream.headers['content-length'];
    headers['X-Content-Length'] = upstream.headers['content-length'];
  }
  return { status, headers };
}

function streamProxy(targetUrl, req, res, redirectsLeft = MAX_REDIRECTS) {
  let u;
  validateTargetUrl(targetUrl).then((validated) => {
    u = validated;
    const lib = u.protocol === 'https:' ? https : http;
    const options = {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': '*/*',
        'Accept-Encoding': 'identity',
      },
    };
    if (req.headers.range) options.headers.Range = req.headers.range;
    const upstreamReq = lib.request(u, options, (upstream) => {
      const status = upstream.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status) && upstream.headers.location) {
        upstream.resume();
        if (redirectsLeft <= 0) {
          res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: 'Too many redirects' }));
          return;
        }
        let nextUrl;
        try {
          nextUrl = new URL(upstream.headers.location, u).href;
        } catch (e) {
          res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: 'Invalid redirect URL' }));
          return;
        }
        // Re-validate the redirect target (SSRF protection).
        validateTargetUrl(nextUrl).then(function () {
          streamProxy(nextUrl, req, res, redirectsLeft - 1);
        }).catch(function (e) {
          res.writeHead(e.status || 403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: e.message }));
        });
        return;
      }
      const { status: outStatus, headers } = copyResponseHeaders(upstream, res, u.href);
      res.writeHead(outStatus, headers);
      upstream.on('error', function () {
        try { res.destroy(); } catch (e) {}
      });
      upstream.pipe(res);
    });
    upstreamReq.on('error', function (e) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: 'Upstream request failed: ' + e.message }));
      } else {
        try { res.destroy(); } catch (e2) {}
      }
    });
    upstreamReq.setTimeout(120000, function () {
      upstreamReq.destroy(new Error('Upstream timeout'));
    });
    req.on('close', function () {
      try { upstreamReq.destroy(); } catch (e) {}
    });
    upstreamReq.end();
  }).catch((e) => {
    res.writeHead(e.status || 400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ error: e.message }));
  });
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method Not Allowed');
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(SITE_ROOT, '.' + rel);
  if (full !== SITE_ROOT && !full.startsWith(SITE_ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  let st;
  try {
    st = await fsp.stat(full);
    if (st.isDirectory()) {
      const idx = path.join(full, 'index.html');
      st = await fsp.stat(idx);
      return sendFile(req, res, idx, st);
    }
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  return sendFile(req, res, full, st);
}

function sendFile(req, res, full, st) {
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(full);
  stream.on('error', function () {
    try { res.destroy(); } catch (e) {}
  });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  let u;
  try {
    u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    });
    res.end();
    return;
  }
  if (u.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ openlr2Proxy: true, version: 1 }));
    return;
  }
  if (u.pathname === '/api/proxy') {
    const target = u.searchParams.get('url');
    if (!target) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing url parameter' }));
      return;
    }
    streamProxy(target, req, res);
    return;
  }
  await serveStatic(req, res, u.pathname);
});

server.listen(PORT, HOST, () => {
  console.log('[openlr2-web] static site: ' + SITE_ROOT);
  console.log('[openlr2-web] listening on http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + '/');
});

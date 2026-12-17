// Login gateway for the Docker stack. It is the only thing listening on the network:
// the viewer (wrangler) is bound to 127.0.0.1 and every request and WebSocket is
// checked for a session before it is passed on.
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';

const env = process.env;
const PORT = 3002, UPSTREAM = 8787, COOKIE = '__Host-glance';
const SESSION_MS = 7 * 24 * 3600_000, WINDOW_MS = 15 * 60_000, MAX_FAILS = 5;
const hash = (text) => createHash('sha256').update(String(text)).digest();

const users = new Map();
for (const n of [1, 2]) {
  const name = (env[`USER${n}_NAME`] || '').trim().toLowerCase();
  const password = env[`USER${n}_PASSWORD`] || '';
  if (!name || password.length < 12) {
    console.error(`Set USER${n}_NAME and USER${n}_PASSWORD (at least 12 characters).`);
    process.exit(1);
  }
  users.set(name, hash(password));
}
if (users.size !== 2) {
  console.error('USER1_NAME and USER2_NAME must be different.');
  process.exit(1);
}

// Self-signed certificate, created once. Replace these two files to use your own.
const dir = '/data/tls', key = `${dir}/key.pem`, cert = `${dir}/cert.pem`;
if (!existsSync(key) || !existsSync(cert)) {
  mkdirSync(dir, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825',
    '-subj', '/CN=glance', '-keyout', key, '-out', cert], { stdio: 'ignore' });
}

// The login passwords are not passed on to the viewer.
const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !/^USER\d_/.test(k)));
const viewer = spawn('../node_modules/.bin/wrangler', ['dev', '--ip', '127.0.0.1', '--port', String(UPSTREAM),
  '--local-protocol', 'https', '--persist-to', '/data', '--show-interactive-dev-session=false',
  // The pinned Wrangler cannot run the newer date in wrangler.jsonc. Remove when upgrading it.
  '--compatibility-date', '2026-10-26'], { stdio: 'inherit', env: childEnv });
viewer.on('exit', (code) => process.exit(code || 1));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { viewer.kill(signal); process.exit(0); });

// Sessions live in memory: a restart or redeploy signs everyone out.
const sessions = new Map();
const fails = new Map();

function token(req) {
  for (const item of (req.headers.cookie || '').split(';')) {
    const [name, value] = item.trim().split('=');
    if (name === COOKIE) return value;
  }
}
function signedIn(req) {
  const id = token(req), session = id && sessions.get(id);
  if (!session) return false;
  if (session.expires > Date.now()) return true;
  end(id);
  return false;
}
function end(id) {
  sessions.get(id)?.sockets.forEach((socket) => socket.destroy());
  sessions.delete(id);
}
const client = (req) =>
  (env.TRUST_PROXY === 'true' && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;

const secure = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
function reply(res, status, body = '', extra = {}) {
  res.writeHead(status, { ...secure, 'Content-Type': 'text/html; charset=utf-8', ...extra });
  res.end(body);
}
const page = (message = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Glance</title>
<style>:root{color-scheme:light dark}body{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0}
form{display:grid;gap:12px;width:min(18rem,85vw)}input,button{font:inherit;padding:10px;border-radius:8px;border:1px solid #888}</style></head>
<body><form method="post" action="/auth/login"><h1>Glance</h1>${message ? `<p role="alert">${message}</p>` : ''}
<input name="username" placeholder="Username" autocomplete="username" autocapitalize="none" required autofocus>
<input name="password" type="password" placeholder="Password" autocomplete="current-password" required>
<button>Sign in</button></form></body></html>`;

async function login(req, res) {
  const origin = req.headers.origin;
  if (origin && origin !== `https://${req.headers.host}`) return reply(res, 403);
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2048) return reply(res, 413);
  }
  const ip = client(req), now = Date.now();
  for (const [k, v] of fails) if (v.until <= now) fails.delete(k);
  const record = fails.get(ip) || { count: 0, until: now + WINDOW_MS };
  if (record.count >= MAX_FAILS) return reply(res, 429, page('Too many attempts. Try again in 15 minutes.'));
  const form = new URLSearchParams(body);
  const name = (form.get('username') || '').trim().toLowerCase();
  const expected = users.get(name);
  const ok = timingSafeEqual(hash(form.get('password') || ''), expected || hash(randomBytes(32))) && !!expected;
  if (!ok) {
    record.count++;
    fails.set(ip, record);
    console.log(`Failed sign-in from ${ip}`);
    return reply(res, 401, page('Wrong username or password.'));
  }
  fails.delete(ip);
  for (const [id, s] of sessions) if (s.expires <= now) end(id);
  const id = randomBytes(32).toString('base64url');
  sessions.set(id, { expires: now + SESSION_MS, sockets: new Set() });
  console.log(`${name} signed in from ${ip}`);
  reply(res, 303, '', {
    Location: '/app/',
    'Set-Cookie': `${COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`,
  });
}

// Strip the gateway cookie before anything reaches the viewer.
function upstream(req) {
  const headers = { ...req.headers };
  if (headers.cookie)
    headers.cookie = headers.cookie.split(';').filter((c) => !c.trim().startsWith(COOKIE + '=')).join(';');
  return https.request({ host: '127.0.0.1', port: UPSTREAM, method: req.method, path: req.url, headers,
    rejectUnauthorized: false, agent: false });
}
function forward(req, res) {
  const out = upstream(req);
  out.on('response', (back) => { res.writeHead(back.statusCode, back.headers); back.pipe(res); });
  out.on('error', () => (res.headersSent ? res.destroy() : reply(res, 502, 'Glance is starting. Reload in a moment.')));
  res.on('close', () => out.destroy());
  req.pipe(out);
}

// Icons and the app manifest hold nothing private and browsers fetch them without cookies.
const open = new Set(['app.webmanifest', 'icon.svg', 'touch-180.png', 'glance-192.png', 'glance-512.png', 'maskable-512.png']
  .map((name) => '/app/' + name));

const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  const path = req.url.split('?')[0], read = req.method === 'GET' || req.method === 'HEAD';
  if (path === '/auth/health') {
    const check = upstream({ method: 'GET', url: '/app/', headers: { host: `127.0.0.1:${UPSTREAM}` } });
    check.on('response', (back) => { back.resume(); reply(res, back.statusCode === 200 ? 200 : 503); });
    check.on('error', () => reply(res, 503));
    return check.end();
  }
  if (path === '/auth/login') {
    if (req.method === 'POST') return login(req, res).catch(() => res.destroy());
    return reply(res, 200, page());
  }
  if (path === '/auth/logout') {
    if (req.method === 'POST' && req.headers.origin === `https://${req.headers.host}`) {
      end(token(req));
      return reply(res, 303, '', { Location: '/auth/login', 'Set-Cookie': `${COOKIE}=; Path=/; Secure; HttpOnly; Max-Age=0` });
    }
    return reply(res, 200, '<!doctype html><title>Sign out</title><form method="post"><button>Sign out</button></form>');
  }
  if (signedIn(req) || (read && open.has(path))) return forward(req, res);
  if (read && ['/', '/app', '/app/'].includes(path)) return reply(res, 302, '', { Location: '/auth/login' });
  reply(res, 401);
});

// Camera relay WebSockets.
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (!signedIn(req)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  const session = sessions.get(token(req));
  const out = upstream(req);
  out.on('upgrade', (back, remote, rest) => {
    let text = 'HTTP/1.1 101 Switching Protocols\r\n';
    for (let i = 0; i < back.rawHeaders.length; i += 2) text += `${back.rawHeaders[i]}: ${back.rawHeaders[i + 1]}\r\n`;
    socket.write(text + '\r\n');
    if (rest.length) socket.write(rest);
    if (head.length) remote.write(head);
    session.sockets.add(socket);
    remote.on('error', () => socket.destroy());
    remote.on('close', () => socket.destroy());
    socket.on('close', () => { session.sockets.delete(socket); remote.destroy(); });
    remote.pipe(socket).pipe(remote);
  });
  out.on('response', () => socket.destroy());
  out.on('error', () => socket.destroy());
  out.end();
});
server.listen(PORT, '0.0.0.0', () => console.log(`Glance login gateway on https://0.0.0.0:${PORT}`));

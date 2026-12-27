// HTTP-level tests: hostile or broken requests must never crash the process or leak internals.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { installMockFetch } from './fixtures.js';

installMockFetch();
const { server, createLimiter, clientKey } = await import('../server.js');
let port;
before(() => new Promise(ok => server.listen(0, () => { port = server.address().port; ok(); })));

function send(path, { method = 'POST', body = '', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, res => {
      let data = ''; res.on('data', d => (data += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject); req.end(body);
  });
}
const alive = async () => assert.equal((await send('/health', { method: 'GET' })).status, 200);

test('an unparsable request path gets 400, not a crash', async () => {
  assert.equal((await send('//', { method: 'GET' })).status, 400);
  await alive();
});

test('odd JSON bodies are answered, not crashed on', async () => {
  for (const body of ['null', '[]', '42', '{"messages":[null]}', '{"messages":[{"role":"user"}]}', '{"question":{}}', '']) {
    const r = await send('/labtests/ask', { body });
    assert.equal(r.status, 200, body);
    assert.equal(JSON.parse(r.body).coverage, 'none', body);
  }
  const s = await send('/labtests/ask', { body: '"glucose 180 mg/dL in mmol/L"' });
  assert.equal(JSON.parse(s.body).data.conversion.value, 9.99);
  const raw = await send('/labtests/ask', { body: 'glucose 180 mg/dL in mmol/L' });
  assert.equal(JSON.parse(raw.body).data.conversion.value, 9.99);
});

test('a body over 64 KB gets 413', async () => {
  const r = await send('/labtests/ask', { body: JSON.stringify({ question: 'x'.repeat(200 * 1024) }) });
  assert.equal(r.status, 413);
  await alive();
});

test('a client that disconnects mid-body does not crash the process', async () => {
  await new Promise(ok => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write('POST /labtests/ask HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\n{"que');
      setTimeout(() => { s.destroy(); setTimeout(ok, 50); }, 50);
    });
  });
  await alive();
});

test('security headers are set and OPTIONS has no body', async () => {
  const r = await send('/health', { method: 'GET' });
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  const o = await send('/labtests/ask', { method: 'OPTIONS' });
  assert.equal(o.status, 204);
  assert.equal(o.body, '');
});

test('limiter: per client, resets with the window, bounded, 0 turns it off', () => {
  let now = 0;
  const allow = createLimiter({ perMinute: 3, maxClients: 2, now: () => now });
  assert.deepEqual([1, 2, 3, 4].map(() => allow('a')), [true, true, true, false]);
  assert.equal(allow('b'), true);
  now = 60_001;
  assert.equal(allow('a'), true);
  for (const k of ['c', 'd', 'e']) allow(k);
  assert.ok(allow.size() <= 2);
  assert.equal(createLimiter({ perMinute: 0 })('a'), true);
});

test('limiter: the client is the first X-Forwarded-For address, else the socket', () => {
  const req = xff => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: '10.0.0.1' } });
  assert.equal(clientKey(req('203.0.113.7, 10.1.1.1')), '203.0.113.7');
  assert.equal(clientKey(req()), '10.0.0.1');
});

test('a burst of 400 requests from one client is never limited', async () => {
  const rs = await Promise.all(Array.from({ length: 400 }, () => send('/labtests/ask', { body: '{"question":"glucose 180 mg/dL in mmol/L"}' })));
  assert.ok(rs.every(r => r.status === 200));
});

test('SIGTERM finishes and exits 0', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], { env: { PATH: process.env.PATH, PORT: '0' } });
  await new Promise(ok => child.stdout.once('data', ok));
  const t0 = Date.now();
  child.kill('SIGTERM');
  const code = await new Promise(ok => child.once('exit', ok));
  assert.equal(code, 0);
  assert.ok(Date.now() - t0 < 5000);
});

// Last on purpose. Not an after() hook: Node 18 runs those only once nothing is left open.
test('the server closes cleanly', async () => {
  await new Promise(ok => { server.close(ok); server.closeIdleConnections(); });
});

// The Node entry against a local HTTP server. Loopback is a blocked address, so the tests fake two things: the answers
// of `dns.lookup`, and the last step of a socket's connect, which runs the lookup it was given, records the addresses
// the socket would connect to and then reaches the local server instead.
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { LinkFetchError } from '../dist/index.js';
import { checkedLookup, fetchLinkDetails, fetchResource } from '../dist/node.js';

const PUBLIC = '93.184.215.14';
const family = (address) => (address.includes(':') ? 6 : 4);

/** `answers` holds the addresses of each successive DNS lookup; `handler` serves the requests. */
async function network(t, answers, handler = (request, response) => response.end()) {
  const seen = { lookups: [], connections: [], requests: [] };
  const server = createServer((request, response) => {
    seen.requests.push(`${request.headers.host}${request.url}`);
    handler(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  t.mock.method(dns, 'lookup', (hostname, options, callback) => {
    const addresses = answers[seen.lookups.length];
    seen.lookups.push(hostname);
    // Asynchronous, as the real lookup is: the request attaches its error handler to the socket in between.
    setImmediate(() => {
      if (!addresses) callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }));
      else callback(null, addresses.map((address) => ({ address, family: family(address) })));
    });
  });
  const connect = net.Socket.prototype.connect;
  t.mock.method(net.Socket.prototype, 'connect', function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    this.connecting = true; // As the real connect does, so the request waits to be written.
    options.lookup(options.host, { all: true }, (error, addresses) => {
      if (error) {
        this.destroy(error);
        return;
      }
      seen.connections.push(addresses.map(({ address }) => address));
      connect.call(this, { host: '127.0.0.1', port });
    });
    return this;
  });
  return seen;
}

const page = (title) => (request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${title}</title>`);

test('a public name is resolved once and the socket gets the checked addresses', async (t) => {
  // A second lookup would answer with loopback, as a rebinding DNS server does.
  const seen = await network(t, [[PUBLIC, '2606:4700::1111'], ['127.0.0.1']], page('Public'));
  const details = await fetchLinkDetails('http://rebind.example/a?b=1#c');
  assert.equal(details.title, 'Public');
  assert.deepEqual(seen, { lookups: ['rebind.example'], connections: [[PUBLIC, '2606:4700::1111']], requests: ['rebind.example/a?b=1'] });
});

test('a name that resolves to a blocked address is refused without a connection', async (t) => {
  const vectors = [
    ['169.254.169.254.nip.io', ['169.254.169.254']],
    ['localtest.me', ['127.0.0.1']],
    ['six.example', ['::1']],
    ['mapped.example', ['::ffff:10.0.0.1']],
    ['mixed.example', [PUBLIC, '10.0.0.5']]
  ];
  for (const operation of [fetchLinkDetails, fetchResource]) {
    for (const [hostname, addresses] of vectors) {
      await t.test(`${operation.name}: ${hostname}`, async (t) => {
        const seen = await network(t, [addresses]);
        await assert.rejects(operation(`http://${hostname}/`), (error) => {
          assert.ok(error instanceof LinkFetchError);
          assert.deepEqual([error.code, error.url], ['blocked_address', `http://${hostname}/`]);
          return true;
        });
        assert.deepEqual(seen, { lookups: [hostname], connections: [], requests: [] });
      });
    }
  }
});

test('an answer that changes to a private address between two hops is refused', async (t) => {
  const seen = await network(t, [[PUBLIC], ['169.254.169.254']], (request, response) => response.writeHead(302, { location: '/next' }).end());
  await assert.rejects(fetchLinkDetails('http://rebind.example/'), { code: 'blocked_address', url: 'http://rebind.example/next' });
  assert.deepEqual(seen, { lookups: ['rebind.example', 'rebind.example'], connections: [[PUBLIC]], requests: ['rebind.example/'] });
});

test('a blocked IP address in the URL or a redirect is refused, and options cannot replace the check', async (t) => {
  const seen = await network(t, [[PUBLIC]], (request, response) => response.writeHead(302, { location: 'http://127.0.0.1/' }).end());
  await assert.rejects(fetchLinkDetails('http://169.254.169.254/'), { code: 'blocked_address' });
  const unchecked = { resolveHost: false, fetch: () => assert.fail('the caller fetch was used') };
  await assert.rejects(fetchLinkDetails('http://example.com/', unchecked), { code: 'blocked_address', url: 'http://127.0.0.1/' });
  assert.deepEqual(seen.requests, ['example.com/']);
});

test('a failed resolution is a network error', async (t) => {
  await network(t, []);
  await assert.rejects(fetchLinkDetails('http://missing.example/'), { code: 'network' });
});

test('compressed bodies are decoded, and another encoding is refused', async (t) => {
  const html = Buffer.from('<title>Packed</title>');
  const bodies = { '/gzip': ['gzip', gzipSync(html)], '/br': ['br', brotliCompressSync(html)], '/plain': ['identity', html], '/other': ['zstd', html] };
  await network(t, Array(4).fill([PUBLIC]), (request, response) => {
    const [encoding, body] = bodies[request.url];
    response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding }).end(body);
  });
  for (const path of ['/gzip', '/br', '/plain']) assert.equal((await fetchLinkDetails(`http://example.com${path}`)).title, 'Packed', path);
  await assert.rejects(fetchLinkDetails('http://example.com/other'), { code: 'network' });
});

test('a small compressed body that expands past maxBytes is cut', async (t) => {
  const body = gzipSync(Buffer.alloc(20_000_000));
  await network(t, [[PUBLIC]], (request, response) => response.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }).end(body));
  await assert.rejects(fetchResource('http://example.com/i.png', { maxBytes: 100_000 }), { code: 'too_large' });
});

test('statuses, bytes and a connection lost in the body', async (t) => {
  await network(t, Array(4).fill([PUBLIC]), (request, response) => {
    if (request.url === '/bytes') response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([1, 2, 3]));
    else if (request.url === '/lost') {
      response.writeHead(200, { 'content-type': 'text/html', 'content-length': 100 });
      response.write('<title>', () => response.destroy());
    } else response.writeHead(Number(request.url.slice(1))).end();
  });
  assert.deepEqual([...(await fetchResource('http://example.com/bytes', { accept: ['image/*'] })).bytes], [1, 2, 3]);
  await assert.rejects(fetchLinkDetails('http://example.com/lost'), { code: 'network' });
  // 999 is outside what a web Response can hold; some sites answer it to clients they refuse.
  for (const status of [404, 999]) await assert.rejects(fetchLinkDetails(`http://example.com/${status}`), { code: 'http_status', status });
});

test('a stalled body ends with timeout and closes the connection', async (t) => {
  let closed;
  await network(t, [[PUBLIC]], (request, response) => {
    closed = once(response, 'close');
    response.writeHead(200, { 'content-type': 'text/html' }).write('<title>Never fini');
  });
  await assert.rejects(fetchLinkDetails('http://example.com/', { timeoutMs: 200 }), { code: 'timeout' });
  await closed;
});

test('checkedLookup answers in the form the socket asks for', async (t) => {
  await network(t, [[PUBLIC], [PUBLIC], ['10.0.0.1']]);
  const lookup = (options) => new Promise((resolve) => checkedLookup('example.com', options, (...result) => resolve(result)));
  assert.deepEqual(await lookup({}), [null, PUBLIC, 4]);
  assert.deepEqual(await lookup({ all: true }), [null, [{ address: PUBLIC, family: 4 }]]);
  assert.equal((await lookup({}))[0].code, 'blocked_address');
});

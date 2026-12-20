import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { CdpSession, assertLoopbackUrl, encodeClientFrame } from '../src/bridge/ws_client.mjs';

function encodeServerText(text) {
  const body = Buffer.from(text, 'utf8');
  if (body.length < 126) {
    return Buffer.concat([Buffer.from([0x81, body.length]), body]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(body.length, 2);
  return Buffer.concat([hdr, body]);
}

function decodeClientFrame(buf) {
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  const raw = Buffer.from(buf.subarray(offset, offset + len));
  if (mask) {
    for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i & 3];
  }
  return { opcode, payload: raw };
}

test('assertLoopbackUrl rejects non-loopback and wss URLs', () => {
  assert.doesNotThrow(() => assertLoopbackUrl('ws://127.0.0.1:9222/devtools/page/1'));
  assert.doesNotThrow(() => assertLoopbackUrl('ws://localhost:9222/devtools/page/1'));
  assert.throws(() => assertLoopbackUrl('ws://example.com:9222/devtools/page/1'));
  assert.throws(() => assertLoopbackUrl('wss://127.0.0.1:9222/devtools/page/1'));
});

test('encodeClientFrame sets FIN and masks client payload per RFC 6455', () => {
  const frame = encodeClientFrame(0x1, Buffer.from('hello promptdj'));
  assert.equal((frame[0] & 0x80) !== 0, true);
  assert.equal(frame[0] & 0x0f, 0x1);
  assert.equal((frame[1] & 0x80) !== 0, true);
  const decoded = decodeClientFrame(frame);
  assert.equal(decoded.payload.toString('utf8'), 'hello promptdj');
});

test('CdpSession completes handshake, responds to RPC & events, and handles ping', async () => {
  const events = [];
  const serverSockets = new Set();
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    serverSockets.add(socket);
    socket.once('close', () => serverSockets.delete(socket));
    socket.on('error', () => {});
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    socket.on('data', (chunk) => {
      const frame = decodeClientFrame(chunk);
      if (frame.opcode === 0x1) {
        const msg = JSON.parse(frame.payload.toString('utf8'));
        // Send ping + event + RPC reply
        socket.write(Buffer.from([0x89, 0x02, 0x4f, 0x4b]));
        socket.write(
          encodeServerText(JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__promptDjRpc', payload: '{"ok":true}' } })),
        );
        socket.write(encodeServerText(JSON.stringify({ id: msg.id, result: { echoed: msg.method } })));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const session = new CdpSession(`ws://127.0.0.1:${port}/devtools/page/test`);
  session.on('Runtime.bindingCalled', (p) => events.push(p));

  await session.connect();
  const res = await session.send('Runtime.enable');
  assert.deepEqual(res, { echoed: 'Runtime.enable' });
  assert.equal(events.length, 1);
  assert.equal(events[0].name, '__promptDjRpc');

  session.close();
  for (const s of serverSockets) s.destroy();
  await new Promise((resolve) => server.close(resolve));
});

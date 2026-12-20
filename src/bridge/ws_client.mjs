/**
 * Zero-dependency RFC 6455 WebSocket client for loopback CDP connections.
 * Works on Node.js >= 18 without requiring experimental globals or npm packages.
 */
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function assertLoopbackUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'ws:') {
    throw new Error(`CDP WebSocket must use ws:// on loopback, got ${parsed.protocol}`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing non-loopback CDP host: ${parsed.hostname}`);
  }
  return parsed;
}

export function encodeClientFrame(opcode, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = body.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;

  const maskKey = randomBytes(4);
  const out = Buffer.allocUnsafe(headerLen + 4 + len);
  out[0] = 0x80 | (opcode & 0x0f);

  let offset = 2;
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  maskKey.copy(out, offset);
  offset += 4;
  for (let i = 0; i < len; i++) {
    out[offset + i] = body[i] ^ maskKey[i & 3];
  }
  return out;
}

export class LoopbackWebSocket extends EventEmitter {
  constructor(url, { timeoutMs = 4000 } = {}) {
    super();
    this.url = assertLoopbackUrl(url);
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragChunks = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = randomBytes(16).toString('base64');
      const expectedAccept = createHash('sha1').update(key + WS_GUID).digest('base64');
      let settled = false;

      const req = http.request({
        hostname: this.url.hostname.replace(/^\[|\]$/g, ''),
        port: Number(this.url.port) || 80,
        path: `${this.url.pathname}${this.url.search}`,
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
        },
        timeout: this.timeoutMs,
      });

      const fail = (err) => {
        if (settled) return;
        settled = true;
        this.close();
        reject(err);
      };

      req.on('timeout', () => {
        req.destroy();
        fail(new Error('CDP WebSocket handshake timed out'));
      });
      req.on('error', fail);
      req.on('response', (res) => {
        fail(new Error(`Unexpected HTTP status during WS upgrade: ${res.statusCode}`));
      });

      req.on('upgrade', (res, socket, head) => {
        const accept = res.headers['sec-websocket-accept'];
        if (accept !== expectedAccept) {
          socket.destroy();
          fail(new Error('Invalid Sec-WebSocket-Accept header'));
          return;
        }
        this.socket = socket;
        socket.setNoDelay(true);
        if (head && head.length > 0) this._onData(head);
        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('error', (err) => {
          if (!this.closed) this.emit('error', err);
        });
        socket.on('close', () => {
          if (this.closed) return;
          this.closed = true;
          this.emit('close');
        });
        settled = true;
        resolve(this);
      });

      req.end();
    });
  }

  sendText(text) {
    if (this.closed || !this.socket || this.socket.destroyed) return false;
    this.socket.write(encodeClientFrame(0x1, Buffer.from(text, 'utf8')));
    return true;
  }

  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    const sock = this.socket;
    this.socket = null;
    if (sock && !sock.destroyed) {
      try {
        const payload = Buffer.allocUnsafe(2);
        payload.writeUInt16BE(code, 0);
        sock.write(encodeClientFrame(0x8, payload));
      } catch {
        // Ignore write errors during shutdown
      }
      sock.end();
      sock.destroy();
    }
    this.emit('close');
  }

  _onData(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(64 * 1024 * 1024)) {
          this.close(1009);
          return;
        }
        payloadLen = Number(big);
        offset = 10;
      }

      let maskKey = null;
      if (masked) {
        if (this.buffer.length < offset + 4) return;
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      if (this.buffer.length < offset + payloadLen) return;
      let payload = this.buffer.subarray(offset, offset + payloadLen);
      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (maskKey) {
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ maskKey[i & 3];
        payload = unmasked;
      }

      if (opcode === 0x9) {
        // Ping -> Pong
        if (this.socket && !this.socket.destroyed) {
          this.socket.write(encodeClientFrame(0xa, payload));
        }
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }
      if (opcode === 0x8) {
        this.close();
        return;
      }

      if (opcode === 0x0) {
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const orig = this.fragOpcode;
          this.fragChunks = [];
          this.fragOpcode = 0;
          if (orig === 0x1) this.emit('message', full.toString('utf8'));
        }
      } else if (!fin) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
      } else if (opcode === 0x1) {
        this.emit('message', payload.toString('utf8'));
      }
    }
  }
}

export class CdpSession {
  constructor(wsUrl, { timeoutMs = 4000 } = {}) {
    this.ws = new LoopbackWebSocket(wsUrl, { timeoutMs });
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();

    this.ws.on('message', (raw) => this._handleMessage(raw));
    this.ws.on('close', () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP session closed'));
      }
      this.pending.clear();
    });
  }

  async connect() {
    await this.ws.connect();
    return this;
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(fn);
    return () => this.handlers.get(method)?.delete(fn);
  }

  onClose(fn) {
    this.ws.on('close', fn);
  }

  send(method, params = {}, { timeoutMs = 5000 } = {}) {
    return new Promise((resolve, reject) => {
      if (this.ws.closed) {
        reject(new Error('CDP session already closed'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      const ok = this.ws.sendText(JSON.stringify({ id, method, params }));
      if (!ok) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`Failed to send CDP message: ${method}`));
      }
    });
  }

  /**
   * Fire-and-forget CDP command (ideal for 60 Hz animation frame pushes).
   */
  sendQuiet(method, params = {}) {
    if (this.ws.closed) return false;
    const id = this.nextId++;
    return this.ws.sendText(JSON.stringify({ id, method, params }));
  }

  close() {
    this.ws.close();
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || `CDP error ${msg.error.code}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method && this.handlers.has(msg.method)) {
      for (const fn of this.handlers.get(msg.method)) {
        try {
          fn(msg.params || {});
        } catch {
          // Isolate listener errors
        }
      }
    }
  }
}

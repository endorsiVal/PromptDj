/**
 * Single-instance leader/follower controller for PromptDj.
 *
 * Multiple conversations or MCP client probes may start `scripts/mcp-server.mjs`
 * concurrently. Only ONE leader process holds `.bridge.pid`, owns the native
 * macOS `PromptDjAudio.app` capture process, and attaches to Antigravity CDP.
 * Any follower process forwards `getState`, `getFrame`, `setConfig`,
 * `restartAudio`, and `setupMacos` over a private `0600` Unix domain socket —
 * and automatically promotes itself to leader if the previous leader vanishes.
 *
 * Strictly zero stdout writes so MCP stdio framing stays pure.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { startBridge } from './bridge_daemon.mjs';
import {
  DEFAULT_PLUGIN_ROOT,
  appendBridgeLog,
  ensureStateDir,
  getIpcSocketPath,
  getLeaderPidPath,
  getStateDir,
} from './runtime.mjs';

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function readLockEntry(pidPath) {
  try {
    if (!existsSync(pidPath)) return { pid: 0, ownerId: '' };
    const raw = readFileSync(pidPath, 'utf8').trim();
    if (!raw) return { pid: 0, ownerId: '' };
    if (/^\d+$/.test(raw)) return { pid: Number(raw), ownerId: '' };
    const parsed = JSON.parse(raw);
    const n = Number(parsed && parsed.pid);
    return {
      pid: Number.isInteger(n) && n > 0 ? n : 0,
      ownerId: typeof parsed?.ownerId === 'string' ? parsed.ownerId : '',
    };
  } catch {
    return { pid: 0, ownerId: '' };
  }
}

function tryAcquirePidLock(stateDir, ownerId) {
  ensureStateDir(stateDir);
  const pidPath = getLeaderPidPath(stateDir);
  const existing = readLockEntry(pidPath);
  if (existing.pid === process.pid && existing.ownerId === ownerId) return true;
  if (existing.pid > 0 && isPidAlive(existing.pid)) return false;
  try {
    unlinkSync(pidPath);
  } catch {
    // Ignore missing stale lock
  }
  try {
    const fd = openSync(pidPath, 'wx', 0o600);
    try {
      const payload = JSON.stringify({ pid: process.pid, ownerId, startedAt: new Date().toISOString() });
      writeFileSync(fd, payload + '\n', 'utf8');
    } finally {
      closeSync(fd);
    }
    const check = readLockEntry(pidPath);
    return check.pid === process.pid && check.ownerId === ownerId;
  } catch {
    const check = readLockEntry(pidPath);
    return check.pid === process.pid && check.ownerId === ownerId;
  }
}

function releasePidLock(stateDir, ownerId) {
  const pidPath = getLeaderPidPath(stateDir);
  try {
    const existing = readLockEntry(pidPath);
    if (existing.pid === process.pid && (!existing.ownerId || existing.ownerId === ownerId)) {
      unlinkSync(pidPath);
    }
  } catch {
    // Ignore
  }
}

function sendIpcRequest(socketPath, action, params = {}, timeoutMs = 4000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const sock = net.createConnection(socketPath);
    let settled = false;
    let buf = '';
    const id = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) rejectPromise(err);
      else resolvePromise(val);
    };

    const timer = setTimeout(() => finish(new Error('IPC request timed out')), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('error', (err) => finish(err));
    sock.on('data', (chunk) => {
      buf += chunk;
      const idx = buf.indexOf('\n');
      if (idx === -1) return;
      const line = buf.slice(0, idx);
      try {
        const msg = JSON.parse(line);
        if (msg && msg.ok === false && msg.ipcError) {
          finish(new Error(msg.error || 'IPC error'));
        } else {
          finish(null, msg.result);
        }
      } catch (err) {
        finish(err);
      }
    });
    sock.once('connect', () => {
      sock.write(JSON.stringify({ id, action, params }) + '\n');
    });
  });
}

export function createPromptDjController({
  pluginRoot = DEFAULT_PLUGIN_ROOT,
  stateDir = getStateDir(),
  enableCdp = true,
  autoProvision = true,
  notifyNoCdp = false,
  socketPath = getIpcSocketPath(stateDir),
} = {}) {
  let role = 'unstarted'; // 'unstarted' | 'leader' | 'follower'
  let bridge = null;
  let ipcServer = null;
  let closed = false;
  const ownerId = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  async function dispatchLocal(action, params) {
    if (!bridge) throw new Error('Bridge not started');
    switch (action) {
      case 'getState':
        return bridge.getState();
      case 'getFrame':
        return bridge.getLatestFrame();
      case 'setConfig':
        return bridge.setConfig(params);
      case 'restartAudio':
        return bridge.restartAudio();
      case 'setupMacos':
        return bridge.setupMacos(params);
      default:
        throw new Error(`Unknown controller action: ${String(action)}`);
    }
  }

  function startIpcServer() {
    try {
      rmSync(socketPath, { force: true });
    } catch {
      // Ignore stale socket
    }
    const server = net.createServer((sock) => {
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('error', () => {});
      sock.on('data', (chunk) => {
        buf += chunk;
        if (buf.length > 256 * 1024) {
          sock.destroy();
          return;
        }
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          void handleIpcLine(sock, line);
        }
      });
    });

    server.on('error', (err) => {
      appendBridgeLog(stateDir, `IPC server error: ${err.message}`);
    });
    server.listen(socketPath, () => {
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        // Best-effort chmod
      }
    });
    ipcServer = server;
  }

  async function handleIpcLine(sock, line) {
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return;
    }
    if (!req || typeof req !== 'object') return;
    try {
      const result = await dispatchLocal(req.action, req.params || {});
      sock.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n');
    } catch (err) {
      sock.write(JSON.stringify({ id: req.id, ok: false, ipcError: true, error: err.message }) + '\n');
    }
  }

  function becomeLeader() {
    role = 'leader';
    bridge = startBridge({
      pluginRoot,
      stateDir,
      enableCdp,
      autoProvision,
      notifyNoCdp,
      exitOnShutdown: false,
    });
    startIpcServer();
    appendBridgeLog(stateDir, `Started as leader (cdp=${enableCdp}, socket=${socketPath})`);
  }

  function ensureStarted() {
    if (closed) return role;
    if (role === 'leader' && bridge) return 'leader';
    if (tryAcquirePidLock(stateDir, ownerId)) {
      becomeLeader();
      return 'leader';
    }
    role = 'follower';
    return 'follower';
  }

  async function invoke(action, params = {}) {
    if (closed) throw new Error('PromptDj controller is shut down');
    ensureStarted();
    if (role === 'leader') {
      return dispatchLocal(action, params);
    }

    try {
      return await sendIpcRequest(socketPath, action, params);
    } catch (firstErr) {
      await new Promise((r) => setTimeout(r, 80));
      try {
        return await sendIpcRequest(socketPath, action, params);
      } catch (err) {
        // Leader may have exited; try promoting once.
        if (tryAcquirePidLock(stateDir, ownerId)) {
          becomeLeader();
          return dispatchLocal(action, params);
        }
        throw new Error(`Could not reach active PromptDj leader: ${err.message || firstErr.message}`);
      }
    }
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    if (role === 'leader') {
      if (ipcServer) {
        try {
          ipcServer.close();
        } catch {
          // Ignore
        }
        ipcServer = null;
      }
      try {
        rmSync(socketPath, { force: true });
      } catch {
        // Ignore
      }
      if (bridge) {
        bridge.shutdown();
        bridge = null;
      }
      releasePidLock(stateDir, ownerId);
      appendBridgeLog(stateDir, 'Leader shut down cleanly');
    }
  }

  return {
    ensureStarted,
    getRole: () => role,
    getSocketPath: () => socketPath,
    getState: () => invoke('getState'),
    getLatestFrame: () => invoke('getFrame'),
    setConfig: (partial) => invoke('setConfig', partial),
    restartAudio: () => invoke('restartAudio'),
    setupMacos: (params) => invoke('setupMacos', params),
    shutdown,
  };
}

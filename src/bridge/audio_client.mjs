/**
 * Audio stream controller for PromptDj.
 *
 * On macOS with PromptDjAudio.app installed:
 *   Creates a private (0600) Unix domain socket and launches PromptDjAudio.app
 *   via LaunchServices (`open -g -n -a ...`) so macOS TCC attributes the System
 *   Audio Recording permission properly to PromptDj Audio.
 *
 * When the native helper is unavailable, on non-macOS systems, or when the user
 * picks Demo mode:
 *   Emits smooth synthetic 60 FPS groove frames via `generateDemoFrame`.
 */
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDemoFrame, parseAudioMessage } from '../core/audio_math.mjs';
import { resolveAudioHelper } from './runtime.mjs';

export function buildHelperSocketPath(pid = process.pid) {
  // Keep path short for macOS 104-byte sun_path limit.
  const base = tmpdir();
  const shortDir = base.length > 60 ? '/tmp' : base;
  return join(shortDir, `pdj-${pid}-${Date.now().toString(36)}.sock`);
}

export class AudioStreamClient extends EventEmitter {
  constructor({ pluginRoot, source = 'auto', fps = 60 } = {}) {
    super();
    this.pluginRoot = pluginRoot;
    this.source = source;
    this.fps = fps;
    this.server = null;
    this.clientSocket = null;
    this.socketPath = null;
    this.child = null;
    this.demoTimer = null;
    this.demoStart = 0;
    this.lineBuf = '';
    this.stopped = true;
    this.restartTimer = null;
    this.restartAttempts = 0;
    this.status = {
      state: 'idle',
      backend: 'none',
      sampleRate: 0,
      hint: '',
      error: '',
    };
  }

  start() {
    this.stopped = false;
    this._stopActive();

    if (this.source === 'off') {
      this._setStatus({ state: 'paused', backend: 'none', hint: '', error: '' });
      return;
    }

    if (this.source === 'demo') {
      this._startDemo('demo');
      return;
    }

    const helper = resolveAudioHelper(this.pluginRoot);
    if (!helper) {
      if (this.source === 'system') {
        this._setStatus({
          state: 'missing_helper',
          backend: 'none',
          hint: 'Run "npm run build:audio" (or "node scripts/build-audio.mjs") to build PromptDjAudio.app.',
          error: 'Native macOS audio helper is not installed yet.',
        });
      } else {
        this._startDemo('demo_fallback', 'Native audio helper not built — running Demo groove. Run /prompt-dj to enable live Mac audio.');
      }
      return;
    }

    if (process.platform !== 'darwin' && helper.kind === 'app') {
      this._startDemo('demo_fallback', 'Live system audio capture targets macOS — running Demo groove.');
      return;
    }

    this._startNativeHelper(helper);
  }

  setSource(nextSource) {
    if (nextSource === this.source && !this.stopped) return;
    this.source = nextSource;
    this.restartAttempts = 0;
    if (!this.stopped) this.start();
  }

  stop() {
    this.stopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._stopActive();
    this._setStatus({ state: 'stopped', backend: 'none', hint: '', error: '' });
  }

  _setStatus(patch) {
    this.status = {
      state: patch.state ?? this.status.state,
      backend: patch.backend ?? this.status.backend,
      sampleRate: patch.sampleRate ?? this.status.sampleRate,
      hint: patch.hint ?? '',
      error: patch.error ?? '',
    };
    this.emit('status', this.status);
  }

  _startDemo(backend = 'demo', hint = '') {
    this._stopActive();
    this.demoStart = Date.now();
    this._setStatus({ state: 'demo', backend, sampleRate: 48000, hint, error: '' });
    const intervalMs = Math.max(16, Math.round(1000 / Math.min(60, this.fps)));
    this.demoTimer = setInterval(() => {
      if (this.stopped) return;
      const elapsed = (Date.now() - this.demoStart) / 1000;
      this.emit('frame', generateDemoFrame(elapsed));
    }, intervalMs);
    this.demoTimer.unref?.();
  }

  _startNativeHelper(helper) {
    this._setStatus({ state: 'starting', backend: helper.kind, hint: '', error: '' });
    const sockPath = buildHelperSocketPath();
    this.socketPath = sockPath;

    try {
      rmSync(sockPath, { force: true });
    } catch {
      // Ignore missing file
    }

    const server = net.createServer((sock) => {
      if (this.clientSocket) {
        sock.destroy();
        return;
      }
      this.clientSocket = sock;
      this.restartAttempts = 0;
      sock.setEncoding('utf8');
      sock.on('data', (chunk) => this._onSocketData(chunk));
      sock.on('close', () => {
        if (this.clientSocket === sock) this.clientSocket = null;
        if (!this.stopped) this._scheduleRestart('Audio helper disconnected');
      });
      sock.on('error', () => {
        // Handled by close
      });
    });

    this.server = server;
    server.on('error', (err) => {
      if (this.stopped) return;
      this._setStatus({ state: 'error', backend: 'none', error: err.message });
      this._scheduleRestart(err.message);
    });

    server.listen(sockPath, () => {
      try {
        // Restrict socket to current user (0600) before launching helper.
        chmodSync(sockPath, 0o600);
      } catch {
        // Best-effort chmod
      }

      const helperArgs = [
        '--socket',
        sockPath,
        '--source',
        this.source === 'system' ? 'auto' : this.source,
        '--parent-pid',
        String(process.pid),
        '--fps',
        String(this.fps),
      ];

      if (helper.kind === 'app' && process.platform === 'darwin') {
        // LaunchServices launch ensures macOS TCC grants Screen & System Audio
        // Recording to PromptDjAudio.app instead of the parent terminal/host.
        execFile('/usr/bin/open', ['-g', '-n', '-a', helper.appBundle, '--args', ...helperArgs], (err) => {
          if (err && !this.stopped) {
            this._setStatus({ state: 'error', backend: 'coreaudio', error: err.message });
            this._scheduleRestart(err.message);
          }
        });
      } else {
        const child = spawn(helper.executable, helperArgs, {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        this.child = child;
        child.on('error', (err) => {
          if (!this.stopped) this._scheduleRestart(err.message);
        });
        child.on('exit', () => {
          if (this.child === child) this.child = null;
          if (!this.stopped) this._scheduleRestart('Audio helper exited');
        });
      }
    });
  }

  _onSocketData(chunk) {
    this.lineBuf += chunk;
    if (this.lineBuf.length > 256 * 1024) {
      this.lineBuf = '';
      return;
    }
    let idx;
    while ((idx = this.lineBuf.indexOf('\n')) !== -1) {
      const line = this.lineBuf.slice(0, idx);
      this.lineBuf = this.lineBuf.slice(idx + 1);
      const parsed = parseAudioMessage(line);
      if (!parsed) continue;
      if (parsed.type === 'status') {
        this._setStatus(parsed);
      } else if (parsed.type === 'frame') {
        this.emit('frame', parsed);
      }
    }
  }

  _scheduleRestart(reason) {
    this._stopActive();
    if (this.stopped) return;
    this.restartAttempts += 1;
    if (this.restartAttempts > 5) {
      if (this.source === 'auto') {
        this._startDemo('demo_fallback', `${reason} — switched to Demo groove.`);
      } else {
        this._setStatus({
          state: 'error',
          backend: 'none',
          hint: 'Check System Settings → Privacy & Security → Screen & System Audio Recording, then retry.',
          error: reason,
        });
      }
      return;
    }
    const delayMs = Math.min(8000, 500 * 2 ** (this.restartAttempts - 1));
    this.restartTimer = setTimeout(() => {
      if (!this.stopped) this.start();
    }, delayMs);
    this.restartTimer.unref?.();
  }

  _stopActive() {
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    if (this.clientSocket) {
      try {
        this.clientSocket.destroy();
      } catch {
        // Ignore
      }
      this.clientSocket = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // Ignore
      }
      this.server = null;
    }
    if (this.child) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      this.child = null;
    }
    if (this.socketPath) {
      try {
        rmSync(this.socketPath, { force: true });
      } catch {
        // Ignore
      }
      this.socketPath = null;
    }
    this.lineBuf = '';
  }
}

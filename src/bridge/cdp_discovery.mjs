/**
 * Loopback discovery for Antigravity's DevToolsActivePort and renderer targets.
 */
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function candidateDevToolsPortFiles({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  const candidates = [];
  if (env.AG_CDP_PORT) {
    candidates.push({ directPort: Number(env.AG_CDP_PORT) });
  }
  if (platform === 'darwin') {
    candidates.push(
      join(home, 'Library/Application Support/Antigravity/DevToolsActivePort'),
      join(home, 'Library/Application Support/Antigravity Insiders/DevToolsActivePort'),
    );
  } else if (platform === 'win32') {
    const appData = env.APPDATA || join(home, 'AppData/Roaming');
    candidates.push(
      join(appData, 'Antigravity/DevToolsActivePort'),
      join(appData, 'Antigravity Insiders/DevToolsActivePort'),
    );
  } else {
    const configHome = env.XDG_CONFIG_HOME || join(home, '.config');
    candidates.push(
      join(configHome, 'Antigravity/DevToolsActivePort'),
      join(configHome, 'Antigravity Insiders/DevToolsActivePort'),
    );
  }
  return candidates;
}

export function parseDevToolsPortContent(content) {
  const lines = String(content || '').trim().split(/\r?\n/);
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    port,
    browserPath: lines[1]?.trim() || '',
  };
}

export function discoverCdpEndpoint(opts = {}) {
  for (const item of candidateDevToolsPortFiles(opts)) {
    if (item && typeof item === 'object' && item.directPort) {
      const p = Number(item.directPort);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) {
        return { port: p, source: 'AG_CDP_PORT' };
      }
      continue;
    }
    if (typeof item === 'string' && existsSync(item)) {
      try {
        const parsed = parseDevToolsPortContent(readFileSync(item, 'utf8'));
        if (parsed) return { ...parsed, source: item };
      } catch {
        // Continue checking remaining candidate files
      }
    }
  }
  return null;
}

export function fetchJsonList(port, { timeoutMs = 2000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: '/json/list',
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`CDP /json/list returned HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 2 * 1024 * 1024) {
            req.destroy();
            reject(new Error('CDP /json/list response too large'));
          }
        });
        res.on('end', () => {
          try {
            const list = JSON.parse(body);
            resolve(Array.isArray(list) ? list : []);
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('CDP /json/list timed out'));
    });
    req.on('error', reject);
  });
}

export function selectAntigravityTargets(targets) {
  if (!Array.isArray(targets)) return [];
  return targets.filter((t) => {
    if (!t || t.type !== 'page') return false;
    if (typeof t.webSocketDebuggerUrl !== 'string' || !t.webSocketDebuggerUrl.startsWith('ws://')) return false;
    const url = String(t.url || '');
    if (url.startsWith('devtools://') || url.startsWith('chrome-extension://')) return false;
    return true;
  });
}

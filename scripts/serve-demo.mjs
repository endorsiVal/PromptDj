#!/usr/bin/env node
/**
 * Minimal zero-dependency loopback server to preview demo/index.html alongside
 * the real src/renderer/visualizer.{js,css} assets.
 */
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = urlPath === '/' ? 'demo/index.html' : urlPath.replace(/^\/+/, '');
  const full = resolve(ROOT, rel);
  if (!full.startsWith(ROOT) || !existsSync(full)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = extname(full);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  res.end(readFileSync(full));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`PromptDj demo available at http://127.0.0.1:${PORT}`);
});

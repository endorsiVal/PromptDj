/**
 * Zero-dependency JSON-RPC 2.0 MCP server protocol implementation for PromptDj.
 *
 * Supports both NDJSON and Content-Length framing, protocol versions
 * 2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05, and the official
 * `io.modelcontextprotocol/ui` + `com.google.antigravity/ui` MCP App extensions.
 */
import { PALETTES, PRESETS, SOURCES } from '../core/config.mjs';
import { buildStudioHtml } from './studio_html.mjs';

export const STUDIO_RESOURCE_URI = 'ui://prompt-dj/studio.html';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

export function buildToolDefinitions() {
  return [
    {
      name: 'open_studio',
      title: 'PromptDj Studio',
      description:
        'Open the interactive PromptDj Studio visualizer and macOS system audio control deck inside Antigravity. Optionally apply a preset, palette, or audio source first.',
      inputSchema: {
        type: 'object',
        properties: {
          preset: { type: 'string', enum: [...PRESETS], description: 'Optional visualizer preset to apply.' },
          palette: { type: 'string', enum: [...PALETTES], description: 'Optional color palette to apply.' },
          source: { type: 'string', enum: [...SOURCES], description: 'Optional audio source to apply.' },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: STUDIO_RESOURCE_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'PromptDj Studio', tabKey: 'resourceUri' },
            { type: 'global', title: 'PromptDj Studio' },
          ],
        },
      },
    },
    {
      name: 'get_status',
      title: 'Get PromptDj Status',
      description:
        'Inspect live macOS audio capture state, helper readiness, CDP snow-bar connection status, and active PromptDj visualizer settings.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'configure',
      title: 'Configure PromptDj',
      description:
        'Update PromptDj visualizer settings live (preset, palette, audio source, sensitivity, snow sparks, year-round rim, or pause/resume).',
      inputSchema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'Enable or pause visualization.' },
          preset: { type: 'string', enum: [...PRESETS], description: 'Visualizer preset.' },
          palette: { type: 'string', enum: [...PALETTES], description: 'Color palette.' },
          source: { type: 'string', enum: [...SOURCES], description: 'Audio input source.' },
          sensitivity: { type: 'number', minimum: 0.4, maximum: 2.6, description: 'Visual gain multiplier (0.4 - 2.6).' },
          snowParticles: { type: 'boolean', description: 'Toggle drifting snow sparks and beat bursts.' },
          keepBarWhenSnowOff: { type: 'boolean', description: 'Render frost rim even when Seasonal Snow is disabled.' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'setup_macos',
      title: 'Set Up macOS Audio & Snow Bar',
      description:
        'Provision or repair the native macOS Core Audio helper, open System Settings audio privacy, restart audio capture, or create/remove the zero-patch Prompt Snow Bar launcher.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'provision_audio',
              'open_audio_settings',
              'restart_audio',
              'enable_snow_bar',
              'remove_snow_bar_launcher',
            ],
            description: 'Setup or recovery action to run.',
          },
          watcher: {
            type: 'boolean',
            description: 'When action is enable_snow_bar on macOS, install the opt-in 0%-CPU LaunchAgent watcher.',
          },
          force: {
            type: 'boolean',
            description: 'Force rebuilding the macOS helper or creating launcher even if another CDP patch exists.',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    {
      name: 'poll_frame',
      title: 'Poll Visualizer Frame',
      description: 'App-only helper returning the latest compact 48-band FFT frame and PromptDj status for the Studio UI.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
  ];
}

export function buildResourceDefinitions() {
  return [
    {
      uri: STUDIO_RESOURCE_URI,
      name: 'prompt-dj-studio',
      title: 'PromptDj Studio',
      description: 'Interactive audio snow bar visualizer and macOS setup UI.',
      mimeType: MCP_APP_MIME,
      _meta: {
        ui: { prefersBorder: false },
      },
    },
  ];
}

function summarizeState(state) {
  if (!state) return 'PromptDj state unavailable.';
  const cfg = state.config || {};
  const st = state.status || {};
  const cdp = state.cdp || {};
  const sr = st.sampleRate ? ` ${Math.round(st.sampleRate / 1000)}kHz` : '';
  const audioLine = `Audio: ${st.state || 'idle'} (${st.backend || 'none'}${sr})`;
  const cdpLine = `Snow Bar CDP: ${cdp.connected ? `connected (${cdp.targetCount} target(s))` : cdp.available ? 'detected (standby)' : 'not enabled'}`;
  const cfgLine = `Preset: ${cfg.preset || 'drift'} | Palette: ${cfg.palette || 'frost'} | Source: ${cfg.source || 'auto'} | Enabled: ${cfg.enabled !== false}`;
  const hintLine = st.hint ? `\nHint: ${st.hint}` : '';
  return `PromptDj v${state.version || '2.0.0'} (${state.platform || process.platform})\n${audioLine}\n${cdpLine}\n${cfgLine}${hintLine}`;
}

export function encodeMessage(payload, mode = 'ndjson') {
  const s = JSON.stringify(payload);
  if (mode === 'lsp') {
    return `Content-Length: ${Buffer.byteLength(s, 'utf8')}\r\n\r\n${s}`;
  }
  return `${s}\n`;
}

export function createMessageFramer(onMessage) {
  let raw = Buffer.alloc(0);
  let framing = 'ndjson';

  return function push(chunk) {
    raw = Buffer.concat([raw, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    while (raw.length > 0) {
      const preview = raw.subarray(0, Math.min(raw.length, 64)).toString('utf8');
      if (/^Content-Length:/i.test(preview.trimStart())) {
        framing = 'lsp';
        const sepIdx = raw.indexOf('\r\n\r\n');
        const lfIdx = sepIdx < 0 ? raw.indexOf('\n\n') : -1;
        const headerEnd = sepIdx >= 0 ? sepIdx : lfIdx;
        const sepLen = sepIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) return;
        const header = raw.subarray(0, headerEnd).toString('utf8');
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          raw = raw.subarray(headerEnd + sepLen);
          continue;
        }
        const total = headerEnd + sepLen + Number(m[1]);
        if (raw.length < total) return;
        const body = raw.subarray(headerEnd + sepLen, total).toString('utf8');
        raw = raw.subarray(total);
        try {
          const parsed = JSON.parse(body);
          for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
            onMessage(item, 'lsp');
          }
        } catch {
          // Ignore malformed frame
        }
        continue;
      }

      const nl = raw.indexOf(0x0a);
      if (nl < 0) return;
      const line = raw.subarray(0, nl).toString('utf8').trim();
      raw = raw.subarray(nl + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
          onMessage(item, framing);
        }
      } catch {
        // Ignore malformed line
      }
    }
  };
}

export function createMcpProtocolHandler({ controller, version = '2.0.0' }) {
  const studioHtml = buildStudioHtml({ version });
  const tools = buildToolDefinitions();
  const resources = buildResourceDefinitions();

  async function callTool(name, args = {}) {
    if (name === 'open_studio') {
      const patch = {};
      if (args.preset && PRESETS.includes(args.preset)) patch.preset = args.preset;
      if (args.palette && PALETTES.includes(args.palette)) patch.palette = args.palette;
      if (args.source && SOURCES.includes(args.source)) {
        patch.source = args.source;
        patch.enabled = args.source !== 'off';
      }
      const state = Object.keys(patch).length > 0 ? await controller.setConfig(patch) : await controller.getState();
      return {
        content: [{ type: 'text', text: `Opened PromptDj Studio.\n${summarizeState(state)}` }],
        structuredContent: state,
      };
    }

    if (name === 'get_status') {
      const state = await controller.getState();
      return {
        content: [{ type: 'text', text: summarizeState(state) }],
        structuredContent: state,
      };
    }

    if (name === 'configure') {
      const state = await controller.setConfig(args || {});
      return {
        content: [{ type: 'text', text: `Updated PromptDj configuration.\n${summarizeState(state)}` }],
        structuredContent: state,
      };
    }

    if (name === 'setup_macos') {
      const res = await controller.setupMacos(args || {});
      const state = res.state || (await controller.getState());
      const msg = res.message || res.error || `Completed ${String(args?.action || 'setup_macos')}.`;
      return {
        content: [{ type: 'text', text: `${msg}\n${summarizeState(state)}` }],
        structuredContent: { ...res, state },
        isError: res.ok === false,
      };
    }

    if (name === 'poll_frame') {
      const snap = await controller.getLatestFrame();
      const summary = snap.active
        ? `Frame active (${snap.status?.state || 'listening'}, rms=${Math.round((snap.frame?.rms || 0) * 100)}%)`
        : `Frame idle (${snap.status?.state || 'idle'})`;
      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: snap,
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown tool: ${String(name)}` }],
    };
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const method = String(msg.method || '');
    if (!hasId || method.startsWith('notifications/')) {
      return null;
    }

    const id = msg.id;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

    try {
      if (method === 'initialize') {
        const requested = String(params.protocolVersion || '').trim();
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { listChanged: false },
            },
            serverInfo: {
              name: 'prompt-dj',
              version,
            },
          },
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools } };
      }

      if (method === 'tools/call') {
        const result = await callTool(String(params.name || ''), params.arguments || {});
        return { jsonrpc: '2.0', id, result };
      }

      if (method === 'resources/list') {
        return { jsonrpc: '2.0', id, result: { resources } };
      }

      if (method === 'resources/templates/list') {
        return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
      }

      if (method === 'resources/read') {
        if (String(params.uri || '') !== STUDIO_RESOURCE_URI) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32002, message: `Resource not found: ${String(params.uri || '')}` },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: STUDIO_RESOURCE_URI,
                mimeType: MCP_APP_MIME,
                text: studioHtml,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        };
      }

      if (method === 'prompts/list') {
        return { jsonrpc: '2.0', id, result: { prompts: [] } };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err.message || 'Internal error' },
      };
    }
  }

  return { handleMessage, tools, resources, studioHtml };
}

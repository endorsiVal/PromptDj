---
name: prompt-dj
description: >-
  Open PromptDj Studio, customize presets and palettes, inspect macOS Core Audio
  status, or activate the Antigravity prompt snow bar audio visualizer. Use when
  the user asks about PromptDj, audio visualization, snow bar effects, or macOS
  System Audio Recording permissions.
---

# PromptDj Management

PromptDj turns Antigravity's seasonal snow bar above the prompt composer (`[data-testid="holiday-snow-overlay"]`) into a fluid, real-time macOS system audio visualizer — and also ships **PromptDj Studio** (`open_studio`), an interactive side-panel and full-width MCP App that works immediately on install with zero manual setup.

All audio analysis happens strictly in memory inside a tiny headless macOS helper (`PromptDjAudio.app` stored persistently in `${PLUGIN_DATA}` so TCC permissions survive plugin updates) with **zero** recordings, **zero** open TCP ports, and **zero** `.asar` patching.

## Preferred MCP Tools

Use PromptDj's built-in MCP tools whenever possible:

1. **`open_studio`** — Opens the interactive **PromptDj Studio** live visualizer and macOS control deck inside Antigravity. Optionally accepts `preset`, `palette`, and `source`.
2. **`get_status`** — Returns audio capture state (`listening`, `provisioning_audio`, `permission_needed`, `demo`), active backend/sample rate, helper readiness, CDP snow-bar status, and current config.
3. **`configure`** — Live-updates visualizer settings:
   - `preset`: `"drift"` | `"flurry"` | `"aurora"` | `"pulse"`
   - `palette`: `"frost"` | `"aurora"` | `"prism"` | `"ember"` | `"match"`
   - `source`: `"auto"` | `"system"` | `"demo"` | `"off"`
   - `sensitivity`: `0.4` – `2.6` (default `1.15`)
   - `snowParticles`: `true` | `false`
   - `keepBarWhenSnowOff`: `true` | `false`
   - `enabled`: `true` | `false`
4. **`setup_macos`** — Runs one-click setup or recovery:
   - `action: "provision_audio"` (compiles or downloads SHA-256-verified `PromptDjAudio.app` into `${PLUGIN_DATA}`; pass `force: true` to rebuild)
   - `action: "open_audio_settings"` (opens **System Settings → Privacy & Security → Screen & System Audio Recording**)
   - `action: "restart_audio"` (retries live capture)
   - `action: "enable_snow_bar"` (creates zero-patch `~/Applications/Antigravity (PromptDj).app`; pass `watcher: true` for opt-in 0%-CPU LaunchAgent watcher)
   - `action: "remove_snow_bar_launcher"` (cleanly removes launcher/watcher)

## macOS Audio Permission Troubleshooting

1. PromptDj automatically builds or downloads `PromptDjAudio.app` on first macOS startup (no CLI commands needed).
2. If status reports **`permission_needed`**, call `setup_macos` with `action: "open_audio_settings"` and guide the user to toggle **PromptDj Audio** on.
3. Once toggled on, `PromptDjAudio.app` retries automatically every 5 seconds and reconnects without restarting Antigravity (or call `setup_macos` with `action: "restart_audio"` for an immediate retry).
4. On Linux/Windows (or if macOS helper setup is temporarily unavailable), PromptDj smoothly runs in **Demo** groove mode.

## CLI Fallback (Optional)

From the installed plugin directory (`~/.gemini/config/plugins/prompt-dj`):
- `node scripts/install.mjs --status` — inspect diagnostics JSON
- `node scripts/enable_cdp.mjs --remove` — remove optional snow-bar launcher/watcher

---
name: prompt-dj
description: >-
  Set up, customize, inspect, or troubleshoot PromptDj — the Antigravity snow bar
  audio visualizer powered by native macOS Core Audio Process Taps. Use when the
  user asks to configure PromptDj, switch presets/palettes, build the macOS audio
  helper, enable CDP launching, or debug audio capture permissions.
---

# PromptDj Management

PromptDj turns Antigravity's seasonal snow bar above the prompt composer (`[data-testid="holiday-snow-overlay"]`) into a fluid, real-time audio visualizer — and automatically renders a matching frost rim even when Seasonal Touches is turned off or past January 1, 2027.

All audio analysis happens strictly in memory inside a tiny headless macOS helper (`PromptDjAudio.app`) with **zero** recordings, **zero** network traffic, and **zero** `.asar` patching.

## Commands

Run from `~/.gemini/config/plugins/prompt-dj` (or the repository root):

1. **Check status** (installation, CDP endpoint, audio helper, saved config):
   ```bash
   node scripts/install.mjs --status
   ```
2. **Build or download the macOS audio helper (`PromptDjAudio.app`)**:
   ```bash
   node scripts/build-audio.mjs
   ```
   Pass `--universal` to compile an `arm64` + `x86_64` binary, or `--download` to fetch the prebuilt release archive without Xcode Command Line Tools.
3. **Enable zero-patch CDP launching** (one-time):
   ```bash
   node scripts/enable_cdp.mjs
   ```
   Creates `~/Applications/Antigravity (PromptDj).app`. Users who prefer clicking the regular Dock icon can opt into the 0%-CPU LaunchAgent watcher with `--watcher`. Undo anytime with `--remove`.
4. **Update visualizer settings** in `~/.gemini/antigravity/sidecar_data/prompt-dj/bridge/data/config.json`:
   - `preset`: `"drift"` | `"flurry"` | `"aurora"` | `"pulse"`
   - `palette`: `"frost"` | `"aurora"` | `"prism"` | `"ember"` | `"match"`
   - `source`: `"auto"` | `"system"` | `"demo"` | `"off"`
   - `sensitivity`: `0.4` – `2.6` (default `1.15`)
   - `snowParticles`: `true` | `false`
   - `keepBarWhenSnowOff`: `true` | `false`

## macOS Audio Permission Troubleshooting

If PromptDj shows **Grant Audio**:
1. Open **System Settings → Privacy & Security → Screen & System Audio Recording**.
   (Direct shortcut: `open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"`)
2. Enable **PromptDj Audio** (`PromptDjAudio.app`).
3. Toggle the plugin off and on under **Plugins → Installed**, or restart Antigravity.

If no audio helper is built yet (or on Linux/Windows), PromptDj smoothly runs in **Demo** groove mode so the visualizer can still be previewed immediately.

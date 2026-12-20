/**
 * PromptDj shared configuration, preset definitions, and validation.
 * Zero external dependencies.
 */

export const PLUGIN_NAME = 'prompt-dj';
export const PLUGIN_DISPLAY_NAME = 'PromptDj';
export const BAND_COUNT = 48;

export const PRESETS = Object.freeze(['drift', 'flurry', 'aurora', 'pulse']);
export const PRESET_LABELS = Object.freeze({
  drift: 'Drift',
  flurry: 'Flurry',
  aurora: 'Aurora',
  pulse: 'Pulse',
});

export const PALETTES = Object.freeze(['match', 'frost', 'aurora', 'prism', 'ember']);
export const PALETTE_LABELS = Object.freeze({
  match: 'Theme',
  frost: 'Frost',
  aurora: 'Aurora',
  prism: 'Prism',
  ember: 'Ember',
});

export const SOURCES = Object.freeze(['auto', 'system', 'demo', 'off']);
export const SOURCE_LABELS = Object.freeze({
  auto: 'Auto',
  system: 'System',
  demo: 'Demo',
  off: 'Off',
});

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  preset: 'drift',
  palette: 'frost',
  source: 'auto',
  sensitivity: 1.15,
  snowParticles: true,
  keepBarWhenSnowOff: true,
  idleOpacity: 0.72,
  fpsCap: 60,
});

export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_CONFIG.enabled;
  const preset = PRESETS.includes(input.preset) ? input.preset : DEFAULT_CONFIG.preset;
  const palette = PALETTES.includes(input.palette) ? input.palette : DEFAULT_CONFIG.palette;
  const source = SOURCES.includes(input.source) ? input.source : DEFAULT_CONFIG.source;
  const sensitivityNum = Number(input.sensitivity);
  const sensitivity = Number.isFinite(sensitivityNum)
    ? Math.max(0.4, Math.min(2.6, Math.round(sensitivityNum * 100) / 100))
    : DEFAULT_CONFIG.sensitivity;
  const snowParticles = typeof input.snowParticles === 'boolean'
    ? input.snowParticles
    : DEFAULT_CONFIG.snowParticles;
  const keepBarWhenSnowOff = typeof input.keepBarWhenSnowOff === 'boolean'
    ? input.keepBarWhenSnowOff
    : DEFAULT_CONFIG.keepBarWhenSnowOff;
  const idleOpacityNum = Number(input.idleOpacity);
  const idleOpacity = Number.isFinite(idleOpacityNum)
    ? Math.max(0.0, Math.min(1.0, Math.round(idleOpacityNum * 100) / 100))
    : DEFAULT_CONFIG.idleOpacity;
  const fpsNum = Number(input.fpsCap);
  const fpsCap = Number.isFinite(fpsNum) ? Math.max(24, Math.min(120, Math.round(fpsNum))) : DEFAULT_CONFIG.fpsCap;

  return {
    enabled,
    preset,
    palette,
    source,
    sensitivity,
    snowParticles,
    keepBarWhenSnowOff,
    idleOpacity,
    fpsCap,
  };
}

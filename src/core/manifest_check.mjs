/**
 * Strict offline validator for PromptDj's Antigravity plugin manifest,
 * sidecar configuration, skill frontmatter, logo asset, and security invariants.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;
const ALLOWED_MANIFEST_KEYS = new Set([
  '$schema',
  'name',
  'displayName',
  'description',
  'version',
  'disabled',
  'logo',
  'suggestedPrompts',
  'skills',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
]);

export function validatePluginDir(pluginRoot) {
  const root = resolve(pluginRoot);
  const errors = [];
  const warnings = [];

  const manifestPath = join(root, 'plugin.json');
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: ['Missing plugin.json at plugin root'], warnings };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return { ok: false, errors: [`Invalid plugin.json JSON: ${err.message}`], warnings };
  }

  for (const key of Object.keys(manifest)) {
    if (!ALLOWED_MANIFEST_KEYS.has(key)) {
      errors.push(`Unknown plugin.json field: ${key}`);
    }
  }

  if (typeof manifest.name !== 'string' || !KEBAB_RE.test(manifest.name)) {
    errors.push('plugin.json name must be lowercase kebab-case');
  }
  if (!manifest.displayName || typeof manifest.displayName !== 'string') {
    warnings.push('Missing displayName in plugin.json');
  } else if (/^(Antigravity|Gemini|Claude|Cursor)\b/i.test(manifest.displayName)) {
    warnings.push('displayName should not be prefixed with Antigravity/Gemini/Claude/Cursor');
  }
  if (!manifest.version || !SEMVER_RE.test(String(manifest.version))) {
    warnings.push('version should follow semantic versioning (MAJOR.MINOR.PATCH)');
  }
  if (!manifest.description || String(manifest.description).length < 20) {
    warnings.push('description should be a concise 1-2 sentence summary');
  }
  if (Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length > 3) {
    errors.push('suggestedPrompts supports at most 3 items');
  }
  if (manifest.homepage && !String(manifest.homepage).startsWith('https://')) {
    errors.push('homepage must use https://');
  }
  if (manifest.repository && typeof manifest.repository === 'string' && !manifest.repository.startsWith('https://')) {
    errors.push('repository URL must use https://');
  }
  if (manifest.logo) {
    const logoPath = join(root, manifest.logo);
    if (!existsSync(logoPath)) {
      errors.push(`logo file missing: ${manifest.logo}`);
    }
  } else {
    warnings.push('Missing logo path in plugin.json');
  }

  // Validate sidecar.json
  const sidecarPath = join(root, 'sidecars', 'bridge', 'sidecar.json');
  if (!existsSync(sidecarPath)) {
    errors.push('Missing sidecars/bridge/sidecar.json');
  } else {
    try {
      const sc = JSON.parse(readFileSync(sidecarPath, 'utf8'));
      if (!sc.command && !sc.builtin) {
        errors.push('sidecar.json must declare command or builtin');
      }
      if (sc.command && sc.builtin) {
        errors.push('sidecar.json cannot set both command and builtin');
      }
      const entry = Array.isArray(sc.args) && sc.args[0] ? join(root, 'sidecars', 'bridge', sc.args[0]) : null;
      if (entry && !existsSync(entry)) {
        errors.push(`sidecar entrypoint missing: ${sc.args[0]}`);
      }
    } catch (err) {
      errors.push(`Invalid sidecar.json: ${err.message}`);
    }
  }

  // Validate skill frontmatter
  const skillPath = join(root, 'skills', 'prompt-dj', 'SKILL.md');
  if (existsSync(skillPath)) {
    const text = readFileSync(skillPath, 'utf8');
    if (!/^---\r?\n[\s\S]*?\bname:\s*prompt-dj\b[\s\S]*?\bdescription:\s*/m.test(text)) {
      errors.push('skills/prompt-dj/SKILL.md must have valid YAML frontmatter with name: prompt-dj and description');
    }
  } else {
    warnings.push('Missing skills/prompt-dj/SKILL.md');
  }

  return { ok: errors.length === 0, errors, warnings, manifest };
}

/**
 * Strict offline validator aligned with Antigravity's official plugin schema
 * (`https://antigravity.google/schemas/v1/plugin.json`) and Marketplace
 * pre-publish checklist (`https://antigravity.google/docs/build-plugins`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;
const FORBIDDEN_PREFIX_RE = /^(Antigravity|Gemini|Claude|Cursor)\b/i;
const LOGO_PATH_RE = /^(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/)\S.*\.([Pp][Nn][Gg]|[Ss][Vv][Gg]|[Jj][Pp][Ee]?[Gg]|[Ww][Ee][Bb][Pp])$/;
const SECRET_RE = /(clientSecret|PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,})/i;

const ALLOWED_MANIFEST_KEYS = new Set([
  '$schema',
  'name',
  'displayName',
  'display_name',
  'description',
  'version',
  'disabled',
  'logo',
  'suggestedPrompts',
  'suggested_prompts',
  'skills',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
]);

const FORBIDDEN_OR_SHADOWED_PATHS = [
  '.mcp.json',
  'mcp.json',
  'AGENTS.md',
  'GEMINI.md',
  join('hooks', 'hooks.json'),
  'commands',
  'sidecars',
];

function parseSkillFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const block = m[1];
  const nameMatch = block.match(/^name:\s*['"]?([^\r\n'"]+)['"]?\s*$/m);
  let description = '';
  const descSingle = block.match(/^description:\s*([^>|][^\r\n]*)$/m);
  const descBlock = block.match(/^description:\s*[>|]-?\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))+)/m);
  if (descBlock) {
    description = descBlock[1].replace(/^[ \t]+/gm, '').replace(/\r?\n/g, ' ').trim();
  } else if (descSingle) {
    description = descSingle[1].replace(/^['"]|['"]$/g, '').trim();
  }
  return { name: nameMatch ? nameMatch[1].trim() : '', description };
}

export function validatePluginDir(pluginRoot, { strict = false } = {}) {
  const root = resolve(pluginRoot);
  const errors = [];
  const warnings = [];

  // 1. Validate plugin.json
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
  } else if (FORBIDDEN_PREFIX_RE.test(manifest.name)) {
    warnings.push('plugin.json name should not lead with Antigravity/Gemini/Claude/Cursor');
  }

  if (!manifest.displayName || typeof manifest.displayName !== 'string') {
    warnings.push('Missing displayName in plugin.json');
  } else if (FORBIDDEN_PREFIX_RE.test(manifest.displayName)) {
    warnings.push('displayName should not be prefixed with Antigravity/Gemini/Claude/Cursor');
  }

  if (!manifest.version || !SEMVER_RE.test(String(manifest.version))) {
    warnings.push('version should follow semantic versioning (MAJOR.MINOR.PATCH)');
  }

  const descLen = typeof manifest.description === 'string' ? manifest.description.trim().length : 0;
  if (descLen < 20) {
    warnings.push('description should be a concise 1-2 sentence summary');
  } else if (descLen < 120 || descLen > 160) {
    warnings.push(`description length is ${descLen} chars (Marketplace recommends 120-160 chars)`);
  }

  if (Array.isArray(manifest.suggestedPrompts)) {
    if (manifest.suggestedPrompts.length > 3) {
      errors.push('suggestedPrompts supports at most 3 items');
    }
    for (const p of manifest.suggestedPrompts) {
      if (typeof p !== 'string' || !p.trim()) {
        errors.push('suggestedPrompts items must be non-empty strings');
      }
    }
  } else {
    warnings.push('Missing suggestedPrompts array in plugin.json');
  }

  if (!manifest.author) {
    warnings.push('Missing author in plugin.json');
  } else if (typeof manifest.author === 'object') {
    const allowedAuthorKeys = new Set(['name', 'email', 'url']);
    for (const k of Object.keys(manifest.author)) {
      if (!allowedAuthorKeys.has(k)) errors.push(`Unknown author field: ${k}`);
    }
  }

  if (manifest.homepage && !String(manifest.homepage).startsWith('https://')) {
    errors.push('homepage must use https://');
  }
  if (manifest.repository && typeof manifest.repository === 'string' && !manifest.repository.startsWith('https://')) {
    errors.push('repository URL must use https://');
  }

  if (manifest.logo) {
    if (!LOGO_PATH_RE.test(String(manifest.logo))) {
      errors.push(`Invalid logo path format: ${manifest.logo}`);
    } else {
      const logoPath = join(root, manifest.logo);
      if (!existsSync(logoPath)) {
        errors.push(`logo file missing: ${manifest.logo}`);
      } else if (String(manifest.logo).toLowerCase().endsWith('.svg')) {
        const svg = readFileSync(logoPath, 'utf8');
        const vb = svg.match(/viewBox\s*=\s*["']\s*0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*["']/i);
        if (!vb || Number(vb[1]) !== Number(vb[2]) || Number(vb[1]) < 128) {
          warnings.push('SVG logo should have a 1:1 square viewBox >= 128x128');
        }
      }
    }
  } else {
    warnings.push('Missing logo path in plugin.json');
  }

  // 2. Require README.md at plugin root for Marketplace detail view
  if (!existsSync(join(root, 'README.md'))) {
    warnings.push('Missing README.md at plugin root (shown in Marketplace detail view)');
  }

  // 3. Validate mcp_config.json (Marketplace-distributed lifecycle host)
  const mcpConfigPath = join(root, 'mcp_config.json');
  if (!existsSync(mcpConfigPath)) {
    errors.push('Missing mcp_config.json at plugin root');
  } else {
    const rawMcp = readFileSync(mcpConfigPath, 'utf8');
    if (SECRET_RE.test(rawMcp)) {
      errors.push('mcp_config.json must not contain plaintext secrets');
    }
    let mcpCfg;
    try {
      mcpCfg = JSON.parse(rawMcp);
    } catch (err) {
      errors.push(`Invalid mcp_config.json: ${err.message}`);
      mcpCfg = null;
    }
    if (mcpCfg) {
      if (Object.prototype.hasOwnProperty.call(mcpCfg, 'variables')) {
        errors.push('variables must be scoped inside mcpServers.<server>.variables, not at root of mcp_config.json');
      }
      if (!mcpCfg.mcpServers || typeof mcpCfg.mcpServers !== 'object' || Object.keys(mcpCfg.mcpServers).length === 0) {
        errors.push('mcp_config.json must declare at least one entry in mcpServers');
      } else {
        for (const [serverKey, srv] of Object.entries(mcpCfg.mcpServers)) {
          if (!srv || typeof srv !== 'object') {
            errors.push(`mcpServers.${serverKey} must be an object`);
            continue;
          }
          if (srv.env && typeof srv.env === 'object') {
            if (Object.prototype.hasOwnProperty.call(srv.env, 'PLUGIN_ROOT')) {
              errors.push(`mcpServers.${serverKey}.env must not duplicate PLUGIN_ROOT`);
            }
            if (Object.prototype.hasOwnProperty.call(srv.env, 'PLUGIN_DATA')) {
              errors.push(`mcpServers.${serverKey}.env must not duplicate PLUGIN_DATA`);
            }
          }
          if (srv.command && Array.isArray(srv.args)) {
            for (const arg of srv.args) {
              if (typeof arg === 'string' && arg.includes('${PLUGIN_ROOT}/')) {
                const rel = arg.split('${PLUGIN_ROOT}/')[1];
                const resolved = join(root, rel);
                if (!existsSync(resolved)) {
                  errors.push(`mcpServers.${serverKey} references missing file: ${rel}`);
                } else if (rel.startsWith('scripts/')) {
                  const mode = statSync(resolved).mode;
                  if ((mode & 0o111) === 0) {
                    errors.push(`Script referenced by mcpServers.${serverKey} must be executable (0755): ${rel}`);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // 4. Verify all scripts/ files retain executable bit (0755) for Marketplace bundles
  const scriptsDir = join(root, 'scripts');
  if (existsSync(scriptsDir)) {
    for (const entry of readdirSync(scriptsDir)) {
      const full = join(scriptsDir, entry);
      const st = statSync(full);
      if (st.isFile() && (st.mode & 0o111) === 0) {
        errors.push(`scripts/${entry} must be executable (chmod 0755)`);
      }
    }
  }

  // 5. Validate skills/<dir>/SKILL.md frontmatter
  const skillsDir = join(root, 'skills');
  if (existsSync(skillsDir)) {
    for (const dirName of readdirSync(skillsDir)) {
      const skillDir = join(skillsDir, dirName);
      if (!statSync(skillDir).isDirectory()) continue;
      const skillPath = join(skillDir, 'SKILL.md');
      if (!existsSync(skillPath)) {
        warnings.push(`skills/${dirName} is missing SKILL.md`);
        continue;
      }
      const fm = parseSkillFrontmatter(readFileSync(skillPath, 'utf8'));
      if (!fm) {
        errors.push(`skills/${dirName}/SKILL.md is missing valid YAML frontmatter`);
        continue;
      }
      if (fm.name !== dirName) {
        errors.push(`skills/${dirName}/SKILL.md frontmatter name "${fm.name}" must match folder name "${dirName}"`);
      }
      if (!fm.description || fm.description.length > 1024) {
        errors.push(`skills/${dirName}/SKILL.md description must be 1-1,024 characters`);
      }
    }
  } else {
    warnings.push('Missing skills/ directory');
  }

  // 6. Flag ignored/shadowed/non-Marketplace paths
  for (const rel of FORBIDDEN_OR_SHADOWED_PATHS) {
    if (existsSync(join(root, rel))) {
      warnings.push(`Unexpected non-Marketplace or shadowed path present: ${rel}`);
    }
  }

  const ok = errors.length === 0 && (!strict || warnings.length === 0);
  return { ok, errors, warnings, manifest };
}

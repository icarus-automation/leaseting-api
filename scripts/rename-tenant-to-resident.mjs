#!/usr/bin/env node
/**
 * Renames the person record Tenant to Resident.
 * Leaves organization isolation names (TenantPrismaService, tenant_isolation, tenant-owned) alone.
 * Leaves user-facing rental words (page title Tenants, column Tenant) alone.
 * Role slug, routes, permission keys, and field names change.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const SHIELDS = [
  'runInTenantTransaction',
  'TenantPrismaService',
  'withTenantContext',
  'TenantClient',
  'tenant-policies',
  'tenant_isolation',
  'tenant-prisma',
  'tenant-context',
  'tenant-scoped',
  'tenant-owned',
  'across tenants',
  'tenantPrisma',
  'TenantDb',
].sort((a, b) => b.length - a.length);

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', '.angular', '.audit']);
const SKIP_BASENAMES = new Set([
  'tenant-prisma.service.ts',
  'tenant-context.ts',
  'tenant-policies.sql',
  'tenant-policies.spec.ts',
  'rename-tenant-to-resident.mjs',
  'copy-glossary.json',
  'CONTEXT.md',
]);
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.html', '.prisma', '.sql', '.json', '.md', '.css', '.scss']);

function applyCase(match) {
  const base = match.toLowerCase() === 'tenants' ? 'residents' : 'resident';
  if (match === match.toUpperCase()) return base.toUpperCase();
  if (match[0] === match[0].toUpperCase()) return base[0].toUpperCase() + base.slice(1);
  return base;
}

function replaceTenantWords(text) {
  // The plural match must stop at the next letter, or TenantScope loses the S and becomes Residentscope.
  return text.replace(/tenants(?![A-Za-z])|tenant/gi, (match, offset, full) => {
    if ((full[offset + match.length] ?? '') === '@') return match;
    return applyCase(match);
  });
}

function transformProse(text) {
  let out = text.replaceAll('Tenant app login', 'Resident app login');
  out = out.replace(/\b(?=[A-Za-z0-9-]*tenant)(?=[A-Za-z0-9-]*-)[A-Za-z0-9-]+\b/gi, (match) => replaceTenantWords(match));
  out = out.replace(/\b[A-Za-z_]*tenants?[A-Za-z0-9_]*\b/gi, (match) => {
    if (/^tenants?$/i.test(match)) return match;
    return replaceTenantWords(match);
  });
  out = out.replace(/\/tenants\b/g, '/residents');
  out = out.replace(/\btenants:/g, 'residents:');
  return out;
}

function transformStringBody(body) {
  if (body === 'Tenant' || body === 'Tenants') return body;
  if (/\s/.test(body)) return transformProse(body);
  return replaceTenantWords(body);
}

function endOfSimpleString(text, start) {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === quote) return i + 1;
    if (text[i] === '\n') return i;
  }
  return text.length;
}

function matchBrace(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      i = endOfString(text, i) - 1;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

function endOfString(text, start) {
  if (text[start] !== '`') return endOfSimpleString(text, start);
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '`') return i + 1;
    if (text[i] === '$' && text[i + 1] === '{') i = matchBrace(text, i + 1) - 1;
  }
  return text.length;
}

function nextSpecial(text, start) {
  for (let i = start; i < text.length; i++) {
    if (text.startsWith('//', i) || text.startsWith('/*', i)) return i;
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') return i;
  }
  return text.length;
}

function transformTemplate(text, start) {
  let out = '`';
  let i = start + 1;
  let staticBuf = '';
  const flush = () => {
    out += transformStringBody(staticBuf);
    staticBuf = '';
  };
  while (i < text.length) {
    if (text[i] === '\\') {
      staticBuf += text[i] + (text[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (text[i] === '`') {
      flush();
      return { text: `${out}\``, end: i + 1 };
    }
    if (text[i] === '$' && text[i + 1] === '{') {
      flush();
      const close = matchBrace(text, i + 1);
      out += transformCode(text.slice(i, close));
      i = close;
      continue;
    }
    staticBuf += text[i];
    i += 1;
  }
  flush();
  return { text: out, end: i };
}

function transformCode(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += replaceTenantWords(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += replaceTenantWords(text.slice(i, stop));
      i = stop;
      continue;
    }
    const c = text[i];
    if (c === "'" || c === '"') {
      const end = endOfSimpleString(text, i);
      const raw = text.slice(i, end);
      const quote = raw[0];
      const closed = raw.endsWith(quote) && raw.length > 1;
      const body = closed ? raw.slice(1, -1) : raw.slice(1);
      out += quote + transformStringBody(body) + (closed ? quote : '');
      i = end;
      continue;
    }
    if (c === '`') {
      const parsed = transformTemplate(text, i);
      out += parsed.text;
      i = parsed.end;
      continue;
    }
    const next = nextSpecial(text, i);
    out += replaceTenantWords(text.slice(i, next));
    i = next;
  }
  return out;
}

function matchParen(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      i = endOfString(text, i) - 1;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

function transformHtmlText(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('{{', i)) {
      const end = text.indexOf('}}', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += transformCode(text.slice(i, stop));
      i = stop;
      continue;
    }
    const kw = text.slice(i).match(/^@(if|else if|for|switch|case|empty|defer|let)\b/);
    if (kw) {
      let j = i + kw[0].length;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === '(') {
        const close = matchParen(text, j);
        out += transformCode(text.slice(i, close));
        i = close;
        continue;
      }
      out += kw[0];
      i += kw[0].length;
      continue;
    }
    let end = text.length;
    const nextInterp = text.indexOf('{{', i);
    const nextAt = text.indexOf('@', i + 1);
    if (nextInterp >= 0) end = Math.min(end, nextInterp);
    if (nextAt >= 0) end = Math.min(end, nextAt);
    out += text.slice(i, end).replaceAll('Tenant app login', 'Resident app login');
    i = end;
  }
  return out;
}

function transformAttrValue(name, body) {
  if (body === 'Tenant' || body === 'Tenants') return body;
  const bareName = name.replace(/[[\]()*#@]/g, '').toLowerCase();
  const binding = name.startsWith('[') || name.startsWith('(') || name.startsWith('*') || name.startsWith('#') || name.startsWith('@');
  const codeish = binding || ['class', 'id', 'for', 'form', 'inputid', 'formcontrolname'].includes(bareName);
  if (!codeish && /\s/.test(body)) return transformProse(body);
  if (/\s/.test(body)) return transformCode(body);
  return replaceTenantWords(body);
}

function transformAttrs(rest) {
  let out = '';
  let i = 0;
  while (i < rest.length) {
    const ws = /^\s+/.exec(rest.slice(i));
    if (ws) {
      out += ws[0];
      i += ws[0].length;
    }
    if (i >= rest.length) break;
    const nameMatch = /^[^\s=]+/.exec(rest.slice(i));
    if (!nameMatch) {
      out += rest.slice(i);
      break;
    }
    const name = nameMatch[0];
    i += name.length;
    out += replaceTenantWords(name);
    if (rest[i] !== '=') continue;
    out += '=';
    i += 1;
    const quote = rest[i];
    if (quote === '"' || quote === "'") {
      const end = endOfSimpleString(rest, i);
      const closed = rest[end - 1] === quote;
      const body = rest.slice(i + 1, closed ? end - 1 : end);
      out += quote + transformAttrValue(name, body) + (closed ? quote : '');
      i = end;
    } else {
      const rawMatch = /^[^\s>]+/.exec(rest.slice(i));
      const raw = rawMatch ? rawMatch[0] : '';
      out += transformAttrValue(name, raw);
      i += raw.length;
    }
  }
  return out;
}

function transformTag(tag) {
  if (tag.startsWith('<!') || tag.startsWith('<?')) return tag;
  const match = /^<(\/?)([^\s/>]+)([\s\S]*?)(\/?)>$/.exec(tag);
  if (!match) return replaceTenantWords(tag);
  const [, slash, name, rest, selfClose] = match;
  return `<${slash}${replaceTenantWords(name)}${transformAttrs(rest)}${selfClose}>`;
}

function transformHtml(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i);
      const stop = end === -1 ? text.length : end + 3;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] === '<') {
      const end = text.indexOf('>', i);
      const stop = end === -1 ? text.length : end + 1;
      out += transformTag(text.slice(i, stop));
      i = stop;
      continue;
    }
    const end = text.indexOf('<', i);
    const stop = end === -1 ? text.length : end;
    out += transformHtmlText(text.slice(i, stop));
    i = stop;
  }
  return out;
}

function transformMarkdown(text) {
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts
    .map((part) => {
      if (part.startsWith('```')) {
        const fence = /^```[^\n]*\n?/.exec(part);
        const head = fence ? fence[0] : '```\n';
        const tail = part.endsWith('```') ? '```' : '';
        const inner = part.slice(head.length, tail ? -3 : undefined);
        return head + transformCode(inner) + tail;
      }
      if (part.startsWith('`') && part.endsWith('`')) return `\`${transformStringBody(part.slice(1, -1))}\``;
      return transformProse(part);
    })
    .join('');
}

function postPass(text, rel) {
  let out = text;
  out = out.replaceAll("entityType: 'Tenant'", "entityType: 'Resident'");
  out = out.replaceAll('entityType: "Tenant"', 'entityType: "Resident"');
  out = out.replaceAll("case 'Tenant':", "case 'Resident':");
  out = out.replaceAll('case "Tenant":', 'case "Resident":');
  out = out.replaceAll("roleName: 'Tenant'", "roleName: 'Resident'");
  out = out.replaceAll('roleName: "Tenant"', 'roleName: "Resident"');
  out = out.replaceAll("name: 'Tenant'", "name: 'Resident'");
  out = out.replaceAll('name: "Tenant"', 'name: "Resident"');
  out = out.replaceAll("menuFor('Tenant')", "menuFor('Resident')");
  out = out.replaceAll("cell('Tenant'", "cell('Resident'");
  const norm = rel.replaceAll('\\', '/');
  if (norm.endsWith('src/core/auth/permissions.ts')) {
    out = out.replace(
      "label: 'Tenant', description: 'Residence Care app only. Cannot be given to staff.'",
      "label: 'Resident', description: 'Residence Care app only. Cannot be given to staff.'",
    );
  }
  if (norm.endsWith('src/app/modules/settings/utils/member-access.util.ts')) {
    out = out.replace("resident: 'Tenant'", "resident: 'Resident'");
  }
  if (norm.endsWith('src/app/modules/settings/components/team-members/team-members.ts')) {
    out = out.replace("residents: 'residents'", "residents: 'tenants'");
  }
  return out;
}

function shield(text) {
  const slots = [];
  let out = text;
  for (let i = 0; i < SHIELDS.length; i += 1) {
    const phrase = SHIELDS[i];
    if (!out.includes(phrase)) continue;
    const token = `\u0000${i}\u0000`;
    out = out.split(phrase).join(token);
    slots.push([token, phrase]);
  }
  return { text: out, slots };
}

function restore(text, slots) {
  let out = text;
  for (const [token, phrase] of slots) out = out.split(token).join(phrase);
  return out;
}

function transformByExt(text, ext) {
  if (ext === '.html') return transformHtml(text);
  if (ext === '.md') return transformMarkdown(text);
  return transformCode(text);
}

function finish(text, ext, rel) {
  const shielded = shield(text);
  return postPass(restore(transformByExt(shielded.text, ext), shielded.slots), rel);
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    console.error(`self-test failed: ${label}`);
    console.error('--- actual ---');
    console.error(actual);
    console.error('--- expected ---');
    console.error(expected);
    process.exit(1);
  }
}

function selfTest() {
  const code = finish(
    [
      "import { TenantPrismaService } from './tenant-prisma.service';",
      "import { withTenantContext, type TenantClient, runInTenantTransaction } from './tenant-context';",
      'type TenantDb = ReturnType<typeof withTenantContext>;',
      'const tenantPrisma: TenantPrismaService = null;',
      'client.tenant.findFirst();',
      'assertTenant(tenantId);',
      'getAllTenants();',
      'type TenantScope = string;',
      'class TenantStepDTO {}',
      "const label = 'Tenant';",
      "const slug = 'tenant';",
      "const title = 'Tenants and leases';",
      "const login = 'Tenant app login. Send the email';",
      "const email = 'tenant@email.com';",
      "const perm = 'tenants:view';",
      "const route = '/tenants';",
      "const kind = { entityType: 'Tenant' };",
      '// For a new tenant-owned table, see tenant-policies.sql',
      'CREATE POLICY "tenant_isolation" ON "tenants"',
    ].join('\n'),
    '.ts',
    'sample.ts',
  );
  assertEqual(
    code,
    [
      "import { TenantPrismaService } from './tenant-prisma.service';",
      "import { withTenantContext, type TenantClient, runInTenantTransaction } from './tenant-context';",
      'type TenantDb = ReturnType<typeof withTenantContext>;',
      'const tenantPrisma: TenantPrismaService = null;',
      'client.resident.findFirst();',
      'assertResident(residentId);',
      'getAllResidents();',
      'type ResidentScope = string;',
      'class ResidentStepDTO {}',
      "const label = 'Tenant';",
      "const slug = 'resident';",
      "const title = 'Tenants and leases';",
      "const login = 'Resident app login. Send the email';",
      "const email = 'tenant@email.com';",
      "const perm = 'residents:view';",
      "const route = '/residents';",
      "const kind = { entityType: 'Resident' };",
      '// For a new tenant-owned table, see tenant-policies.sql',
      'CREATE POLICY "tenant_isolation" ON "residents"',
    ].join('\n'),
    'code',
  );

  const html = finish(
    [
      '<span>Turning one off leaves the tenant\'s lease and billing as they are.</span>',
      '@if (isTenants()) {',
      '<form id="tenant-login-form">',
      '<label for="tenant-login-tenant">Tenant</label>',
      '<p-select formControlName="tenantId" placeholder="Search active tenants by name" />',
      '</form>',
    ].join('\n'),
    '.html',
    'sample.html',
  );
  assertEqual(
    html,
    [
      '<span>Turning one off leaves the tenant\'s lease and billing as they are.</span>',
      '@if (isResidents()) {',
      '<form id="resident-login-form">',
      '<label for="resident-login-resident">Tenant</label>',
      '<p-select formControlName="residentId" placeholder="Search active tenants by name" />',
      '</form>',
    ].join('\n'),
    'html',
  );

  const nouns = finish(
    ["const AUDIENCE_NOUNS = {", "  residents: 'residents',", '};'].join('\n'),
    '.ts',
    'src/app/modules/settings/components/team-members/team-members.ts',
  );
  if (!nouns.includes("residents: 'tenants'")) {
    console.error('self-test failed: audience noun');
    console.error(nouns);
    process.exit(1);
  }
}

function walk(dir, acc = []) {
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      const rel = relative(dir, full);
      if (rel === join('prisma', 'migrations') || name === 'migrations' && dir.endsWith('prisma')) continue;
      walk(full, acc);
    } else if (st.size < 2_000_000) acc.push(full);
  }
  return acc;
}

function shouldSkipFile(root, file) {
  const rel = relative(root, file);
  if (rel.split(sep).includes('migrations') && rel.includes(`prisma${sep}migrations`)) return true;
  const base = rel.split(sep).pop();
  if (base === 'CONTEXT.md' || base === 'copy-glossary.json' || base === 'rename-tenant-to-resident.mjs') return true;
  if (base === 'tenant-prisma.service.ts' || base === 'tenant-context.ts') return true;
  return false;
}

function renameSegment(segment) {
  if (SKIP_BASENAMES.has(segment)) return segment;
  return replaceTenantWords(segment);
}

function applyRoot(root) {
  const files = walk(root).filter((file) => !shouldSkipFile(root, file));
  let changed = 0;
  for (const file of files) {
    const ext = file.slice(file.lastIndexOf('.'));
    if (!TEXT_EXT.has(ext)) continue;
    const before = readFileSync(file, 'utf8');
    if (before.includes('\u0000')) continue;
    const rel = relative(root, file);
    const after = finish(before, ext, rel);
    if (after !== before) {
      writeFileSync(file, after);
      changed += 1;
    }
  }

  const renames = [];
  for (const file of walk(root)) {
    const rel = relative(root, file);
    const nextRel = rel.split(sep).map(renameSegment).join(sep);
    if (nextRel !== rel) renames.push({ from: file, to: join(root, nextRel) });
  }
  const targets = new Set(renames.map((item) => item.to));
  if (targets.size !== renames.length) throw new Error(`rename collision under ${root}`);
  renames.sort((a, b) => b.from.length - a.from.length);
  for (const item of renames) {
    mkdirSync(dirname(item.to), { recursive: true });
    renameSync(item.from, item.to);
  }
  for (const item of renames) {
    let dir = dirname(item.from);
    while (dir.startsWith(root) && dir !== root) {
      try {
        rmdirSync(dir);
      } catch {
        break;
      }
      dir = dirname(dir);
    }
  }
  console.log(`${root}: rewrote ${changed} files, renamed ${renames.length} paths`);
}

selfTest();
const roots = process.argv.slice(2);
for (const root of roots) applyRoot(root);

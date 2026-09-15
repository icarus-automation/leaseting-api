#!/usr/bin/env bun
/**
 * HTTP harness for the Leaseting API verification skill.
 * Run from the repository root:
 *
 *   bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs <command>
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const skillDir = resolve(here, '..');
const repoRoot = resolve(skillDir, '../../..');
const runtimeDir = join(skillDir, 'runtime');
const instancePath = join(runtimeDir, 'instance.json');

const DEFAULT_PORT = 8000;
const DEFAULT_ORIGIN = 'http://localhost:4200';
const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 1_500;

const ACCOUNTS = {
  staff: {
    email: 'admin@leaseting.com',
    passwordEnv: 'SEED_PASSWORD',
    fallbackPassword: 'admin123',
  },
  admin: {
    email: 'admin@icarusautomation.com',
    passwordEnv: 'SEED_PASSWORD',
    fallbackPassword: 'admin123',
  },
  parking: {
    email: 'parkingattendant@leaseting.com',
    passwordEnv: 'SEED_PARKING_PASSWORD',
    fallbackPassword: 'parking123',
  },
};

function isSecretKey(key) {
  const k = key.toLowerCase();
  return (
    k.includes('authorization') ||
    k.includes('cookie') ||
    k.includes('password') ||
    k.includes('secret') ||
    k.includes('token')
  );
}

function usage(exitCode = 1) {
  const text = `Leaseting API verification harness. Run from the repository root.

Usage:
  bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs doctor
  bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs launch [--port 8000]
  bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-in --as staff|admin|parking [--out file]
  bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-out --as staff|admin|parking
  bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request METHOD PATH [--as staff|admin|parking] [--json k=v] [--body-file file.json] [--form k=v] [--expect-status N] [--out file]
  bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs cleanup

Prefer --json k=v over --body on Windows so the shell cannot mangle quotes.
--expect-status fails the process if the HTTP status differs. Without it, 4xx is still a captured result (exit 0).

Environment:
  VERIFY_BASE_URL   Default http://127.0.0.1:8000 (must match the launched PORT)
  VERIFY_ORIGIN     Origin header sent to Better Auth (default ${DEFAULT_ORIGIN})
  SEED_PASSWORD / SEED_PARKING_PASSWORD from the repo .env
`;
  console.error(text);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const positional = [];
  const flags = { form: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return value;
    };
    if (arg === '--as') flags.as = next();
    else if (arg === '--body') flags.body = next();
    else if (arg === '--body-file') flags.bodyFile = next();
    else if (arg === '--json') {
      flags.json = flags.json || [];
      flags.json.push(next());
    }
    else if (arg === '--out') flags.out = next();
    else if (arg === '--form') flags.form.push(next());
    else if (arg === '--port') flags.port = Number(next());
    else if (arg === '--expect-status') flags.expectStatus = Number(next());
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg.startsWith('--')) flags[arg.slice(2)] = true;
    else positional.push(arg);
  }
  return { positional, flags };
}

function ensureDir(path) {
  mkdirSync(path, { recursive: true });
}

function readJson(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  ensureDir(dirname(path));
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function baseUrlFromFlags(flags) {
  if (flags.port) return `http://127.0.0.1:${flags.port}`;
  return process.env.VERIFY_BASE_URL || `http://127.0.0.1:${DEFAULT_PORT}`;
}

function originHeader() {
  return process.env.VERIFY_ORIGIN || DEFAULT_ORIGIN;
}

function sessionPath(audience) {
  return join(runtimeDir, `session-${audience}.json`);
}

function accountFor(audience) {
  const account = ACCOUNTS[audience];
  if (!account) {
    throw new Error(`Unknown --as ${audience}. Use staff, admin, or parking.`);
  }
  return {
    email: account.email,
    password: process.env[account.passwordEnv] || account.fallbackPassword,
  };
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, nested] of Object.entries(value)) {
      out[key] = isSecretKey(key) ? '[redacted]' : redact(nested);
    }
    return out;
  }
  return value;
}

function unwrap(payload) {
  if (
    payload &&
    typeof payload === 'object' &&
    payload.message === 'Success' &&
    Object.prototype.hasOwnProperty.call(payload, 'data')
  ) {
    return payload.data;
  }
  return payload;
}

function parseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function headerGet(headers, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

async function httpRequest({ method, path, audience, body, form, out }) {
  const instance = readJson(instancePath);
  const baseUrl = process.env.VERIFY_BASE_URL || instance?.baseUrl || `http://127.0.0.1:${DEFAULT_PORT}`;
  const url = path.startsWith('http') ? path : `${baseUrl}${path}`;
  const headers = {
    Origin: originHeader(),
    Accept: 'application/json',
  };

  let encodedBody;
  let recordedBody = null;
  if (form?.length) {
    const formData = new FormData();
    recordedBody = {};
    for (const pair of form) {
      const eq = pair.indexOf('=');
      if (eq === -1) throw new Error(`Invalid --form ${pair}; expected key=value`);
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      formData.append(key, value);
      recordedBody[key] = value;
    }
    encodedBody = formData;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    encodedBody = typeof body === 'string' ? body : JSON.stringify(body);
    recordedBody = redact(parseBody(typeof encodedBody === 'string' ? encodedBody : ''));
  }

  if (audience) {
    const session = readJson(sessionPath(audience));
    if (!session?.token) {
      throw new Error(`No saved ${audience} session. Run: sign-in --as ${audience}`);
    }
    headers.Authorization = `Bearer ${session.token}`;
  }

  const response = await fetch(url, { method, headers, body: encodedBody, redirect: 'manual' });
  const text = await response.text();
  const parsed = parseBody(text);
  const responseHeaders = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });

  const record = {
    capturedAt: new Date().toISOString(),
    request: {
      method,
      url,
      audience: audience ?? null,
      body: recordedBody,
    },
    response: {
      status: response.status,
      headers: redact(responseHeaders),
      body: redact(parsed),
    },
  };

  if (out) {
    const outPath = isAbsolute(out) ? out : resolve(process.cwd(), out);
    writeJson(outPath, record);
  }

  return { response, parsed, text, headers: responseHeaders, record, baseUrl };
}

function healthReport(payload, status) {
  const data = unwrap(payload);
  const database = data?.details?.database ?? data?.info?.database;
  return {
    httpStatus: status,
    envelope: payload?.message === 'Success' ? 'wrapped' : 'raw',
    status: data?.status ?? null,
    database: database?.status ?? null,
    ok: status === 200 && data?.status === 'ok' && database?.status === 'up',
  };
}

async function probeHealth(baseUrl) {
  try {
    const result = await httpRequest({ method: 'GET', path: `${baseUrl}/api/v1/health` });
    return { reachable: true, ...healthReport(result.parsed, result.response.status), body: result.parsed };
  } catch (error) {
    return { reachable: false, ok: false, error: error.message };
  }
}

async function cmdDoctor(flags) {
  const instance = readJson(instancePath);
  const baseUrl = flags.port ? `http://127.0.0.1:${flags.port}` : baseUrlFromFlags(flags);
  const health = await probeHealth(baseUrl);
  const owned = Boolean(instance && instance.baseUrl === baseUrl && pidAlive(instance.pid));
  const report = {
    baseUrl,
    owned,
    pid: owned ? instance.pid : null,
    startedAt: owned ? instance.startedAt : null,
    health,
    worthDriving: health.ok === true && (owned || flags['allow-foreign'] === true),
  };
  console.log(JSON.stringify(report, null, 2));
  if (!health.ok) {
    console.error('Doctor: instance is not healthy.');
    process.exit(2);
  }
  if (!owned && !flags['allow-foreign']) {
    console.error('Doctor: a healthy API answered but this run did not start it. Refuse to drive it. Launch with --port on a free port, or stop the foreign process.');
    process.exit(3);
  }
}

async function waitForHealth(baseUrl) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let last = null;
  while (Date.now() < deadline) {
    last = await probeHealth(baseUrl);
    if (last.ok) return last;
    await Bun.sleep(READY_POLL_MS);
  }
  throw new Error(`API did not become ready at ${baseUrl}/api/v1/health within ${READY_TIMEOUT_MS}ms. Last probe: ${JSON.stringify(last)}`);
}

async function cmdLaunch(flags) {
  const port = Number.isInteger(flags.port) ? flags.port : DEFAULT_PORT;
  const baseUrl = `http://127.0.0.1:${port}`;
  const existing = readJson(instancePath);

  if (existing && existing.baseUrl === baseUrl && pidAlive(existing.pid)) {
    const health = await probeHealth(baseUrl);
    if (health.ok) {
      console.log(JSON.stringify({ reused: true, ...existing, health }, null, 2));
      return;
    }
  }

  const probe = await probeHealth(baseUrl);
  if (probe.reachable) {
    throw new Error(
      `Port ${port} already answers HTTP but is not owned by this verification run. Refusing to bind over it. Pass --port with a free port if you need a second process (it still shares DATABASE_URL).`,
    );
  }

  ensureDir(runtimeDir);
  const logFile = join(runtimeDir, 'server.log');
  const logFd = openSync(logFile, 'w');
  const child = spawn(process.execPath, ['run', 'start'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      APP_URL: `http://localhost:${port}`,
    },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  closeSync(logFd);

  const instance = {
    pid: child.pid,
    port,
    baseUrl,
    appUrl: `http://localhost:${port}`,
    logFile,
    startedAt: new Date().toISOString(),
    command: 'bun run start',
  };
  writeJson(instancePath, instance);

  try {
    const health = await waitForHealth(baseUrl);
    console.log(JSON.stringify({ launched: true, ...instance, health }, null, 2));
  } catch (error) {
    await killOwned(instance.pid);
    if (existsSync(instancePath)) {
      const current = readJson(instancePath);
      if (current?.pid === instance.pid) {
        writeJson(instancePath, { ...current, failed: true, error: error.message });
      }
    }
    throw error;
  }
}

async function killOwned(pid) {
  if (!pidAlive(pid)) return;
  if (process.platform === 'win32') {
    await new Promise((resolvePromise, reject) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('exit', () => resolvePromise());
      killer.on('error', reject);
    });
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // already gone
  }
}

async function cmdCleanup() {
  const instance = readJson(instancePath);
  if (!instance) {
    console.log(JSON.stringify({ cleaned: false, reason: 'no instance file' }));
    return;
  }
  await killOwned(instance.pid);
  const stillAlive = pidAlive(instance.pid);
  writeJson(instancePath, { ...instance, stoppedAt: new Date().toISOString(), stillAlive });
  console.log(JSON.stringify({ cleaned: !stillAlive, pid: instance.pid, evidenceKept: join(skillDir, 'evidence') }));
  if (stillAlive) process.exit(1);
}

async function cmdSignIn(flags) {
  const audience = flags.as;
  if (!audience) throw new Error('sign-in requires --as staff|admin|parking');
  const { email, password } = accountFor(audience);
  const result = await httpRequest({
    method: 'POST',
    path: '/api/v1/auth/sign-in/email',
    body: { email, password },
    out: flags.out,
  });
  const token = headerGet(result.headers, 'set-auth-token') || result.parsed?.token;
  if (result.response.status >= 400 || !token) {
    console.error(JSON.stringify(result.record, null, 2));
    throw new Error(`sign-in failed for ${audience} (${result.response.status})`);
  }
  const user = unwrap(result.parsed)?.user ?? result.parsed?.user;
  writeJson(sessionPath(audience), {
    audience,
    email,
    token,
    userId: user?.id ?? null,
    savedAt: new Date().toISOString(),
  });
  console.log(JSON.stringify({
    audience,
    email,
    status: result.response.status,
    userId: user?.id ?? null,
    tokenSaved: sessionPath(audience),
    evidence: flags.out ?? null,
  }, null, 2));
}

async function cmdSignOut(flags) {
  const audience = flags.as;
  if (!audience) throw new Error('sign-out requires --as staff|admin|parking');
  const result = await httpRequest({
    method: 'POST',
    path: '/api/v1/auth/sign-out',
    audience,
    body: {},
  });
  const path = sessionPath(audience);
  const previous = readJson(path) || { audience };
  writeJson(path, {
    ...previous,
    audience,
    signedOutAt: new Date().toISOString(),
  });
  console.log(JSON.stringify({ audience, status: result.response.status, body: redact(result.parsed) }, null, 2));
}

function objectFromPairs(pairs) {
  const object = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq === -1) throw new Error(`Invalid --json ${pair}; expected key=value`);
    object[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return object;
}

async function cmdRequest(positional, flags) {
  const [method, path] = positional;
  if (!method || !path) throw new Error('request requires METHOD and PATH');
  const jsonPairs = flags.json || [];
  const sources = [
    flags.body ? '--body' : null,
    flags.bodyFile ? '--body-file' : null,
    jsonPairs.length ? '--json' : null,
    flags.form.length ? '--form' : null,
  ].filter(Boolean);
  if (sources.length > 1) {
    throw new Error(`Use only one body source, got ${sources.join(', ')}`);
  }
  let body = flags.body;
  if (flags.bodyFile) {
    const filePath = isAbsolute(flags.bodyFile) ? flags.bodyFile : resolve(process.cwd(), flags.bodyFile);
    body = readFileSync(filePath, 'utf8');
  } else if (jsonPairs.length) {
    body = objectFromPairs(jsonPairs);
  }
  const result = await httpRequest({
    method: method.toUpperCase(),
    path,
    audience: flags.as,
    body,
    form: flags.form,
    out: flags.out,
  });
  console.log(JSON.stringify({
    status: result.response.status,
    body: redact(result.parsed),
    evidence: flags.out ?? null,
  }, null, 2));
  if (Number.isInteger(flags.expectStatus) && result.response.status !== flags.expectStatus) {
    throw new Error(`Expected HTTP ${flags.expectStatus}, got ${result.response.status}`);
  }
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || positional.length === 0) usage(flags.help ? 0 : 1);
  const [command, ...rest] = positional;
  try {
    if (command === 'doctor') await cmdDoctor(flags);
    else if (command === 'launch') await cmdLaunch(flags);
    else if (command === 'cleanup') await cmdCleanup();
    else if (command === 'sign-in') await cmdSignIn(flags);
    else if (command === 'sign-out') await cmdSignOut(flags);
    else if (command === 'request') await cmdRequest(rest, flags);
    else usage(1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

await main();

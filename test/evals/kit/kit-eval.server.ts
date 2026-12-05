import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';

import { EVAL_ORIGIN } from './kit-eval.http';
import type { RoleModels } from './kit-eval.types';

const READY_TIMEOUT_MS = 180_000;
const POLL_MS = 2_000;
const ROOT = join(__dirname, '..', '..', '..');
const ENTRY = join(ROOT, 'dist', 'src', 'main.js');

export interface ApiConfig {
  port: number;
  databaseUrl: string;
  docsBaseUrl: string;
  models: RoleModels;
  /** Where the API's own output goes, for reading a failed boot. */
  logFile: string;
  /** Datasets whose reads fail on purpose, to grade Kit's fallback wording. None by default. */
  failDatasets?: readonly string[];
}

export interface RunningApi {
  baseUrl: string;
  stop(): void;
}

/**
 * Boots the built API (`dist/`) with these Kit models, the way production runs
 * it, and waits for its health check. Email and SMS keys are blanked so a run
 * never reaches a tenant.
 */
export async function startApi(config: ApiConfig): Promise<RunningApi> {
  if (!existsSync(ENTRY)) throw new Error(`No build at ${ENTRY}. Run the API build first.`);

  const log = openSync(config.logFile, 'a');
  const child = spawn('node', [ENTRY], {
    cwd: ROOT,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      PORT: String(config.port),
      DATABASE_URL: config.databaseUrl,
      DOCS_BASE_URL: config.docsBaseUrl,
      CORS_ALLOWED_ORIGINS: EVAL_ORIGIN,
      RESEND_API_KEY: '',
      SEMAPHORE_API_KEY: '',
      KIT_MODEL_ROUTER: config.models.router,
      KIT_MODEL_CHAT: config.models.chat,
      KIT_MODEL_DOCUMENT: config.models.document,
      KIT_MODEL_FLAVOR: config.models.flavor,
      KIT_MODEL_FILTER: config.models.filter,
      KIT_FAIL_DATASETS: (config.failDatasets ?? []).join(','),
    },
  });

  const baseUrl = `http://127.0.0.1:${config.port}/api/v1`;
  const stop = (): void => {
    if (child.exitCode === null) child.kill();
    closeSync(log);
  };

  try {
    await waitForHealth(baseUrl, child);
  } catch (error) {
    stop();
    throw error;
  }
  return { baseUrl, stop };
}

async function waitForHealth(baseUrl: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The API exited with code ${child.exitCode} while starting.`);
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(POLL_MS) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`The API did not answer ${baseUrl}/health within ${READY_TIMEOUT_MS / 1000}s.`);
}

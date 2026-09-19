import type { Response } from 'express';

export function shouldWrapApiEnvelope(res: Pick<Response, 'headersSent'>, data: unknown): boolean {
  return !res.headersSent && data !== undefined;
}

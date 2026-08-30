import type { Response } from 'express';

/**
 * Binary streams (@Res + pipe) must not be wrapped in the JSON envelope.
 * Wrapping them replaces or corrupts the image body and the client cannot
 * render a QR, proof, or receipt.
 */
export function shouldWrapApiEnvelope(res: Pick<Response, 'headersSent'>, data: unknown): boolean {
  return !res.headersSent && data !== undefined;
}

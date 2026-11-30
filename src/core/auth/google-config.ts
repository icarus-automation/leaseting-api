import { env } from '../config/env.config';

export interface GoogleConfig {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

/** Google sign-in is on only when both secrets are set. */
export function isGoogleSignInEnabled(config: GoogleConfig = env): boolean {
  return Boolean(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET);
}

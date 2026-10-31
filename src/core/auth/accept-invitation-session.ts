import { AsyncLocalStorage } from 'node:async_hooks';

const acceptInvitationSession = new AsyncLocalStorage<true>();

/** True only inside the temporary session `OrganizationAuthService.acceptInvitation` opens. */
export function isAcceptInvitationSession(): boolean {
  return acceptInvitationSession.getStore() === true;
}

export function runAcceptInvitationSession<T>(fn: () => Promise<T>): Promise<T> {
  return acceptInvitationSession.run(true, fn);
}

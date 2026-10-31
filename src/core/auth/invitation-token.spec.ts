import { env } from '../config/env.config';
import {
  createInvitationToken,
  invitationAcceptUrl,
  isInvitationTokenValid,
  readInvitationId,
} from './invitation-token';

describe('invitation token', () => {
  const invitation = { id: '0b6a7f3e-9d3c-4c1e-8f57-2b8f1d0c9a11', expiresAt: new Date('2026-11-06T09:00:00.123Z') };

  it('names the invitation and verifies against it', () => {
    const token = createInvitationToken(invitation);

    expect(readInvitationId(token)).toBe(invitation.id);
    expect(isInvitationTokenValid(token, invitation)).toBe(true);
  });

  it('is retired by a new expiry, which is what a resend sets', () => {
    const token = createInvitationToken(invitation);

    expect(isInvitationTokenValid(token, { ...invitation, expiresAt: new Date('2026-11-13T09:00:00.123Z') })).toBe(false);
  });

  it('cannot be made from the id alone, or with another secret', () => {
    const forged = createInvitationToken(invitation, 'another-secret-that-is-32-characters!');

    expect(isInvitationTokenValid(invitation.id, invitation)).toBe(false);
    expect(isInvitationTokenValid(forged, invitation)).toBe(false);
    expect(isInvitationTokenValid(`${createInvitationToken(invitation)}x`, invitation)).toBe(false);
  });

  it('reads no id from a malformed token', () => {
    expect(readInvitationId('')).toBeNull();
    expect(readInvitationId('just-an-id')).toBeNull();
    expect(readInvitationId('a.b.c')).toBeNull();
  });

  it('builds the staff app accept link', () => {
    expect(invitationAcceptUrl('id.sig', 'https://app.leaseting.com/')).toBe(
      'https://app.leaseting.com/accept-invite?token=id.sig',
    );
  });

  it('uses STAFF_APP_URL when the caller does not pass a base', () => {
    expect(invitationAcceptUrl('id.sig')).toBe(`${env.STAFF_APP_URL}/accept-invite?token=id.sig`);
  });
});

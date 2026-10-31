import { PARKING_SESSION_LIFETIME_SECONDS } from './organization-roles';
import { pinSessionData } from './session-pin';

const NOW = new Date('2026-10-30T12:00:00.000Z').getTime();

function session() {
  return {
    userId: 'user-1',
    activeOrganizationId: 'org-incoming' as string | null,
    expiresAt: new Date('2026-11-06T12:00:00.000Z'),
  };
}

describe('pinSessionData', () => {
  it('pins the only active membership', () => {
    const pinned = pinSessionData(session(), [{ organizationId: 'org-1', role: 'member' }], undefined, NOW);
    expect(pinned.data.activeOrganizationId).toBe('org-1');
    expect(pinned.data.expiresAt).toEqual(session().expiresAt);
  });

  it('keeps the incoming organization when the person belongs to several', () => {
    const pinned = pinSessionData(
      session(),
      [
        { organizationId: 'org-1', role: 'member' },
        { organizationId: 'org-2', role: 'admin' },
      ],
      undefined,
      NOW,
    );
    expect(pinned.data.activeOrganizationId).toBe('org-incoming');
  });

  it('pins the organization this request just joined', () => {
    const pinned = pinSessionData(
      session(),
      [
        { organizationId: 'org-1', role: 'member' },
        { organizationId: 'org-2', role: 'admin' },
      ],
      'org-2',
      NOW,
    );
    expect(pinned.data.activeOrganizationId).toBe('org-2');
  });

  it('lets a dedicated app role win over the invited organization and shortens a parking session', () => {
    const pinned = pinSessionData(
      session(),
      [{ organizationId: 'org-parking', role: 'parking_attendant' }],
      'org-invited',
      NOW,
    );
    expect(pinned.data.activeOrganizationId).toBe('org-parking');
    expect(pinned.data.expiresAt).toEqual(new Date(NOW + PARKING_SESSION_LIFETIME_SECONDS * 1000));
  });
});

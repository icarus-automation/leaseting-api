import { applyOrganizationPatch, type OrganizationRecord } from './organization-patch';

describe('applyOrganizationPatch', () => {
  const current: OrganizationRecord = {
    id: 'org-1',
    name: 'A',
    addressLine: '624 Quezon Ave.',
    city: 'Makati',
    contactEmail: null,
    contactPhone: '(02) 8123 4567',
    officeHours: null,
    logo: 'logo.png',
  };

  it('treats omit, null, and identical logo as different writes', () => {
    expect(applyOrganizationPatch(current, {})).toEqual({ kind: 'unchanged' });
    expect(applyOrganizationPatch(current, { logo: null })).toEqual({
      kind: 'changed',
      data: { logo: null },
    });
    expect(applyOrganizationPatch(current, { logo: 'logo.png' })).toEqual({ kind: 'unchanged' });
  });

  it('yields only name when patching { name: B } against name A', () => {
    expect(applyOrganizationPatch(current, { name: 'B' })).toEqual({
      kind: 'changed',
      data: { name: 'B' },
    });
  });

  it('yields unchanged when every sent field already matches', () => {
    expect(
      applyOrganizationPatch(current, {
        name: 'A',
        addressLine: '624 Quezon Ave.',
        city: 'Makati',
        logo: 'logo.png',
      }),
    ).toEqual({ kind: 'unchanged' });
  });

  it('sets and clears the contact details tenants see', () => {
    expect(applyOrganizationPatch(current, { contactPhone: null, officeHours: 'Mon to Sat, 9 AM to 6 PM' })).toEqual({
      kind: 'changed',
      data: { contactPhone: null, officeHours: 'Mon to Sat, 9 AM to 6 PM' },
    });
    expect(applyOrganizationPatch(current, { contactPhone: '(02) 8123 4567' })).toEqual({ kind: 'unchanged' });
  });

  it('yields city null when clearing Makati', () => {
    expect(applyOrganizationPatch(current, { city: null })).toEqual({
      kind: 'changed',
      data: { city: null },
    });
  });
});

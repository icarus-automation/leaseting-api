export type OrganizationRecord = {
  id: string;
  name: string;
  addressLine: string | null;
  city: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  officeHours: string | null;
  logo: string | null;
};

export type OrganizationPatch = {
  name?: string;
  addressLine?: string | null;
  city?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  officeHours?: string | null;
  logo?: string | null;
};

export type OrganizationWrite =
  | { kind: 'unchanged' }
  | { kind: 'changed'; data: OrganizationUpdateData };

export type OrganizationUpdateData = {
  name?: string;
  addressLine?: string | null;
  city?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  officeHours?: string | null;
  logo?: string | null;
};

export const ORGANIZATION_SELECT = {
  id: true,
  name: true,
  addressLine: true,
  city: true,
  contactEmail: true,
  contactPhone: true,
  officeHours: true,
  logo: true,
} as const;

export function applyOrganizationPatch(
  current: OrganizationRecord,
  patch: OrganizationPatch,
): OrganizationWrite {
  const data: OrganizationUpdateData = {};

  if (patch.name !== undefined && patch.name !== current.name) {
    data.name = patch.name;
  }
  if (patch.addressLine !== undefined && patch.addressLine !== current.addressLine) {
    data.addressLine = patch.addressLine;
  }
  if (patch.city !== undefined && patch.city !== current.city) {
    data.city = patch.city;
  }
  if (patch.contactEmail !== undefined && patch.contactEmail !== current.contactEmail) {
    data.contactEmail = patch.contactEmail;
  }
  if (patch.contactPhone !== undefined && patch.contactPhone !== current.contactPhone) {
    data.contactPhone = patch.contactPhone;
  }
  if (patch.officeHours !== undefined && patch.officeHours !== current.officeHours) {
    data.officeHours = patch.officeHours;
  }
  if (patch.logo !== undefined && patch.logo !== current.logo) {
    data.logo = patch.logo;
  }

  return Object.keys(data).length === 0 ? { kind: 'unchanged' } : { kind: 'changed', data };
}

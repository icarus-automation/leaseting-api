// Starter property types every new organization gets (seeded at provisioning
// time by InternalService and by prisma/seed.ts). Orgs can rename/archive
// these and add their own from Settings.
export const DEFAULT_PROPERTY_TYPE_NAMES = [
  'Boarding House',
  'Apartment',
  'Townhouse',
  'Condominium',
  'Commercial',
  'Other',
] as const;

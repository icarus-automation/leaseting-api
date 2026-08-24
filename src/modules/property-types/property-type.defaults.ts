// Starter property types every new organization gets (seeded at provisioning
// time by InternalService and by prisma/seeds/index.ts). Orgs can rename/archive
// these and add their own from Settings.
//
// "Other" is deliberately last here and pinned last by sortLookupRows — a
// catch-all belongs at the end of a picker, not alphabetised into the middle.
export const DEFAULT_PROPERTY_TYPE_NAMES = [
  'Apartment',
  'Boardinghouse',
  'Commercial',
  'Condo',
  'Other',
] as const;

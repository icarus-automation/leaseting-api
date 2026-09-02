// Starter vehicle types every new organization gets (seeded at provisioning
// time by InternalService and by prisma/seeds). Orgs can rename/archive these
// and add their own from Settings → Vehicle types.
export const DEFAULT_VEHICLE_TYPE_NAMES = ['Car', 'Motorcycle', 'Truck'] as const;

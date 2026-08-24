/**
 * The furthest ahead the leases grid will look for expiries.
 *
 * Lives apart from the DTO so the natural-language parser can share the bound
 * without importing a decorated class — a pure function should not need
 * reflect-metadata to know what a valid horizon is.
 *
 * A year is the cap because anything longer stops being a renewal queue and
 * becomes a report: at that range every lease qualifies and the filter tells
 * the manager nothing.
 */
export const MAX_EXPIRY_HORIZON_DAYS = 365;

/**
 * What "expiring" means when nobody said how soon.
 *
 * Matches the widest stage Kit's own lease warnings fire on, so the grid and
 * the dashboard cannot disagree about which leases are coming up.
 */
export const DEFAULT_EXPIRY_HORIZON_DAYS = 60;

import type { Permission } from './permissions';

/**
 * Codes that were split into finer ones (2026-12), and what replaced each.
 * Migration 20261204_split_coarse_permissions maps stored custom roles the
 * same way; the permission specs and test/db check both against this.
 */
export const PERMISSION_SPLITS = {
  'reports:view': [
    'reports:view_collections',
    'reports:view_aging',
    'reports:view_occupancy',
    'reports:view_delinquency',
    'reports:view_revenue',
    'reports:view_deposits',
    'reports:view_parking',
  ],
  'settings:manage': ['billing_setup:manage', 'property_types:manage'],
  'parking_setup:manage': ['parking_rates:manage', 'parking_terminals:manage'],
} as const satisfies Record<string, readonly Permission[]>;

export type SplitPermission = keyof typeof PERMISSION_SPLITS;

/**
 * Codes moved to a permission of their own after the split (2026-12-04), and what
 * replaced each. Migration 20261204100037_parking_shift_verify_permission maps stored
 * custom roles the same way; the permission specs and test/db check both against this.
 */
export const PERMISSION_MOVES = {
  'parking:confirm_shift': ['parking_shifts:verify'],
} as const satisfies Record<string, readonly Permission[]>;

/** `codes` with every moved code replaced by its new code. */
export function withMovedCodes(codes: readonly string[]): string[] {
  return [
    ...new Set(
      codes.flatMap((code) => (code in PERMISSION_MOVES ? PERMISSION_MOVES[code as keyof typeof PERMISSION_MOVES] : [code])),
    ),
  ];
}

/** `codes` with every split code replaced by its parts. */
export function withSplitCodes(codes: readonly string[]): string[] {
  return [
    ...new Set(codes.flatMap((code) => (code in PERMISSION_SPLITS ? PERMISSION_SPLITS[code as SplitPermission] : [code]))),
  ];
}

/** What `member` held right before the split, from permissions.ts at that commit. */
export const MEMBER_PERMISSIONS_BEFORE_SPLIT: readonly string[] = [
  'properties:view',
  'properties:manage',
  'units:view',
  'units:manage',
  'residents:view',
  'residents:manage',
  'leases:view',
  'leases:manage',
  'bills:view',
  'bills:manage',
  'soa:view',
  'soa:manage',
  'payments:view',
  'payment_submissions:view',
  'maintenance_requests:view',
  'maintenance_requests:manage',
  'parking:view',
  'parking_setup:manage',
  'reports:view',
  'kit:use',
  'organization:view',
  'settings:manage',
  'members:view',
  'roles:view',
];

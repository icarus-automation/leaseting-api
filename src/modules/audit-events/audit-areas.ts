import { AuditAction } from '@prisma/client';

/**
 * Where an action shows up in the audit log. Derived from the action, never
 * stored: a new `AuditAction` that is missing here fails the typecheck.
 */
export const AUDIT_AREAS = [
  'team',
  'parking',
  'tenants',
  'documents',
  'leases',
  'onboarding',
  'bills',
  'payments',
  'properties',
  'units',
  'maintenance',
  'settings',
] as const;

export type AuditArea = (typeof AUDIT_AREAS)[number];

export const AUDIT_ACTION_AREA = {
  [AuditAction.INVITATION_CREATED]: 'team',
  [AuditAction.INVITATION_RESENT]: 'team',
  [AuditAction.INVITATION_REVOKED]: 'team',
  [AuditAction.INVITATION_ACCEPTED]: 'team',
  [AuditAction.MEMBER_ROLE_CHANGED]: 'team',
  [AuditAction.MEMBER_DEACTIVATED]: 'team',
  [AuditAction.MEMBER_REACTIVATED]: 'team',
  [AuditAction.OWNERSHIP_TRANSFERRED]: 'team',
  [AuditAction.GOOGLE_ACCOUNT_LINKED]: 'team',
  [AuditAction.ROLE_CREATED]: 'team',
  [AuditAction.ROLE_UPDATED]: 'team',
  [AuditAction.ROLE_DUPLICATED]: 'team',
  [AuditAction.ROLE_ACTIVATED]: 'team',
  [AuditAction.ROLE_DEACTIVATED]: 'team',
  [AuditAction.ROLE_DELETED]: 'team',
  [AuditAction.MEMBER_PROPERTY_ACCESS_CHANGED]: 'team',
  [AuditAction.MEMBER_PERMISSIONS_CHANGED]: 'team',
  [AuditAction.PARKING_PASS_PLATE_CHANGED]: 'parking',
  [AuditAction.PARKING_PASS_ENDED]: 'parking',
  [AuditAction.PARKING_PASS_REFUNDED]: 'parking',
  [AuditAction.PARKING_PASS_CARD_LINKED]: 'parking',
  [AuditAction.PARKING_PASS_CARD_UNLINKED]: 'parking',
  [AuditAction.RESIDENT_CREATED]: 'tenants',
  [AuditAction.RESIDENT_EDITED]: 'tenants',
  [AuditAction.RESIDENT_ARCHIVED]: 'tenants',
  [AuditAction.RESIDENT_ACCESS_CHANGED]: 'tenants',
  [AuditAction.RESIDENT_APP_ACCOUNT_DELETED]: 'tenants',
  [AuditAction.RESIDENT_RESTORED]: 'tenants',
  [AuditAction.PRIVACY_CONSENT_RECORDED]: 'tenants',
  [AuditAction.RESIDENT_DOCUMENT_UPLOADED]: 'documents',
  [AuditAction.RESIDENT_DOCUMENT_VIEWED]: 'documents',
  [AuditAction.RESIDENT_DOCUMENT_DOWNLOADED]: 'documents',
  [AuditAction.RESIDENT_DOCUMENT_DELETED]: 'documents',
  [AuditAction.LEASE_CREATED]: 'leases',
  [AuditAction.LEASE_EDITED]: 'leases',
  [AuditAction.LEASE_TERMINATED]: 'leases',
  [AuditAction.LEASE_LATE_FEES_CHANGED]: 'leases',
  [AuditAction.ONBOARDING_COMPLETED]: 'onboarding',
  [AuditAction.ONBOARDING_CANCELLED]: 'onboarding',
  [AuditAction.BILL_CREATED]: 'bills',
  [AuditAction.BILL_EDITED]: 'bills',
  [AuditAction.BILL_DELETED]: 'bills',
  [AuditAction.PAYMENT_RECORDED]: 'payments',
  [AuditAction.PAYMENT_VOIDED]: 'payments',
  [AuditAction.PAYMENT_SUBMISSION_APPROVED]: 'payments',
  [AuditAction.PAYMENT_SUBMISSION_REJECTED]: 'payments',
  [AuditAction.DEPOSIT_REFUNDED]: 'payments',
  [AuditAction.DEPOSIT_APPLIED]: 'payments',
  [AuditAction.PROPERTY_CREATED]: 'properties',
  [AuditAction.PROPERTY_EDITED]: 'properties',
  [AuditAction.PROPERTY_ARCHIVED]: 'properties',
  [AuditAction.UNIT_CREATED]: 'units',
  [AuditAction.UNIT_EDITED]: 'units',
  [AuditAction.UNIT_ARCHIVED]: 'units',
  [AuditAction.MAINTENANCE_REQUEST_STARTED]: 'maintenance',
  [AuditAction.MAINTENANCE_REQUEST_RESOLVED]: 'maintenance',
  [AuditAction.MAINTENANCE_REQUEST_CANCELLED]: 'maintenance',
  [AuditAction.MAINTENANCE_REQUEST_REOPENED]: 'maintenance',
  [AuditAction.ORGANIZATION_UPDATED]: 'settings',
  [AuditAction.PAYMENT_DESTINATION_CREATED]: 'settings',
  [AuditAction.PAYMENT_DESTINATION_EDITED]: 'settings',
  [AuditAction.CHARGE_ITEM_CREATED]: 'settings',
  [AuditAction.CHARGE_ITEM_EDITED]: 'settings',
  [AuditAction.CHARGE_ITEM_ARCHIVED]: 'settings',
  [AuditAction.RATE_PLAN_CREATED]: 'settings',
  [AuditAction.RATE_PLAN_EDITED]: 'settings',
  [AuditAction.RATE_PLAN_ARCHIVED]: 'settings',
  [AuditAction.LATE_FEE_RULE_UPDATED]: 'settings',
  [AuditAction.PROPERTY_TYPE_CREATED]: 'settings',
  [AuditAction.PROPERTY_TYPE_EDITED]: 'settings',
  [AuditAction.PROPERTY_TYPE_ARCHIVED]: 'settings',
  [AuditAction.PRIVACY_NOTICE_PUBLISHED]: 'settings',
} as const satisfies Record<AuditAction, AuditArea>;

export function areaOf(action: AuditAction): AuditArea {
  return AUDIT_ACTION_AREA[action];
}

export function actionsForArea(area: AuditArea): AuditAction[] {
  return (Object.keys(AUDIT_ACTION_AREA) as AuditAction[]).filter((action) => AUDIT_ACTION_AREA[action] === area);
}

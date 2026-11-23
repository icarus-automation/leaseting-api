import { ResidentAccountStatus } from '@prisma/client';

/** How a resident's app account reads in the audit log once they deleted it themselves. */
export const DELETED_BY_TENANT = 'Deleted by tenant';

/** A resident account's state as the audit log words it. */
export function accessWords(status: ResidentAccountStatus, mustChangePassword: boolean): string {
  if (status === ResidentAccountStatus.DISABLED) return 'Disabled';
  if (mustChangePassword) return 'Must change password';
  return 'Active';
}

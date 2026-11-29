import { ResidentAccountStatus } from '@prisma/client';

/** How a resident's app account reads in the audit log once they deleted it themselves. */
export const DELETED_BY_TENANT = 'Deleted by tenant';

/** A resident account's state as the audit log words it. */
export function accessWords(status: ResidentAccountStatus, invited = false): string {
  if (status === ResidentAccountStatus.DISABLED) return 'Disabled';
  if (invited) return 'Invited';
  return 'Active';
}

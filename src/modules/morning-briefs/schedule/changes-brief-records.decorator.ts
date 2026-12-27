import { CustomDecorator, SetMetadata } from '@nestjs/common';

export const CHANGES_BRIEF_RECORDS_KEY = 'CHANGES_BRIEF_RECORDS';

/**
 * Marks routes that write records a morning brief lists: bills, payments, work orders, leases,
 * shifts, units and tenants. After such a request, today's briefs are checked again (see
 * MorningBriefRefresher). On a controller it covers every route that isn't a GET.
 */
export const ChangesBriefRecords = (): CustomDecorator => SetMetadata(CHANGES_BRIEF_RECORDS_KEY, true);

import { Prisma } from '@prisma/client';

import { TenantQuerySource, queryAsTenant } from '../../core/database/tenant-context';

/**
 * Sort and hash memory for one step of a report query, for its transaction only. A year or
 * two of rows does not fit in Postgres's default of 4MB, and spilling to disk makes a report
 * two to three times slower.
 */
const REPORT_WORK_MEM = '16MB';

/** A report's raw read: one query over up to years of one organization's rows. */
export function queryReport<Row>(tenant: TenantQuerySource, query: Prisma.Sql): Promise<Row[]> {
  return queryAsTenant<Row>(tenant, query, { workMem: REPORT_WORK_MEM });
}

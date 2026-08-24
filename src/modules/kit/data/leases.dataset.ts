import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { dateOnlyToday, daysBetweenUtc } from '../../../common/utils/date.util';
import { fullName } from '../../reports/report-format.util';
import { toNumber } from './dataset-format.util';
import { nameWhere, searchSchema } from './dataset-search.util';
import { addDays, defineDataset, idSchema } from './dataset.types';

/** A renewal conversation starts a quarter out; that is the useful default. */
const DEFAULT_HORIZON_DAYS = 90;

const statusSchema = z.enum(['active', 'ended', 'all']).default('active').catch('active');

/** How each status reads on the provenance line under the table. */
const STATUS_PHRASE: Record<z.infer<typeof statusSchema>, string> = {
  active: 'leases in force',
  ended: 'leases that have ended or been terminated',
  all: 'every lease on record',
};

const params = z.object({
  status: statusSchema,
  /** Only leases ending within this many days. Omit for every lease. */
  withinDays: z.coerce.number().int().min(0).max(3650).optional().catch(undefined),
  propertyId: idSchema,
  tenantId: idSchema,
  search: searchSchema,
});

/**
 * Leases by how soon they end.
 *
 * Defaults to the next 90 days of live leases, because the question behind
 * almost every request for one is "what do I need to renew".
 */
export const leasesDataset = defineDataset({
  id: 'leases',
  title: 'Leases',
  summary:
    'Lease agreements with their term, rent, unit and tenant, sorted by how soon they end. ' +
    'Use for renewals, expiring or expired leases, terminated leases, rent rolls, ' +
    '"which leases end soon", "who is up for renewal".',
  paramsDoc:
    'status (active | ended | all), withinDays (integer, default 90 for active — omit with ' +
    'status "all" to get every lease), propertyId, tenantId, search (tenant name)',
  params,
  columns: [
    { id: 'tenantName', header: 'Tenant', kind: 'text' },
    { id: 'contactNo', header: 'Contact', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'startDate', header: 'Start', kind: 'date' },
    { id: 'endDate', header: 'End', kind: 'date' },
    { id: 'daysToEnd', header: 'Days to End', kind: 'number', hint: 'negative once expired' },
    { id: 'monthlyRent', header: 'Monthly Rent', kind: 'money' },
    { id: 'dueDay', header: 'Due Day', kind: 'number' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'Active, Expired, or Terminated' },
    { id: 'notes', header: 'Notes', kind: 'text' },
  ],
  defaultColumns: ['tenantName', 'contactNo', 'unitNo', 'endDate', 'daysToEnd', 'monthlyRent'],

  describe: (filters) => {
    const forwardLooking = filters.status === 'active' || filters.withinDays !== undefined;
    const horizon = filters.status !== 'ended' && forwardLooking
      ? (filters.withinDays ?? DEFAULT_HORIZON_DAYS)
      : null;
    return [
      STATUS_PHRASE[filters.status],
      horizon !== null ? `ending within ${horizon} days` : null,
      filters.search ? `tenant matching "${filters.search}"` : null,
      filters.propertyId ? 'one property' : null,
      filters.tenantId ? 'one tenant' : null,
    ].filter((phrase) => phrase !== null);
  },

  async fetch(client, filters, limit) {
    const today = dateOnlyToday();

    // A horizon only makes sense for a forward-looking list. Asking for ended
    // leases and then capping at today returns nothing, and asking for *every*
    // lease should not quietly stop 90 days out.
    const forwardLooking = filters.status === 'active' || filters.withinDays !== undefined;
    const horizon =
      filters.status !== 'ended' && forwardLooking
        ? addDays(today, filters.withinDays ?? DEFAULT_HORIZON_DAYS)
        : undefined;

    const leases = await client.lease.findMany({
      where: {
        ...statusWhere(filters.status, today),
        // "Ending within N days" is a window with two ends. Capping only the
        // far one let a lease that expired yesterday answer a question about
        // upcoming ones — and then sit in the document contradicting the note
        // above it.
        ...(horizon ? { endDate: { gte: today, lte: horizon } } : {}),
        ...(filters.propertyId ? { unit: { propertyId: filters.propertyId } } : {}),
        ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
        ...(filters.search ? { tenant: nameWhere(filters.search) } : {}),
      },
      orderBy: { endDate: 'asc' },
      take: limit,
      select: {
        startDate: true,
        endDate: true,
        monthlyRent: true,
        dueDay: true,
        terminatedAt: true,
        notes: true,
        tenant: { select: { firstName: true, lastName: true, contactNo: true } },
        unit: { select: { unitNo: true, property: { select: { name: true } } } },
      },
    });

    return leases.map((lease) => ({
      tenantName: fullName(lease.tenant),
      contactNo: lease.tenant.contactNo,
      propertyName: lease.unit.property.name,
      unitNo: lease.unit.unitNo,
      startDate: lease.startDate,
      endDate: lease.endDate,
      daysToEnd: daysBetweenUtc(today, lease.endDate),
      monthlyRent: toNumber(lease.monthlyRent),
      dueDay: lease.dueDay,
      status: leaseStatus(lease.terminatedAt, lease.endDate, today),
      notes: lease.notes,
    }));
  },
});

function statusWhere(status: z.infer<typeof statusSchema>, today: Date): Prisma.LeaseWhereInput {
  switch (status) {
    case 'active':
      return { terminatedAt: null, startDate: { lte: today }, endDate: { gte: today } };
    case 'ended':
      return { OR: [{ terminatedAt: { not: null } }, { endDate: { lt: today } }] };
    case 'all':
      return {};
  }
}

function leaseStatus(terminatedAt: Date | null, endDate: Date, today: Date): string {
  if (terminatedAt) return 'Terminated';
  return endDate < today ? 'Expired' : 'Active';
}

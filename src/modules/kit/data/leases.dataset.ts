import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { dateOnlyToday, daysBetweenUtc } from '../../../common/utils/date.util';
import { fullName } from '../../reports/report-format.util';
import { toNumber } from './dataset-format.util';
import { addDays, defineDataset, idSchema, residentIdsSchema, residentsPhrase } from './dataset.types';
import { leaseEntity, tenantEntity, unitEntity, withEntities } from './kit-entity';

const DEFAULT_HORIZON_DAYS = 90;

const statusSchema = z.enum(['active', 'ended', 'all']).default('active').catch('active');

const STATUS_PHRASE: Record<z.infer<typeof statusSchema>, string> = {
  active: 'leases in force',
  ended: 'leases that have ended or been terminated',
  all: 'every lease on record',
};

const params = z.object({
  status: statusSchema,
  withinDays: z.coerce.number().int().min(0).max(3650).optional().catch(undefined),
  propertyId: idSchema,
  /** Set by Kit for one unit's history, never by the router. */
  unitId: idSchema,
  residentIds: residentIdsSchema,
});

export const leasesDataset = defineDataset({
  id: 'leases',
  title: 'Leases',
  summary:
    'Lease agreements with their term, rent, unit and tenant, sorted by how soon they end. ' +
    'Use for renewals, expiring or expired leases, terminated leases, rent rolls, ' +
    '"which leases end soon", "who is up for renewal".',
  paramsDoc:
    'status (active | ended | all), withinDays (integer, default 90 for active — omit with ' +
    'status "all" to get every lease), property (property name), search (tenant name)',
  byResident: true,
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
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
  defaultColumns: ['residentName', 'contactNo', 'unitNo', 'endDate', 'daysToEnd', 'monthlyRent'],

  describe: (filters) => {
    const forwardLooking = filters.status === 'active' || filters.withinDays !== undefined;
    const horizon = filters.status !== 'ended' && forwardLooking
      ? (filters.withinDays ?? DEFAULT_HORIZON_DAYS)
      : null;
    return [
      STATUS_PHRASE[filters.status],
      horizon !== null ? `ending within ${horizon} days` : null,
      filters.propertyId ? 'one property' : null,
      filters.unitId ? 'one unit, newest lease first' : null,
      residentsPhrase(filters.residentIds),
    ].filter((phrase) => phrase !== null);
  },

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const today = dateOnlyToday();

    const forwardLooking = filters.status === 'active' || filters.withinDays !== undefined;
    const horizon =
      filters.status !== 'ended' && forwardLooking
        ? addDays(today, filters.withinDays ?? DEFAULT_HORIZON_DAYS)
        : undefined;

    const leases = await client.lease.findMany({
      where: propertyScope.leaseWhere({
        organizationId,
        ...statusWhere(filters.status, today),
        ...(horizon ? { endDate: { gte: today, lte: horizon } } : {}),
        ...(filters.propertyId ? { unit: { propertyId: filters.propertyId } } : {}),
        ...(filters.unitId ? { unitId: filters.unitId } : {}),
        ...(filters.residentIds ? { residentId: { in: filters.residentIds } } : {}),
      }),
      // A unit's history reads newest first, so a cut list keeps the current and latest tenants.
      orderBy: filters.unitId ? [{ startDate: 'desc' }, { id: 'asc' }] : { endDate: 'asc' },
      take: limit,
      select: {
        id: true,
        startDate: true,
        endDate: true,
        monthlyRent: true,
        dueDay: true,
        terminatedAt: true,
        notes: true,
        resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
        unit: { select: { id: true, unitNo: true, propertyId: true, property: { select: { name: true } } } },
      },
    });

    return leases.map((lease) => {
      const residentName = fullName(lease.resident);
      return withEntities({
      residentName,
      contactNo: lease.resident.contactNo,
      propertyName: lease.unit.property.name,
      unitNo: lease.unit.unitNo,
      startDate: lease.startDate,
      endDate: lease.endDate,
      daysToEnd: daysBetweenUtc(today, lease.endDate),
      monthlyRent: toNumber(lease.monthlyRent),
      dueDay: lease.dueDay,
      status: leaseStatus(lease.terminatedAt, lease.endDate, today),
      notes: lease.notes,
    }, [
        leaseEntity({ ...lease, unitNo: lease.unit.unitNo, residentName, today }),
        tenantEntity({ id: lease.resident.id, name: residentName, unitNo: lease.unit.unitNo }),
        unitEntity({ ...lease.unit, propertyName: lease.unit.property.name }),
      ]);
    });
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

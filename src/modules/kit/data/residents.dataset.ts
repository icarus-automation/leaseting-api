import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { PropertyScope } from '../../../core/auth/property-scope';
import type { TenantClient } from '../../../core/database/tenant-context';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { fullName } from '../../reports/report-format.util';
import { toNumber } from './dataset-format.util';
import {
  SCOPE_PHRASE,
  archivedFilter,
  defineDataset,
  flagSchema,
  idSchema,
  residentIdsSchema,
  residentsPhrase,
  scopeSchema,
} from './dataset.types';
import { tenantEntity, unitEntity, withEntities } from './kit-entity';

const params = z.object({
  scope: scopeSchema,
  propertyId: idSchema,
  residentIds: residentIdsSchema,
  hasBalance: flagSchema,
});

const LEASE_LOOKBACK = 5;

export const residentsDataset = defineDataset({
  id: 'residents',
  title: 'Tenants',
  summary:
    'The people renting: contact details, the unit and lease they are on, their rent, and ' +
    'their current outstanding balance. Use for tenant directories, contact sheets, move-out ' +
    'lists, "all my tenants", archived or former tenants.',
  paramsDoc:
    'scope (active | archived | all), property (property name), search (part of a name), ' +
    'hasBalance (true to keep only tenants who currently owe something)',
  byResident: true,
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'contactNo', header: 'Contact', kind: 'text' },
    { id: 'email', header: 'Email', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'leaseStart', header: 'Lease Start', kind: 'date' },
    { id: 'leaseEnd', header: 'Lease End', kind: 'date' },
    { id: 'monthlyRent', header: 'Monthly Rent', kind: 'money' },
    { id: 'dueDay', header: 'Due Day', kind: 'number', hint: 'day of month rent falls due' },
    { id: 'balance', header: 'Balance', kind: 'money', hint: 'currently outstanding' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'Active, Lease ended, Lease terminated, Archived, or No lease' },
  ],
  defaultColumns: ['residentName', 'contactNo', 'unitNo', 'leaseEnd', 'monthlyRent', 'balance'],

  describe: (filters) =>
    [
      filters.hasBalance ? 'tenants carrying a balance' : 'all tenants',
      SCOPE_PHRASE[filters.scope],
      residentsPhrase(filters.residentIds),
      filters.propertyId ? 'one property' : null,
    ].filter((phrase) => phrase !== null),

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const today = dateOnlyToday();

    const balances = await balancesByResident(client, organizationId, today, propertyScope, filters.propertyId);

    const residents = await client.resident.findMany({
      where: propertyScope.residentWhere({
        organizationId,
        ...archivedFilter(filters.scope),
        ...(filters.propertyId ? { leases: { some: { unit: { propertyId: filters.propertyId } } } } : {}),
        AND: [
          filters.residentIds ? { id: { in: filters.residentIds } } : {},
          filters.hasBalance ? { id: { in: [...balances.keys()] } } : {},
        ],
      }),
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      take: limit,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        contactNo: true,
        isArchived: true,
        leases: {
          where: propertyScope.leaseWhere(),
          orderBy: { startDate: 'desc' },
          take: LEASE_LOOKBACK,
          select: {
            startDate: true,
            endDate: true,
            monthlyRent: true,
            dueDay: true,
            terminatedAt: true,
            unit: { select: { id: true, unitNo: true, propertyId: true, property: { select: { name: true } } } },
          },
        },
      },
    });

    return residents.map((resident) => {
      const lease =
        resident.leases.find(
          (candidate) =>
            candidate.terminatedAt === null &&
            candidate.startDate <= today &&
            candidate.endDate >= today,
        ) ?? resident.leases[0];

      const residentName = fullName(resident);
      return withEntities({
        residentName,
        contactNo: resident.contactNo,
        email: resident.email,
        propertyName: lease?.unit.property.name ?? null,
        unitNo: lease?.unit.unitNo ?? null,
        leaseStart: lease?.startDate ?? null,
        leaseEnd: lease?.endDate ?? null,
        monthlyRent: toNumber(lease?.monthlyRent),
        dueDay: lease?.dueDay ?? null,
        balance: balances.get(resident.id) ?? 0,
        status: residentStatus(resident.isArchived, lease ?? null, today),
      }, [
        tenantEntity({ id: resident.id, name: residentName, unitNo: lease?.unit.unitNo }),
        lease
          ? unitEntity({ ...lease.unit, propertyName: lease.unit.property.name })
          : null,
      ]);
    });
  },
});

async function balancesByResident(
  client: TenantClient,
  organizationId: string,
  asOf: Date,
  propertyScope: PropertyScope,
  propertyId?: string,
): Promise<Map<string, number>> {
  const bills = await fetchOutstandingBills(client, { organizationId, asOf, propertyId, propertyScope });
  const balances = new Map<string, number>();

  for (const bill of bills) {
    const balance = bill.amount.minus(bill.paid).toNumber();
    balances.set(bill.residentId, (balances.get(bill.residentId) ?? 0) + balance);
  }
  return balances;
}

/**
 * Where a tenant stands, from the lease shown for them: their current one, or
 * else their latest. A lease ended early reads as terminated, whatever end
 * date its contract had, so a tenant who moved out never reads as active.
 */
export function residentStatus(
  isArchived: boolean,
  lease: { endDate: Date; terminatedAt: Date | null } | null,
  today: Date,
): string {
  if (isArchived) return 'Archived';
  if (!lease) return 'No lease';
  if (lease.terminatedAt) return 'Lease terminated';
  return lease.endDate < today ? 'Lease ended' : 'Active';
}

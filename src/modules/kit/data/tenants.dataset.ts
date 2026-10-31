import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { PropertyScope } from '../../../core/auth/property-scope';
import type { TenantClient } from '../../../core/database/tenant-context';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { fullName } from '../../reports/report-format.util';
import { toNumber } from './dataset-format.util';
import { nameWhere, searchSchema } from './dataset-search.util';
import {
  SCOPE_PHRASE,
  archivedFilter,
  defineDataset,
  flagSchema,
  idSchema,
  scopeSchema,
} from './dataset.types';

const params = z.object({
  scope: scopeSchema,
  propertyId: idSchema,
  search: searchSchema,
  hasBalance: flagSchema,
});

const LEASE_LOOKBACK = 5;

export const tenantsDataset = defineDataset({
  id: 'tenants',
  title: 'Tenants',
  summary:
    'The people renting: contact details, the unit and lease they are on, their rent, and ' +
    'their current outstanding balance. Use for tenant directories, contact sheets, move-out ' +
    'lists, "all my tenants", archived or former tenants.',
  paramsDoc:
    'scope (active | archived | all), propertyId, search (part of a name), ' +
    'hasBalance (true to keep only tenants who currently owe something)',
  params,
  columns: [
    { id: 'tenantName', header: 'Tenant', kind: 'text' },
    { id: 'contactNo', header: 'Contact', kind: 'text' },
    { id: 'email', header: 'Email', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'leaseStart', header: 'Lease Start', kind: 'date' },
    { id: 'leaseEnd', header: 'Lease End', kind: 'date' },
    { id: 'monthlyRent', header: 'Monthly Rent', kind: 'money' },
    { id: 'dueDay', header: 'Due Day', kind: 'number', hint: 'day of month rent falls due' },
    { id: 'balance', header: 'Balance', kind: 'money', hint: 'currently outstanding' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'Active, Archived, or No lease' },
  ],
  defaultColumns: ['tenantName', 'contactNo', 'unitNo', 'leaseEnd', 'monthlyRent', 'balance'],

  describe: (filters) =>
    [
      filters.hasBalance ? 'tenants carrying a balance' : 'all tenants',
      SCOPE_PHRASE[filters.scope],
      filters.search ? `name matching "${filters.search}"` : null,
      filters.propertyId ? 'one property' : null,
    ].filter((phrase) => phrase !== null),

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const today = dateOnlyToday();

    const balances = await balancesByTenant(client, organizationId, today, propertyScope, filters.propertyId);

    const tenants = await client.tenant.findMany({
      where: propertyScope.tenantWhere({
        organizationId,
        ...archivedFilter(filters.scope),
        ...(filters.propertyId ? { leases: { some: { unit: { propertyId: filters.propertyId } } } } : {}),
        ...nameWhere(filters.search),
        ...(filters.hasBalance ? { id: { in: [...balances.keys()] } } : {}),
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
            unit: { select: { unitNo: true, property: { select: { name: true } } } },
          },
        },
      },
    });

    return tenants.map((tenant) => {
      const lease =
        tenant.leases.find(
          (candidate) =>
            candidate.terminatedAt === null &&
            candidate.startDate <= today &&
            candidate.endDate >= today,
        ) ?? tenant.leases[0];

      return {
        tenantName: fullName(tenant),
        contactNo: tenant.contactNo,
        email: tenant.email,
        propertyName: lease?.unit.property.name ?? null,
        unitNo: lease?.unit.unitNo ?? null,
        leaseStart: lease?.startDate ?? null,
        leaseEnd: lease?.endDate ?? null,
        monthlyRent: toNumber(lease?.monthlyRent),
        dueDay: lease?.dueDay ?? null,
        balance: balances.get(tenant.id) ?? 0,
        status: tenantStatus(tenant.isArchived, Boolean(lease), lease?.endDate ?? null, today),
      };
    });
  },
});

async function balancesByTenant(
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
    balances.set(bill.tenantId, (balances.get(bill.tenantId) ?? 0) + balance);
  }
  return balances;
}

function tenantStatus(
  isArchived: boolean,
  hasLease: boolean,
  endDate: Date | null,
  today: Date,
): string {
  if (isArchived) return 'Archived';
  if (!hasLease) return 'No lease';
  return endDate && endDate < today ? 'Lease ended' : 'Active';
}

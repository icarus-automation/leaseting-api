import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { fullName } from '../../reports/report-format.util';
import { toNumber } from './dataset-format.util';
import { SCOPE_PHRASE, archivedFilter, defineDataset, idSchema, scopeSchema } from './dataset.types';

/** How each occupancy filter reads on the provenance line under the table. */
const OCCUPANCY_PHRASE: Record<'occupied' | 'vacant' | 'all', string> = {
  occupied: 'occupied units only',
  vacant: 'vacant units only',
  all: 'every unit',
};

const params = z.object({
  scope: scopeSchema,
  propertyId: idSchema,
  occupancy: z.enum(['occupied', 'vacant', 'all']).default('all').catch('all'),
});

/**
 * The unit inventory with occupancy resolved at read time.
 *
 * Occupancy is never stored — a unit is taken when a live lease covers today —
 * so it is derived here exactly as the rest of the app derives it.
 */
export const unitsDataset = defineDataset({
  id: 'units',
  title: 'Units',
  summary:
    'Every unit with its property, floor, asking rent, and whether it is occupied or vacant ' +
    'right now, including who is in it. Use for vacancy lists, rent rolls, unit inventories, ' +
    'occupancy reports, "which units are empty".',
  paramsDoc:
    'scope (active | archived | all), occupancy (occupied | vacant | all), propertyId',
  params,
  columns: [
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'floor', header: 'Floor', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'Occupied, Vacant, or Archived' },
    { id: 'tenantName', header: 'Tenant', kind: 'text' },
    { id: 'contactNo', header: 'Contact', kind: 'text' },
    { id: 'askingRent', header: 'Asking Rent', kind: 'money' },
    { id: 'contractRent', header: 'Contract Rent', kind: 'money', hint: 'the live lease' },
    { id: 'leaseEnd', header: 'Lease End', kind: 'date' },
    { id: 'notes', header: 'Notes', kind: 'text' },
  ],
  defaultColumns: ['propertyName', 'unitNo', 'status', 'tenantName', 'askingRent', 'leaseEnd'],

  describe: (filters) =>
    [
      OCCUPANCY_PHRASE[filters.occupancy],
      SCOPE_PHRASE[filters.scope],
      filters.propertyId ? 'one property' : null,
    ].filter((phrase) => phrase !== null),

  async fetch(client, filters, limit) {
    const today = dateOnlyToday();

    const units = await client.unit.findMany({
      where: {
        ...archivedFilter(filters.scope),
        ...(filters.propertyId ? { propertyId: filters.propertyId } : {}),
        // Occupancy narrows the query itself, so a "vacant units" request does
        // not read the whole building to throw most of it away.
        ...(filters.occupancy === 'all' ? {} : { leases: { [occupancyMode(filters.occupancy)]: liveLease(today) } }),
      },
      orderBy: [{ property: { name: 'asc' } }, { floor: { level: 'asc' } }, { unitNo: 'asc' }],
      take: limit,
      select: {
        unitNo: true,
        monthlyRent: true,
        notes: true,
        isArchived: true,
        floor: { select: { level: true, name: true } },
        property: { select: { name: true } },
        leases: {
          where: liveLease(today),
          take: 1,
          select: {
            monthlyRent: true,
            endDate: true,
            tenant: { select: { firstName: true, lastName: true, contactNo: true } },
          },
        },
      },
    });

    return units.map((unit) => {
      const lease = unit.leases[0];
      return {
        propertyName: unit.property.name,
        floor: unit.floor.name ?? `Level ${unit.floor.level}`,
        unitNo: unit.unitNo,
        status: unit.isArchived ? 'Archived' : lease ? 'Occupied' : 'Vacant',
        tenantName: lease ? fullName(lease.tenant) : null,
        contactNo: lease?.tenant.contactNo ?? null,
        askingRent: toNumber(unit.monthlyRent),
        contractRent: toNumber(lease?.monthlyRent),
        leaseEnd: lease?.endDate ?? null,
        notes: unit.notes,
      };
    });
  },
});

/** A lease that covers today and has not been ended early. */
function liveLease(today: Date) {
  return { terminatedAt: null, startDate: { lte: today }, endDate: { gte: today } };
}

function occupancyMode(occupancy: 'occupied' | 'vacant'): 'some' | 'none' {
  return occupancy === 'occupied' ? 'some' : 'none';
}

import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { fullName } from '../../reports/report-format.util';
import { toNumber } from './dataset-format.util';
import { SCOPE_PHRASE, archivedFilter, defineDataset, idSchema, scopeSchema } from './dataset.types';
import { tenantEntity, unitEntity, withEntities } from './kit-entity';

const OCCUPANCY_PHRASE: Record<'occupied' | 'vacant' | 'all', string> = {
  occupied: 'occupied units only',
  vacant: 'vacant units only',
  all: 'every unit',
};

const params = z.object({
  scope: scopeSchema,
  propertyId: idSchema,
  /** Set by Kit to the units a search found, never by the router. */
  unitIds: z.array(z.uuid()).min(1).max(50).optional().catch(undefined),
  occupancy: z.enum(['occupied', 'vacant', 'all']).default('all').catch('all'),
});

export const unitsDataset = defineDataset({
  id: 'units',
  title: 'Units',
  summary:
    'Every unit with its property, floor, asking rent, and whether it is occupied or vacant ' +
    'right now, including who is in it. Use for vacancy lists, rent rolls, unit inventories, ' +
    'occupancy reports, "which units are empty".',
  paramsDoc:
    'scope (active | archived | all), occupancy (occupied | vacant | all), property (property name)',
  params,
  columns: [
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'floor', header: 'Floor', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'Occupied, Vacant, or Archived' },
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'contactNo', header: 'Contact', kind: 'text' },
    { id: 'askingRent', header: 'Asking Rent', kind: 'money' },
    { id: 'contractRent', header: 'Contract Rent', kind: 'money', hint: 'the live lease' },
    { id: 'leaseEnd', header: 'Lease End', kind: 'date' },
    { id: 'notes', header: 'Notes', kind: 'text' },
  ],
  defaultColumns: ['propertyName', 'unitNo', 'status', 'residentName', 'askingRent', 'leaseEnd'],

  describe: (filters) =>
    [
      OCCUPANCY_PHRASE[filters.occupancy],
      SCOPE_PHRASE[filters.scope],
      filters.propertyId ? 'one property' : null,
      filters.unitIds ? `${filters.unitIds.length === 1 ? 'one unit' : `${filters.unitIds.length} units`} found by number` : null,
    ].filter((phrase) => phrase !== null),

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const today = dateOnlyToday();

    const units = await client.unit.findMany({
      where: propertyScope.unitWhere({
        organizationId,
        ...archivedFilter(filters.scope),
        ...(filters.propertyId ? { propertyId: filters.propertyId } : {}),
        ...(filters.unitIds ? { id: { in: filters.unitIds } } : {}),
        ...(filters.occupancy === 'all' ? {} : { leases: { [occupancyMode(filters.occupancy)]: liveLease(today) } }),
      }),
      orderBy: [{ property: { name: 'asc' } }, { floor: { level: 'asc' } }, { unitNo: 'asc' }],
      take: limit,
      select: {
        id: true,
        unitNo: true,
        propertyId: true,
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
            resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
          },
        },
      },
    });

    return units.map((unit) => {
      const lease = unit.leases[0];
      const residentName = lease ? fullName(lease.resident) : null;
      return withEntities({
        propertyName: unit.property.name,
        floor: unit.floor.name ?? `Level ${unit.floor.level}`,
        unitNo: unit.unitNo,
        status: unit.isArchived ? 'Archived' : lease ? 'Occupied' : 'Vacant',
        residentName,
        contactNo: lease?.resident.contactNo ?? null,
        askingRent: toNumber(unit.monthlyRent),
        contractRent: toNumber(lease?.monthlyRent),
        leaseEnd: lease?.endDate ?? null,
        notes: unit.notes,
      }, [
        unitEntity({ ...unit, propertyName: unit.property.name, occupied: Boolean(lease) }),
        lease && residentName ? tenantEntity({ id: lease.resident.id, name: residentName, unitNo: unit.unitNo }) : null,
      ]);
    });
  },
});

function liveLease(today: Date) {
  return { terminatedAt: null, startDate: { lte: today }, endDate: { gte: today } };
}

function occupancyMode(occupancy: 'occupied' | 'vacant'): 'some' | 'none' {
  return occupancy === 'occupied' ? 'some' : 'none';
}

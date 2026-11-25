import { Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { PropertyScope } from '../../../core/auth/property-scope';
import type { TenantClient } from '../../../core/database/tenant-context';
import { fullName } from '../../reports/report-format.util';
import { nameTerms, nameWhere } from '../data/dataset-search.util';

/** A tenant as Kit names one: who they are and the unit they live in. */
export interface KitResident {
  id: string;
  name: string;
  unitNo: string | null;
  propertyName: string | null;
}

export interface NamedResident extends KitResident {
  isArchived: boolean;
}

/** Where a lookup reads: one organization, within the asker's property limits. */
export interface ResidentLookup {
  client: TenantClient;
  organizationId: string;
  propertyScope: PropertyScope;
}

export const MENTION_SEARCH_LIMIT = 8;

/** Enough for any real name filter; a list narrowed past it is cut, never widened. */
const NAME_MATCH_LIMIT = 200;

const HOME_LOOKBACK = 5;

const ORDER_BY_NAME: Prisma.ResidentOrderByWithRelationInput[] = [
  { firstName: 'asc' },
  { lastName: 'asc' },
  { id: 'asc' },
];

const UNIT_SELECT = { unitNo: true, property: { select: { name: true } } } as const;

/**
 * Active tenants for the mention picker. Each search word must match the first
 * name, the last name, or the start of a unit number on one of their leases.
 */
export async function searchMentionableResidents(
  lookup: ResidentLookup,
  search: string | undefined,
  limit = MENTION_SEARCH_LIMIT,
): Promise<KitResident[]> {
  const { client, organizationId, propertyScope } = lookup;
  const terms = nameTerms(search ?? '');
  const residents = await client.resident.findMany({
    where: propertyScope.residentWhere({
      organizationId,
      isArchived: false,
      ...(terms.length > 0 ? { AND: terms.map((term) => pickerTermWhere(term, propertyScope)) } : {}),
    }),
    orderBy: ORDER_BY_NAME,
    take: limit,
    select: residentSelect(propertyScope),
  });
  return residents.map(toKitResident);
}

/**
 * The given tenants, when each one is active and within the asker's scope.
 * Ids that are archived, in another organization or outside the asker's
 * properties are simply missing from the result.
 */
export async function findMentionableResidents(
  lookup: ResidentLookup,
  residentIds: readonly string[],
): Promise<KitResident[]> {
  if (residentIds.length === 0) return [];
  const { client, organizationId, propertyScope } = lookup;
  const residents = await client.resident.findMany({
    where: propertyScope.residentWhere({ organizationId, isArchived: false, id: { in: [...residentIds] } }),
    select: residentSelect(propertyScope),
  });
  return residents.map(toKitResident);
}

/** Every tenant in scope, archived ones too, whose name matches a typed name. */
export async function findResidentsNamed(lookup: ResidentLookup, search: string): Promise<NamedResident[]> {
  const { client, organizationId, propertyScope } = lookup;
  const residents = await client.resident.findMany({
    where: propertyScope.residentWhere({ organizationId, ...nameWhere(search) }),
    orderBy: ORDER_BY_NAME,
    take: NAME_MATCH_LIMIT,
    select: residentSelect(propertyScope),
  });
  return residents.map((resident) => ({ ...toKitResident(resident), isArchived: resident.isArchived }));
}

function pickerTermWhere(term: string, propertyScope: PropertyScope): Prisma.ResidentWhereInput {
  return {
    OR: [
      { firstName: { contains: term, mode: 'insensitive' } },
      { lastName: { contains: term, mode: 'insensitive' } },
      { leases: { some: propertyScope.leaseWhere({ unit: { unitNo: { startsWith: term, mode: 'insensitive' } } }) } },
    ],
  };
}

function residentSelect(propertyScope: PropertyScope) {
  return {
    id: true,
    firstName: true,
    lastName: true,
    isArchived: true,
    leases: {
      where: propertyScope.leaseWhere(),
      orderBy: { startDate: 'desc' },
      take: HOME_LOOKBACK,
      select: { startDate: true, endDate: true, terminatedAt: true, unit: { select: UNIT_SELECT } },
    },
    ownerships: {
      where: propertyScope.ownershipWhere(),
      orderBy: { startDate: 'desc' },
      take: HOME_LOOKBACK,
      select: { startDate: true, endDate: true, unit: { select: UNIT_SELECT } },
    },
  } satisfies Prisma.ResidentSelect;
}

type SelectedResident = Prisma.ResidentGetPayload<{ select: ReturnType<typeof residentSelect> }>;

function toKitResident(resident: SelectedResident): KitResident {
  const home = homeUnit(resident);
  return {
    id: resident.id,
    name: fullName(resident),
    unitNo: home?.unitNo ?? null,
    propertyName: home?.property.name ?? null,
  };
}

/** The unit they live in now, else the one they had most recently. */
function homeUnit(resident: SelectedResident): SelectedResident['leases'][number]['unit'] | null {
  const today = dateOnlyToday();
  const currentLease = resident.leases.find(
    (lease) => lease.terminatedAt === null && lease.startDate <= today && lease.endDate >= today,
  );
  const currentOwnership = resident.ownerships.find(
    (ownership) => ownership.startDate <= today && (ownership.endDate === null || ownership.endDate >= today),
  );
  return (
    currentLease?.unit ??
    currentOwnership?.unit ??
    resident.leases[0]?.unit ??
    resident.ownerships[0]?.unit ??
    null
  );
}

import { Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { searchTiers } from '../../../common/utils/text-search.util';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { findCloseResidents } from '../../../core/database/close-names';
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

/**
 * Where a tenant stands, by their leases and ownerships: living in a unit now,
 * moving in later, moved out, or never given a unit (a newcomer mid-onboarding).
 */
export type MentionStatus = 'ACTIVE' | 'UPCOMING' | 'FORMER' | 'NONE';

/** A tenant the @ picker offers, with where they stand, so a former tenant is labeled. */
export interface MentionableResident extends KitResident {
  status: MentionStatus;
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
 * Tenants for the mention picker. With nothing typed it lists active and
 * upcoming tenants only. A search lists those first, then the rest it matches:
 * former tenants and newcomers with no unit yet, each labeled by `status`.
 * Archived tenants never appear. Each search word must match the first name,
 * the last name, or the start of a unit number on one of their leases. Tenants whose
 * name is only a likely typo away fill the places those leave, in the same order.
 */
export async function searchMentionableResidents(
  lookup: ResidentLookup,
  search: string | undefined,
  limit = MENTION_SEARCH_LIMIT,
): Promise<MentionableResident[]> {
  const { client, organizationId, propertyScope } = lookup;
  const terms = nameTerms(search ?? '');
  const today = dateOnlyToday();
  const staying = stayingWhere(propertyScope, today);
  const find = async (matching: Prisma.ResidentWhereInput, isStaying: boolean, take: number) => {
    const standing = isStaying ? staying : { NOT: staying };
    const residents = await client.resident.findMany({
      where: propertyScope.residentWhere({ organizationId, isArchived: false, AND: [standing, matching] }),
      orderBy: ORDER_BY_NAME,
      take,
      select: residentSelect(propertyScope),
    });
    return residents.map((resident) => toMentionable(resident, isStaying, today));
  };
  if (terms.length === 0) return find({}, true, limit);

  const closeIds = await findCloseResidents(lookup, terms);
  const { exact, close } = searchTiers<Prisma.ResidentWhereInput>(
    terms,
    (term) => pickerTermWhere(term, propertyScope),
    new Map([...closeIds].map(([term, ids]) => [term, { id: { in: ids } }])),
  );
  const found: MentionableResident[] = [];
  for (const matching of [exact, close]) {
    for (const isStaying of [true, false]) {
      if (matching && found.length < limit) found.push(...(await find(matching, isStaying, limit - found.length)));
    }
  }
  return found;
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

/**
 * In a unit now or later: a lease that is neither terminated nor over, or an
 * ownership that has not ended. The client's lease badge reads leases the same way.
 */
function stayingWhere(propertyScope: PropertyScope, today: Date): Prisma.ResidentWhereInput {
  return {
    OR: [
      { leases: { some: propertyScope.leaseWhere({ terminatedAt: null, endDate: { gte: today } }) } },
      {
        ownerships: {
          some: propertyScope.ownershipWhere({ OR: [{ endDate: null }, { endDate: { gte: today } }] }),
        },
      },
    ],
  };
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

/** `staying` says whether the resident matched `stayingWhere`; the rest is read from their rows. */
function toMentionable(resident: SelectedResident, staying: boolean, today: Date): MentionableResident {
  const hasHome = currentLease(resident, today) !== undefined || currentOwnership(resident, today) !== undefined;
  const hadAny = resident.leases.length > 0 || resident.ownerships.length > 0;
  const status: MentionStatus = staying ? (hasHome ? 'ACTIVE' : 'UPCOMING') : hadAny ? 'FORMER' : 'NONE';
  return { ...toKitResident(resident), status };
}

/** The unit they live in now, else the one they had most recently. */
function homeUnit(resident: SelectedResident): SelectedResident['leases'][number]['unit'] | null {
  const today = dateOnlyToday();
  return (
    currentLease(resident, today)?.unit ??
    currentOwnership(resident, today)?.unit ??
    resident.leases[0]?.unit ??
    resident.ownerships[0]?.unit ??
    null
  );
}

function currentLease(resident: SelectedResident, today: Date): SelectedResident['leases'][number] | undefined {
  return resident.leases.find(
    (lease) => lease.terminatedAt === null && lease.startDate <= today && lease.endDate >= today,
  );
}

function currentOwnership(
  resident: SelectedResident,
  today: Date,
): SelectedResident['ownerships'][number] | undefined {
  return resident.ownerships.find(
    (ownership) => ownership.startDate <= today && (ownership.endDate === null || ownership.endDate >= today),
  );
}

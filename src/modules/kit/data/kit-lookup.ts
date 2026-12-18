import { Prisma } from '@prisma/client';

import { findResidentsNamed } from '../residents/resident-lookup';
import { sameName } from './dataset-search.util';
import type { DatasetContext, DatasetResult, KitDataset } from './dataset.types';
import { leasesDataset } from './leases.dataset';
import { propertiesDataset } from './properties.dataset';
import { residentsDataset } from './residents.dataset';
import { unitsDataset } from './units.dataset';

/** How a dataset says it was narrowed to one property; a resolved name takes its place. */
export const ONE_PROPERTY_PHRASE = 'one property';

/** The most records of one kind a search shows, before saying there are more. */
export const FIND_LIMIT = 8;

/** Enough for any portfolio a property name is matched against. */
const PROPERTY_SCAN_LIMIT = 500;
const UNIT_MATCH_LIMIT = 20;
/** Shorter than this, a partial unit number matches too much to be useful. */
const MIN_PARTIAL_UNIT_CHARS = 2;
/** Property names suggested back when a typed one matches none. */
const KNOWN_PROPERTIES_SHOWN = 10;

/** Words a user puts before a unit number: "unit 4B", "room 12", "#101". */
const UNIT_PREFIX = /^(?:units?|rooms?|rm|apt|apartment|no|number|door|kwarto|#)\.?\s*/i;

export interface PropertyOption {
  id: string;
  name: string;
  city: string | null;
}

/** A typed property name, settled within the asker's properties. */
export type PropertyMatch =
  | { kind: 'found'; property: PropertyOption }
  | { kind: 'no_match'; search: string; known: string[] }
  | { kind: 'ambiguous'; search: string; candidates: PropertyOption[] };

export type UnresolvedProperty = Exclude<PropertyMatch, { kind: 'found' }>;

export interface UnitMatch {
  id: string;
  unitNo: string;
  propertyId: string;
  propertyName: string;
  isArchived: boolean;
}

export interface UnitSearch {
  units: UnitMatch[];
  /** False when no unit had the number exactly and these only contain it. */
  exact: boolean;
}

export interface FindInput {
  /** A tenant's name, a unit number or a property name, as the user wrote it. */
  query: string;
  /** Narrows tenants and units to one property, by name. */
  property?: string;
}

export type FindOutcome =
  | {
      kind: 'found';
      query: string;
      /** Each kind of record found, read through its dataset: tenants, units, one property. */
      results: DatasetResult[];
      /** Properties whose name fits the query, when more than one does. */
      properties: PropertyOption[];
      /** What the matches mean for the reply, like a name two tenants share. */
      notes: string[];
    }
  | { kind: 'property'; match: UnresolvedProperty };

export interface UnitHistoryInput {
  unit: string;
  property?: string;
}

export type UnitHistoryOutcome =
  | { kind: 'records'; unit: UnitMatch; result: DatasetResult }
  | { kind: 'no_unit'; unitNo: string; property: string | null }
  | { kind: 'ambiguous_unit'; unitNo: string; candidates: UnitMatch[] }
  | { kind: 'property'; match: UnresolvedProperty };

/** Every property the asker may see, archived ones too, matched against a typed name. */
export async function matchProperty(context: DatasetContext, search: string): Promise<PropertyMatch> {
  const properties = await context.client.property.findMany({
    where: context.propertyScope.propertyWhere({ organizationId: context.organizationId }),
    orderBy: { name: 'asc' },
    take: PROPERTY_SCAN_LIMIT,
    select: { id: true, name: true, city: true },
  });
  return pickProperty(properties, search);
}

/**
 * Which property a typed name means: one whose name it is exactly, else one
 * whose name and city hold every word typed. Two or more is a question for
 * the user, never a guess.
 */
export function pickProperty(properties: readonly PropertyOption[], search: string): PropertyMatch {
  const needle = normalize(search);
  const exact = needle ? properties.filter((property) => normalize(property.name) === needle) : [];
  if (exact.length === 1) return { kind: 'found', property: exact[0] };
  if (exact.length > 1) return { kind: 'ambiguous', search, candidates: exact };

  const words = needle.split(' ').filter(Boolean);
  const partial =
    words.length === 0
      ? []
      : properties.filter((property) => {
          const haystack = normalize(`${property.name} ${property.city ?? ''}`);
          return words.every((word) => haystack.includes(word));
        });
  if (partial.length === 1) return { kind: 'found', property: partial[0] };
  if (partial.length > 1) return { kind: 'ambiguous', search, candidates: partial };
  return {
    kind: 'no_match',
    search,
    known: properties.slice(0, KNOWN_PROPERTIES_SHOWN).map((property) => property.name),
  };
}

/** A unit number as typed, without the "unit", "room" or "#" in front of it. */
export function cleanUnitNo(value: string): string {
  let unitNo = value.trim();
  for (let previous = ''; previous !== unitNo; ) {
    previous = unitNo;
    unitNo = unitNo.replace(UNIT_PREFIX, '').trim();
  }
  return unitNo.replace(/^[\s:.#-]+|[\s.,;:?!]+$/g, '');
}

/**
 * Units numbered `unitNo` within the asker's properties, archived ones too:
 * the exact number first, ignoring case, else any number containing it.
 */
export async function findUnitsNumbered(
  context: DatasetContext,
  unitNo: string,
  propertyId?: string,
): Promise<UnitSearch> {
  const find = (filter: Prisma.StringFilter<'Unit'>) =>
    context.client.unit.findMany({
      where: context.propertyScope.unitWhere({
        organizationId: context.organizationId,
        ...(propertyId ? { propertyId } : {}),
        unitNo: filter,
      }),
      orderBy: [{ property: { name: 'asc' } }, { unitNo: 'asc' }],
      take: UNIT_MATCH_LIMIT,
      select: { id: true, unitNo: true, propertyId: true, isArchived: true, property: { select: { name: true } } },
    });

  if (!unitNo) return { units: [], exact: true };
  const exact = await find({ equals: unitNo, mode: 'insensitive' });
  if (exact.length > 0 || unitNo.length < MIN_PARTIAL_UNIT_CHARS) return { units: exact.map(toUnitMatch), exact: true };
  const partial = await find({ contains: unitNo, mode: 'insensitive' });
  return { units: partial.map(toUnitMatch), exact: false };
}

/**
 * One search across tenants (current and former), units and properties, for
 * a question that names one of them without saying which kind it is. Every
 * read stays within the asker's properties, and each kind comes back through
 * its own dataset, so the rows carry what a reply can link to.
 */
export async function findRecords(context: DatasetContext, input: FindInput): Promise<FindOutcome> {
  let property: PropertyOption | null = null;
  if (input.property?.trim()) {
    const match = await matchProperty(context, input.property);
    if (match.kind !== 'found') return { kind: 'property', match };
    property = match.property;
  }

  const query = input.query.trim();
  const unitNo = cleanUnitNo(query);
  const hasLetters = /\p{L}/u.test(query);
  const looksLikeUnit = /\d/.test(unitNo) || (UNIT_PREFIX.test(query) && unitNo.length > 0);

  const [named, unitSearch, propertyMatch] = await Promise.all([
    hasLetters ? findResidentsNamed(context, query) : Promise.resolve([]),
    looksLikeUnit ? findUnitsNumbered(context, unitNo, property?.id) : Promise.resolve({ units: [], exact: true }),
    hasLetters && !property && !looksLikeUnit ? matchProperty(context, query) : Promise.resolve(null),
  ]);

  const results: DatasetResult[] = [];
  const notes: string[] = [];

  if (named.length > 0) {
    const residentIds = named.slice(0, FIND_LIMIT).map((resident) => resident.id);
    results.push(
      await readFound(context, residentsDataset, { scope: 'all', residentIds, propertyId: property?.id }, named.length),
    );
    const sharing = named.filter((resident) => sameName(resident.name, query));
    if (sharing.length > 1) {
      notes.push(
        `${sharing.length} tenants are named "${query}". Before saying anything about one of them, ask which one, ` +
          'naming each by unit and property.',
      );
    }
  }

  const { units } = unitSearch;
  if (units.length > 0) {
    const unitIds = units.slice(0, FIND_LIMIT).map((unit) => unit.id);
    results.push(await readFound(context, unitsDataset, { scope: 'all', unitIds }, units.length));
    notes.push(...unitNotes(unitNo, unitSearch));
  }

  let properties: PropertyOption[] = [];
  if (propertyMatch?.kind === 'found') {
    results.push(await readFound(context, propertiesDataset, { scope: 'all', propertyId: propertyMatch.property.id }, 1));
  } else if (propertyMatch?.kind === 'ambiguous') {
    properties = propertyMatch.candidates;
    notes.push(`Several properties match "${query}". If the user means a property, ask which one.`);
  }

  if (results.length === 0 && properties.length === 0) {
    notes.push(`Nothing matches "${query}" among their tenants (current or former), units or properties.`);
  }
  return { kind: 'found', query, results, properties, notes };
}

/** Every lease a unit has had, current and past, newest first. */
export async function unitHistory(
  context: DatasetContext,
  input: UnitHistoryInput,
  limit: number,
): Promise<UnitHistoryOutcome> {
  let property: PropertyOption | null = null;
  if (input.property?.trim()) {
    const match = await matchProperty(context, input.property);
    if (match.kind !== 'found') return { kind: 'property', match };
    property = match.property;
  }

  const unitNo = cleanUnitNo(input.unit);
  const { units } = await findUnitsNumbered(context, unitNo, property?.id);
  if (units.length === 0) return { kind: 'no_unit', unitNo: unitNo || input.unit.trim(), property: property?.name ?? null };
  if (units.length > 1) return { kind: 'ambiguous_unit', unitNo, candidates: units };

  const [unit] = units;
  const { rows, applied } = await leasesDataset.run(context, { status: 'all', unitId: unit.id }, limit + 1);
  return {
    kind: 'records',
    unit,
    result: {
      dataset: leasesDataset,
      rows: rows.slice(0, limit),
      truncated: rows.length > limit,
      applied: [...applied, `Unit ${unit.unitNo} at ${unit.propertyName}`],
    },
  };
}

async function readFound(
  context: DatasetContext,
  dataset: KitDataset,
  params: Record<string, unknown>,
  matched: number,
): Promise<DatasetResult> {
  const { rows, applied } = await dataset.run(context, params, FIND_LIMIT);
  return { dataset, rows, truncated: matched > FIND_LIMIT, applied };
}

function unitNotes(unitNo: string, search: UnitSearch): string[] {
  const notes: string[] = [];
  if (!search.exact) notes.push(`No unit is numbered exactly "${unitNo}"; these unit numbers contain it.`);
  const places = [...new Set(search.units.map((unit) => unit.propertyName))];
  if (search.exact && places.length > 1) {
    notes.push(
      `Unit ${unitNo} exists at ${places.join(', ')}. Unless the user already said which property, ` +
        'ask which one before answering about it.',
    );
  }
  return notes;
}

function toUnitMatch(unit: {
  id: string;
  unitNo: string;
  propertyId: string;
  isArchived: boolean;
  property: { name: string };
}): UnitMatch {
  return {
    id: unit.id,
    unitNo: unit.unitNo,
    propertyId: unit.propertyId,
    propertyName: unit.property.name,
    isArchived: unit.isArchived,
  };
}

/** Lowercase words without punctuation: "St. Jude's" reads as "st jude s". */
function normalize(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

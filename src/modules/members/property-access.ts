import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PropertyScope } from '../../core/auth/property-scope';

/**
 * Property limits as the team, invitation and attendant routes read and
 * write them. A list of property ids; empty means every property. Who may set
 * them lives in member-policy.ts.
 */

export const PROPERTY_ACCESS_ERROR_CODES = {
  unknownProperty: 'UNKNOWN_PROPERTY',
  notHeld: 'PROPERTY_NOT_HELD',
  ownerNotLimited: 'OWNER_NOT_LIMITED',
} as const;

export const PROPERTY_ACCESS_MESSAGES = {
  unknownProperty: 'Some of these properties do not exist or are archived. Reload the property list and try again.',
  notHeld: "You can't give someone access to properties you don't have yourself.",
  beyondYours:
    "This person has access to properties you don't have. Only an owner or an admin with every property can change it.",
  ownerNotLimited: 'Owners always have access to every property.',
} as const;

export const MAX_PROPERTY_LIMITS = 500;

export interface PropertyRef {
  id: string;
  name: string;
  isArchived: boolean;
}

export interface PropertyAccessResponse {
  /** False: every property, including ones added later. Owners are never limited. */
  isLimited: boolean;
  /** Every property they are limited to. Empty when not limited. */
  propertyIds: string[];
  /**
   * The properties in `propertyIds` the caller can see themselves, with
   * names, sorted by name. Shorter than `propertyIds` when the caller is
   * limited to fewer properties.
   */
  properties: PropertyRef[];
}

interface PropertyReader {
  property: {
    findMany(args: {
      where: Prisma.PropertyWhereInput;
      select: { id: true; name: true; isArchived: true };
    }): PromiseLike<PropertyRef[]>;
  };
}

/** One id once each, in a stable order, so equal limits compare equal. */
export function normalizePropertyIds(propertyIds: readonly string[]): string[] {
  return [...new Set(propertyIds)].sort();
}

/** The limits that apply: owners have every property whatever is stored. */
export function effectivePropertyIds(role: string, storedPropertyIds: readonly string[]): string[] {
  return [...(PropertyScope.forMember(role, storedPropertyIds).propertyIds ?? [])].sort();
}

export function samePropertyIds(left: readonly string[], right: readonly string[]): boolean {
  const [a, b] = [normalizePropertyIds(left), normalizePropertyIds(right)];
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** Names for these properties, leaving out any the viewer can't see. Archived ones included. */
export async function findPropertyRefs(
  db: PropertyReader,
  organizationId: string,
  propertyIds: readonly string[],
  viewer: PropertyScope,
): Promise<Map<string, PropertyRef>> {
  const ids = [...new Set(propertyIds)].filter((id) => viewer.includes(id));
  if (ids.length === 0) return new Map();

  const properties = await db.property.findMany({
    where: { organizationId, id: { in: ids } },
    select: { id: true, name: true, isArchived: true },
  });
  return new Map(properties.map((property) => [property.id, property]));
}

export function toPropertyAccess(
  propertyIds: readonly string[],
  refs: ReadonlyMap<string, PropertyRef>,
): PropertyAccessResponse {
  const properties = propertyIds
    .flatMap((id) => refs.get(id) ?? [])
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { isLimited: propertyIds.length > 0, propertyIds: [...propertyIds], properties };
}

/** 400 unless every id is an unarchived property of this organization. */
export async function assertAssignableProperties(
  db: PropertyReader,
  organizationId: string,
  propertyIds: readonly string[],
): Promise<void> {
  if (propertyIds.length === 0) return;

  const found = await db.property.findMany({
    where: { organizationId, id: { in: [...propertyIds] }, isArchived: false },
    select: { id: true, name: true, isArchived: true },
  });
  const foundIds = new Set(found.map((property) => property.id));
  const missing = propertyIds.filter((id) => !foundIds.has(id));
  if (missing.length === 0) return;

  throw new BadRequestException({
    error: 'Bad Request',
    code: PROPERTY_ACCESS_ERROR_CODES.unknownProperty,
    message: PROPERTY_ACCESS_MESSAGES.unknownProperty,
    details: { propertyIds: missing },
  });
}

/** What the audit log keeps of a set of limits: ids and the names they had then. */
export function propertyAccessSnapshot(
  propertyIds: readonly string[],
  refs: ReadonlyMap<string, PropertyRef>,
): { propertyIds: string[]; propertyNames: (string | null)[] } {
  return {
    propertyIds: [...propertyIds],
    propertyNames: propertyIds.map((id) => refs.get(id)?.name ?? null),
  };
}

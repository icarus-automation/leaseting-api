import { InternalServerErrorException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * A bill belongs to a resident plus exactly one billing source: a lease or a
 * unit ownership. Code that raises a bill, or needs a bill's unit or property,
 * goes through these helpers. The check and the period guard live in
 * prisma/rls/tenant-policies.sql.
 *
 * Filter a resident's bills on `Bill.residentId`, never through the source:
 * that reaches every bill they owe, whatever its source.
 */

export interface BillSourceColumns {
  residentId: string;
  leaseId: string | null;
  ownershipId: string | null;
}

/** The resident and source of a bill raised under `lease`. */
export function leaseBillSource(lease: { id: string; residentId: string }): BillSourceColumns {
  return { residentId: lease.residentId, leaseId: lease.id, ownershipId: null };
}

/** The resident and source of a bill raised under a unit ownership. */
export function ownershipBillSource(ownership: { id: string; residentId: string }): BillSourceColumns {
  return { residentId: ownership.residentId, leaseId: null, ownershipId: ownership.id };
}

/** The resident and source a follow-on bill, such as a late fee, copies from `bill`. */
export function billSourceOf(bill: BillSourceColumns): BillSourceColumns {
  return { residentId: bill.residentId, leaseId: bill.leaseId, ownershipId: bill.ownershipId };
}

/** A Prisma `select`/`include` fragment for the unit behind a bill's source. */
export function billSourceUnitSelect<const S extends Prisma.UnitSelect>(unit: S) {
  return {
    lease: { select: { unit: { select: unit } } },
    ownership: { select: { unit: { select: unit } } },
  };
}

/** The unit behind a bill's source, read with {@link billSourceUnitSelect}. */
export function billSourceUnit<U>(bill: {
  lease: { unit: U } | null;
  ownership: { unit: U } | null;
}): U {
  if (bill.lease) return bill.lease.unit;
  if (bill.ownership) return bill.ownership.unit;
  throw new InternalServerErrorException('This bill has no billing source');
}

/**
 * Joins the unit `u` behind a bill's source in raw SQL. The bill, or a row that carries its
 * `lease_id` and `ownership_id`, is aliased `b`.
 */
export const BILL_SOURCE_UNIT_JOIN_SQL = Prisma.sql`
  LEFT JOIN leases ON leases.id = b.lease_id
  LEFT JOIN unit_ownerships ON unit_ownerships.id = b.ownership_id
  JOIN units u ON u.id = COALESCE(leases.unit_id, unit_ownerships.unit_id)`;

/** Bills whose source's unit matches `unit`, such as `{ propertyId }`. */
export function billSourceUnitWhere(unit: Prisma.UnitWhereInput): Prisma.BillWhereInput {
  return { OR: [{ lease: { unit } }, { ownership: { unit } }] };
}

/**
 * The lease behind a bill, for the few features that remain lease-only.
 */
export function leaseSourceId(bill: { leaseId: string | null }): string {
  if (bill.leaseId) return bill.leaseId;
  throw new UnprocessableEntityException('This bill is not under a lease');
}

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

/** The resident and source of a bill raised under an ownership. No writer calls this yet. */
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

/** Bills whose source's unit matches `unit`, such as `{ propertyId }`. */
export function billSourceUnitWhere(unit: Prisma.UnitWhereInput): Prisma.BillWhereInput {
  return { OR: [{ lease: { unit } }, { ownership: { unit } }] };
}

/**
 * The lease behind a bill, for features that are still lease-bound, such as a
 * payment submission recording its lease.
 */
export function leaseSourceId(bill: { leaseId: string | null }): string {
  if (bill.leaseId) return bill.leaseId;
  throw new UnprocessableEntityException('This bill is not under a lease');
}

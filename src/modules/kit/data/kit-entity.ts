import { BillType, Prisma } from '@prisma/client';

import { billLabel } from '../../bills/bill-type-labels.const';
import { formatDate, formatPeso } from '../query/grid-query.types';
import type { DatasetRow } from './dataset.types';

/**
 * A record a Kit reply can link to as a chip. Every one comes from a row a
 * dataset read during that reply, never from the model's text.
 * `work_order` and `payment_submission` are part of the contract, but no Kit
 * dataset reads them yet.
 */
export const KIT_ENTITY_TYPES = ['bill', 'tenant', 'unit', 'property', 'lease', 'work_order', 'payment_submission'] as const;
export type KitEntityType = (typeof KIT_ENTITY_TYPES)[number];

export interface KitEntity {
  type: KitEntityType;
  id: string;
  label: string;
  sublabel?: string;
  status?: string;
  /** Only where the client needs a parent to route: a unit opens inside its property. */
  propertyId?: string;
  unitId?: string;
}

/**
 * Where a row keeps the records it came from. A symbol key: digests, documents
 * and canned replies read rows by column id, and JSON skips symbols, so ids
 * never reach the model or a file.
 */
const ROW_ENTITIES = Symbol('kitRowEntities');

type RowWithEntities = DatasetRow & { [ROW_ENTITIES]?: KitEntity[] };

/** The row, carrying `entities` (most relevant first). Missing ones are skipped. */
export function withEntities<R extends DatasetRow>(row: R, entities: readonly (KitEntity | null)[]): R {
  return Object.assign(row, { [ROW_ENTITIES]: entities.filter((entity) => entity !== null) });
}

export function rowEntities(row: DatasetRow): KitEntity[] {
  return (row as RowWithEntities)[ROW_ENTITIES] ?? [];
}

function unitText(unitNo: string | null | undefined): string | undefined {
  return unitNo ? `Unit ${unitNo}` : undefined;
}

export function tenantEntity(resident: { id: string; name: string; unitNo?: string | null }): KitEntity {
  return { type: 'tenant', id: resident.id, label: resident.name, sublabel: unitText(resident.unitNo) };
}

export function unitEntity(unit: {
  id: string;
  unitNo: string;
  propertyId: string;
  propertyName: string;
  occupied?: boolean;
}): KitEntity {
  return {
    type: 'unit',
    id: unit.id,
    label: `Unit ${unit.unitNo}`,
    sublabel: unit.propertyName,
    ...(unit.occupied === undefined ? {} : { status: unit.occupied ? 'OCCUPIED' : 'VACANT' }),
    propertyId: unit.propertyId,
  };
}

export function propertyEntity(property: { id: string; name: string; city?: string | null }): KitEntity {
  return { type: 'property', id: property.id, label: property.name, sublabel: property.city ?? undefined };
}

/**
 * A bill, showing `amount` (the balance for an open bill). An unpaid bill is
 * overdue once its due date is before `asOf`.
 */
export function billEntity(bill: {
  id: string;
  type: BillType;
  chargeName?: string | null;
  dueDate: Date;
  amount: Prisma.Decimal | number;
  paid: boolean;
  asOf: Date;
}): KitEntity {
  return {
    type: 'bill',
    id: bill.id,
    label: `${billLabel({ type: bill.type, chargeName: bill.chargeName ?? null })} · due ${formatDate(isoDay(bill.dueDate))}`,
    sublabel: formatPeso(Number(bill.amount)),
    status: billStatus(bill),
  };
}

function billStatus(bill: { dueDate: Date; paid: boolean; asOf: Date }): string {
  if (bill.paid) return 'PAID';
  return bill.dueDate < bill.asOf ? 'OVERDUE' : 'UNPAID';
}

export function leaseEntity(lease: {
  id: string;
  unitNo: string;
  residentName: string;
  startDate: Date;
  endDate: Date;
  terminatedAt: Date | null;
  today: Date;
}): KitEntity {
  return {
    type: 'lease',
    id: lease.id,
    label: `Lease · Unit ${lease.unitNo}`,
    sublabel: lease.residentName,
    status: leaseStatus(lease),
  };
}

function leaseStatus(lease: { startDate: Date; endDate: Date; terminatedAt: Date | null; today: Date }): string {
  if (lease.terminatedAt) return 'TERMINATED';
  if (lease.endDate < lease.today) return 'EXPIRED';
  return lease.startDate > lease.today ? 'UPCOMING' : 'ACTIVE';
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

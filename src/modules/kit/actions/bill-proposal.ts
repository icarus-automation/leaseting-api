import { BillType } from '@prisma/client';
import { z } from 'zod';

import { MAX_PESO_AMOUNT } from '../../../common/constants/peso.const';
import { formatPeso } from '../../../core/email/email-format';
import type { AuditActor } from '../../audit-events/audit-events.service';
import type { BillCreatedHook, BillListItem, BillsService } from '../../bills/bills.service';

/** The longest bill note, as on the Bills page. */
export const BILL_NOTES_MAX = 2000;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Every bill type staff may raise by hand. A parking pass bill only comes from its pass. */
export const manualBillTypeSchema = z.enum(BillType).exclude([BillType.PARKING_PASS]);
export type ManualBillType = z.infer<typeof manualBillTypeSchema>;

/** "2027-01-05", and a day the calendar has. */
export function isCalendarDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** At most two decimal places, allowing for how a float holds centavos. */
export function hasCentavosOnly(amount: number): boolean {
  return Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;
}

export const billAmountSchema = z
  .number()
  .positive()
  .max(MAX_PESO_AMOUNT)
  .refine(hasCentavosOnly, 'Use at most two decimal places.');

export const billDueDateSchema = z.string().refine(isCalendarDay, 'Use a real date written as yyyy-mm-dd.');

const recordId = z.string().min(1);

/** What every proposed bill states, whatever it is billed under. Names are as the card shows them. */
const billFields = {
  type: manualBillTypeSchema,
  /** The bill's name: its charge item's, else its type's label. */
  label: z.string().min(1),
  amount: billAmountSchema,
  dueDate: billDueDateSchema,
  notes: z.string().max(BILL_NOTES_MAX).nullable(),
  tenant: z.object({ id: recordId, name: z.string() }),
  unit: z.object({ id: recordId, unitNo: z.string() }),
  property: z.object({ id: recordId, name: z.string() }),
};

/**
 * A CREATE_BILL proposal's payload. `kind` picks the BillsService call that
 * confirming makes: a lease bill, a refundable deposit on a lease, or a bill to
 * a unit owner. Every id was looked up on the server, never written by the model.
 */
export const billProposalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('LEASE'), leaseId: recordId, chargeItemId: recordId.nullable(), ...billFields }),
  z.object({ kind: z.literal('DEPOSIT'), leaseId: recordId, chargeItemId: recordId, ...billFields }),
  z.object({ kind: z.literal('OWNERSHIP'), ownershipId: recordId, chargeItemId: recordId.nullable(), ...billFields }),
]);

export type BillProposal = z.infer<typeof billProposalSchema>;
export type BillProposalKind = BillProposal['kind'];

/** A proposed bill as the client's card shows it: one flat shape whatever its kind. */
export interface BillProposalCard {
  kind: BillProposalKind;
  /** Set for LEASE and DEPOSIT. */
  leaseId: string | null;
  /** Set for OWNERSHIP. */
  ownershipId: string | null;
  chargeItemId: string | null;
  type: ManualBillType;
  label: string;
  /** Pesos as a two-decimal string, like every amount the API returns: "18000.00". */
  amount: string;
  /** yyyy-mm-dd. */
  dueDate: string;
  notes: string | null;
  tenant: { id: string; name: string };
  unit: { id: string; unitNo: string };
  property: { id: string; name: string };
}

export function toBillProposalCard(proposal: BillProposal): BillProposalCard {
  const { kind, chargeItemId, type, label, amount, dueDate, notes, tenant, unit, property } = proposal;
  return {
    kind,
    leaseId: proposal.kind === 'OWNERSHIP' ? null : proposal.leaseId,
    ownershipId: proposal.kind === 'OWNERSHIP' ? proposal.ownershipId : null,
    chargeItemId,
    type,
    label,
    amount: amount.toFixed(2),
    dueDate,
    notes,
    tenant,
    unit,
    property,
  };
}

/** "Rent, ₱18,000.00, due 2027-01-05, for Maria Santos, unit 4B at Mabini Residences". */
export function billProposalLine(bill: BillProposal | BillProposalCard): string {
  const label = bill.kind === 'DEPOSIT' ? `${bill.label} (refundable deposit)` : bill.label;
  const who = bill.kind === 'OWNERSHIP' ? `${bill.tenant.name} (unit owner)` : bill.tenant.name;
  return (
    `${label}, ${formatPeso(bill.amount)}, due ${bill.dueDate}, for ${who}, ` +
    `unit ${bill.unit.unitNo} at ${bill.property.name}`
  );
}

export type ProposedBillCreator = Pick<BillsService, 'createBill' | 'createDepositBill' | 'createOwnershipBill'>;

/**
 * Creates the proposed bill through the same BillsService call the Bills page
 * makes, as `actor`, so its rules, numbering and audit event are the same.
 * `onCreated` runs in the bill's own transaction.
 */
export function createProposedBill(
  bills: ProposedBillCreator,
  proposal: BillProposal,
  actor: AuditActor,
  onCreated: BillCreatedHook,
): Promise<BillListItem> {
  const notes = proposal.notes ?? undefined;
  const { amount, dueDate } = proposal;
  switch (proposal.kind) {
    case 'LEASE':
      return bills.createBill(
        proposal.leaseId,
        { type: proposal.type, chargeItemId: proposal.chargeItemId ?? undefined, amount, dueDate, notes },
        actor,
        onCreated,
      );
    case 'DEPOSIT':
      return bills.createDepositBill(
        proposal.leaseId,
        { chargeItemId: proposal.chargeItemId, amount, dueDate, notes },
        actor,
        onCreated,
      );
    case 'OWNERSHIP':
      return bills.createOwnershipBill(
        proposal.ownershipId,
        { type: proposal.type, chargeItemId: proposal.chargeItemId ?? undefined, amount, dueDate, notes },
        actor,
        onCreated,
      );
  }
}

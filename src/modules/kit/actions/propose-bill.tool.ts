import { KitActionType } from '@prisma/client';
import { tool } from 'ai';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { residentLines } from '../residents/resident-label.util';
import type { KitToolContext, KitToolLog } from '../chat/kit-tools';
import {
  BILL_NOTES_MAX,
  type BillProposal,
  billAmountSchema,
  billDueDateSchema,
  billProposalLine,
  manualBillTypeSchema,
} from './bill-proposal';
import type { BillDraftField, BillDraftOutcome, BillingSourceOption, KitBillDraftService } from './bill-draft.service';
import { BILLS_MANAGE_DENIED, type KitActionProposalResponse, findByRef, proposalRef } from './kit-action-proposal';

/** The most bills one turn may propose. More waits for the next message. */
export const MAX_PROPOSALS_PER_TURN = 5;

const NAME_MAX = 120;
const UNIT_MAX = 40;
const REF_MAX = 8;

const FIELD_WORDS: Record<BillDraftField, string> = {
  tenant: 'who is billed (a tenant or unit owner, or their unit)',
  charge: 'what the bill is for',
  amount: 'the amount',
  dueDate: 'the due date',
};

export const proposeBillInput = z.object({
  tenant: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe('Who is billed: the tenant or unit owner, exactly as the user wrote the name. Leave it out for a tenant picked with @.'),
  unit: z
    .string()
    .trim()
    .min(1)
    .max(UNIT_MAX)
    .optional()
    .describe('The unit number as the user wrote it, like 4B. Use it alone when the user named only the unit.'),
  property: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe('The property the unit is in, when the user named it.'),
  charge: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe(
      'What the bill is for, as the user wrote it: a charge like "Key Replacement" or "Security Deposit", or a kind of bill like rent or water.',
    ),
  type: manualBillTypeSchema
    .optional()
    .describe('The bill type, only when the user clearly named one and gave no charge name.'),
  amount: billAmountSchema.optional().describe('The amount in pesos, exactly as the user gave it. Never work one out yourself.'),
  dueDate: billDueDateSchema
    .optional()
    .describe('The due date as yyyy-mm-dd. Turn "the 5th" or "next Friday" into a date from today. Never pick one the user did not give.'),
  notes: z.string().trim().max(BILL_NOTES_MAX).optional().describe('A note for the bill, only when the user gave one.'),
  replaces: z
    .string()
    .trim()
    .min(1)
    .max(REF_MAX)
    .optional()
    .describe('The ref of the open proposal this one corrects, like P1, from OPEN BILL PROPOSALS. Leave it out for a new bill.'),
});

export type ProposeBillInput = z.infer<typeof proposeBillInput>;

const DESCRIPTION = [
  'Prepares a manual bill for the user to confirm: rent, utilities, dues, a charge such as Key Replacement,',
  'or a refundable deposit such as a Security Deposit, for a tenant on their lease or a unit owner. It never',
  'creates the bill. It puts a card under your reply, and the bill is created only when the user confirms it.',
  'Use it when the user asks you to bill, charge or add a bill. Pass only what the user said: it tells you',
  'what is missing or unclear, so you can ask.',
].join(' ');

export interface ProposeBillServices {
  bills: Pick<KitBillDraftService, 'draftBill'>;
}

/**
 * Kit's one write tool, and it writes nothing: it drafts a bill within the
 * asker's permission and property limits and stages it on `log`. The reply
 * saves it as a PENDING proposal for the user to confirm or cancel.
 */
export function proposeBillTool(services: ProposeBillServices, context: KitToolContext, log: KitToolLog) {
  const open = context.openProposals ?? [];
  return tool({
    description: DESCRIPTION,
    inputSchema: proposeBillInput,
    execute: async ({ replaces, ...input }: ProposeBillInput) => {
      log.calls.push('propose_bill');
      if (log.proposals.length >= MAX_PROPOSALS_PER_TURN) {
        return `You proposed ${MAX_PROPOSALS_PER_TURN} bills this turn, the most one reply holds. Tell the user to confirm these, then ask for the rest.`;
      }
      const replaced = replaces ? findByRef(open, replaces) : null;
      if (replaces && !replaced) return unknownRefText(replaces, open);

      const outcome = await services.bills.draftBill(
        {
          propertyScope: context.propertyScope,
          permissions: context.permissions,
          residents: context.residents,
          recentResidentIds: context.recentResidentIds,
        },
        input,
      );
      if (outcome.kind === 'unavailable') {
        log.failure = { dataset: 'Bills' };
        return 'These records could not be loaded just now.';
      }
      if (outcome.kind !== 'proposal') return draftText(outcome);

      if (log.proposals.some((staged) => isDeepStrictEqual(staged.payload, outcome.proposal))) {
        return 'You already proposed exactly this bill in this reply. Do not propose it again.';
      }
      log.proposals.push({ type: KitActionType.CREATE_BILL, payload: outcome.proposal, replacesId: replaced?.id ?? null });
      return proposedText(outcome.proposal, replaces && replaced ? replaces.toUpperCase() : null);
    },
  });
}

/** What the model reads back when no bill was proposed: the question to ask, or the reason. */
export function draftText(outcome: Exclude<BillDraftOutcome, { kind: 'proposal' | 'unavailable' }>): string {
  switch (outcome.kind) {
    case 'forbidden':
      return `The user may not create bills, so nothing was proposed. Tell them exactly this: "${BILLS_MANAGE_DENIED}"`;
    case 'missing':
      return (
        `Nothing was proposed yet. Ask the user for ${joinWords(outcome.fields.map((field) => FIELD_WORDS[field]))} ` +
        'in one short question. Do not guess them, and do not say a bill was prepared.'
      );
    case 'property':
      return outcome.match.kind === 'ambiguous'
        ? `Several of their properties match "${outcome.match.search}": ${outcome.match.candidates.map((property) => property.name).join('; ')}. Ask which one they mean.`
        : `None of their properties matches "${outcome.match.search}". Ask which property they mean.`;
    case 'no_tenant':
      return `No tenant or unit owner matches "${outcome.search}" in their properties. Say so and ask them to check the name. Do not guess at another person.`;
    case 'ambiguous_tenant':
      return [
        `More than one person matches "${outcome.search}":`,
        residentLines(outcome.candidates),
        'Ask which one they mean, naming these options with their units. Do not pick one.',
      ].join('\n');
    case 'no_source':
      return (
        `${outcome.who} has no current or upcoming lease, and owns no unit, in their properties. Say so. A bill for a ` +
        "past lease is added from that lease's page in Leases."
      );
    case 'ambiguous_source':
      return [
        `${outcome.who} can be billed in more than one place:`,
        ...outcome.options.map(sourceLine),
        'Ask which one this bill is for, naming these options.',
      ].join('\n');
    case 'no_charge': {
      const known = outcome.known.length > 0 ? ` Their charges include: ${outcome.known.join('; ')}.` : '';
      return `No charge or bill type matches "${outcome.search}".${known} Ask what the bill is for.`;
    }
    case 'ambiguous_charge':
      return `Several charges match "${outcome.search}": ${outcome.candidates.join('; ')}. Ask which one they mean.`;
    case 'refused':
      return `This bill can't be proposed. Tell the user why, in these words: "${outcome.reason}"`;
  }
}

function proposedText(proposal: BillProposal, replacedRef: string | null): string {
  return [
    `Proposed: ${billProposalLine(proposal)}.`,
    replacedRef ? `It replaces ${replacedRef}, which is now cancelled.` : null,
    'The user sees it as a card under your reply and confirms or cancels it there. Nothing is billed until they',
    'confirm. Say in one or two sentences what you prepared and that it is ready for them to confirm. Never say',
    'the bill was created, added or sent.',
  ]
    .filter((line) => line !== null)
    .join(' ');
}

function unknownRefText(ref: string, open: readonly KitActionProposalResponse[]): string {
  if (open.length === 0) {
    return `There is no open proposal ${ref} to replace. Propose the bill without replaces.`;
  }
  return `There is no open proposal ${ref}. The open ones are ${open.map((_, index) => proposalRef(index)).join(', ')}. Use one of those, or leave replaces out.`;
}

function sourceLine(option: BillingSourceOption): string {
  const what = option.kind === 'lease' ? `lease from ${option.startDate.toISOString().slice(0, 10)}` : 'unit owner';
  return `- Unit ${option.unit.unitNo} at ${option.property.name} (${what})`;
}

function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

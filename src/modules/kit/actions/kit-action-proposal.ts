import { KitActionStatus, KitActionType, Prisma } from '@prisma/client';

import type { Permission } from '../../../core/auth/permissions';
import { type BillProposal, type BillProposalCard, billProposalSchema, toBillProposalCard } from './bill-proposal';

/**
 * The permission each action needs, to be proposed, confirmed or cancelled: the
 * one its own page needs, so Kit never proposes what the user cannot do by hand.
 */
export const ACTION_PERMISSIONS: Record<KitActionType, Permission> = {
  [KitActionType.CREATE_BILL]: 'bills:manage',
};

export const BILLS_MANAGE_DENIED =
  "You don't have permission to create bills. An owner or admin can give you the Manage bills permission.";

/** What a user without an action's permission is told. */
export const ACTION_DENIED: Record<KitActionType, string> = {
  [KitActionType.CREATE_BILL]: BILLS_MANAGE_DENIED,
};

export function mayRunAction(type: KitActionType, permissions: readonly Permission[] | undefined): boolean {
  return permissions?.includes(ACTION_PERMISSIONS[type]) ?? false;
}

/** The open proposals Kit reads back each turn, oldest first. */
export const OPEN_PROPOSALS_LIMIT = 10;

export const PROPOSAL_SELECT = {
  id: true,
  type: true,
  status: true,
  payload: true,
  billId: true,
  createdAt: true,
  confirmedAt: true,
  cancelledAt: true,
} as const satisfies Prisma.KitActionProposalSelect;

export type StoredProposal = Prisma.KitActionProposalGetPayload<{ select: typeof PROPOSAL_SELECT }>;

/** A proposal's card for the client, with where it stands. */
export interface KitActionProposalResponse {
  id: string;
  type: KitActionType;
  status: KitActionStatus;
  /** The bill confirming creates, for CREATE_BILL. */
  bill: BillProposalCard;
  /** The bill confirming created. Null until the proposal is CONFIRMED. */
  billId: string | null;
  createdAt: Date;
  confirmedAt: Date | null;
  cancelledAt: Date | null;
}

/** A proposal Kit made during a turn. It is saved with the reply whose card shows it. */
export interface StagedProposal {
  type: KitActionType;
  payload: BillProposal;
  /** The open proposal this one corrects. It is cancelled when this one is saved. */
  replacesId: string | null;
}

/** Where a turn's proposals are saved: the reply that carries them, and who asked. */
export interface ProposalTarget {
  organizationId: string;
  conversationId: string;
  messageId: string;
  requestedById: string;
}

export function parseBillProposal(payload: Prisma.JsonValue): BillProposal | null {
  const parsed = billProposalSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** A saved proposal for the client, or null when its payload no longer reads as its type's. */
export function toProposalResponse(stored: StoredProposal): KitActionProposalResponse | null {
  const proposal = parseBillProposal(stored.payload);
  if (!proposal) return null;
  const { payload: _payload, ...rest } = stored;
  return { ...rest, bill: toBillProposalCard(proposal) };
}

/** A message's saved proposals for the client, checked on the way out like its sources. */
export function readProposals(stored: readonly StoredProposal[] | undefined): KitActionProposalResponse[] {
  return (stored ?? [])
    .map(toProposalResponse)
    .filter((proposal): proposal is KitActionProposalResponse => proposal !== null);
}

/** "P1", "P2": how Kit names the conversation's open proposals, in the order it reads them. */
export function proposalRef(index: number): string {
  return `P${index + 1}`;
}

/** The open proposal a ref like "P2" names, or null when there is none. */
export function findByRef<T>(open: readonly T[], ref: string): T | null {
  const match = /^p?(\d{1,3})$/i.exec(ref.trim());
  if (!match) return null;
  return open[Number(match[1]) - 1] ?? null;
}

/**
 * Saves a reply's proposals in its transaction, cancelling each open one a
 * proposal corrects. A replaced proposal settled meanwhile is left as it is.
 * Each is a millisecond apart, so they reload in the order Kit made them.
 */
export async function saveStagedProposals(
  tx: Prisma.TransactionClient,
  target: ProposalTarget,
  staged: readonly StagedProposal[],
): Promise<StoredProposal[]> {
  if (staged.length === 0) return [];
  const now = Date.now();
  const replacedIds = staged.flatMap((proposal) => (proposal.replacesId ? [proposal.replacesId] : []));
  if (replacedIds.length > 0) {
    await tx.kitActionProposal.updateMany({
      where: { id: { in: replacedIds }, conversationId: target.conversationId, status: KitActionStatus.PENDING },
      data: { status: KitActionStatus.CANCELLED, cancelledAt: new Date(now) },
    });
  }
  return tx.kitActionProposal.createManyAndReturn({
    data: staged.map((proposal, index) => ({
      ...target,
      type: proposal.type,
      payload: proposal.payload,
      createdAt: new Date(now + index),
    })),
    select: PROPOSAL_SELECT,
  });
}

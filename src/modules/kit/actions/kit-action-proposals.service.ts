import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { KitActionStatus, Prisma } from '@prisma/client';

import type { Permission } from '../../../core/auth/permissions';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { AuditActor } from '../../audit-events/audit-events.service';
import { BillsService } from '../../bills/bills.service';
import { type BillProposal, createProposedBill } from './bill-proposal';
import {
  ACTION_DENIED,
  type KitActionProposalResponse,
  PROPOSAL_SELECT,
  type StoredProposal,
  mayRunAction,
  parseBillProposal,
  toProposalResponse,
} from './kit-action-proposal';

export const PROPOSAL_NOT_FOUND = 'Proposal not found';
export const CANCELLED_PROPOSAL_REFUSAL =
  "This proposal was cancelled, so it can't be confirmed. Ask Kit to prepare the bill again.";
export const CONFIRMED_PROPOSAL_REFUSAL =
  'This bill was already created, so its proposal can no longer be cancelled. To undo it, cancel the bill in Bills.';
export const UNREADABLE_PROPOSAL_REFUSAL =
  "This proposal can't be used anymore. Ask Kit to prepare the bill again.";

/** The signed-in user settling a proposal: who the audit log names, and what they may do. */
export interface KitProposalActor extends AuditActor {
  permissions: readonly Permission[];
}

/** Thrown inside the bill's transaction when the proposal was settled first, so the bill rolls back. */
class ProposalSettledError extends Error {}

/**
 * Confirms and cancels Kit's proposals. Only the user whose conversation
 * holds a proposal can see or settle it, and only with the permission its
 * action needs. Each proposal is settled once: confirming creates its bill in
 * the transaction that marks it CONFIRMED, so a repeated or concurrent confirm
 * can never create a second bill.
 */
@Injectable()
export class KitActionProposalsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly bills: BillsService,
  ) {}

  /**
   * Creates the proposed bill as `actor`, exactly as the Bills page does.
   * Confirming a CONFIRMED proposal returns it unchanged. A refusal from
   * BillsService leaves the proposal PENDING.
   */
  async confirmActionProposal(id: string, actor: KitProposalActor): Promise<KitActionProposalResponse> {
    const { stored, bill } = await this.findOwnProposal(id, actor);
    if (stored.status === KitActionStatus.CONFIRMED) return respond(stored);
    if (stored.status === KitActionStatus.CANCELLED) throw new ConflictException(CANCELLED_PROPOSAL_REFUSAL);

    try {
      await createProposedBill(this.bills, bill, toAuditActor(actor), (tx, created) =>
        this.markConfirmed(tx, id, created.id),
      );
    } catch (error) {
      if (!(error instanceof ProposalSettledError)) throw error;
      // Another request settled it between the read and the bill: its outcome stands.
      const settled = await this.findOwnProposal(id, actor);
      if (settled.stored.status === KitActionStatus.CONFIRMED) return respond(settled.stored);
      throw new ConflictException(CANCELLED_PROPOSAL_REFUSAL);
    }
    return respond((await this.findOwnProposal(id, actor)).stored);
  }

  /** Cancels a PENDING proposal. Cancelling a CANCELLED one returns it unchanged. */
  async cancelActionProposal(id: string, actor: KitProposalActor): Promise<KitActionProposalResponse> {
    const { stored } = await this.findOwnProposal(id, actor);
    if (stored.status === KitActionStatus.CANCELLED) return respond(stored);
    if (stored.status === KitActionStatus.CONFIRMED) throw new ConflictException(CONFIRMED_PROPOSAL_REFUSAL);

    await this.tenantPrisma.client.kitActionProposal.updateMany({
      where: { id, status: KitActionStatus.PENDING },
      data: { status: KitActionStatus.CANCELLED, cancelledAt: new Date() },
    });
    const settled = await this.findOwnProposal(id, actor);
    // A confirm that landed first wins: the bill exists, so the proposal stays confirmed.
    if (settled.stored.status === KitActionStatus.CONFIRMED) throw new ConflictException(CONFIRMED_PROPOSAL_REFUSAL);
    return respond(settled.stored);
  }

  /**
   * The proposal, when it sits in one of the actor's own conversations in the
   * active organization (404 otherwise), and the actor holds its action's
   * permission (403 otherwise).
   */
  private async findOwnProposal(
    id: string,
    actor: KitProposalActor,
  ): Promise<{ stored: StoredProposal; bill: BillProposal }> {
    const stored = await this.tenantPrisma.client.kitActionProposal.findFirst({
      where: { id, organizationId: this.tenantPrisma.organizationId, conversation: { userId: actor.id } },
      select: PROPOSAL_SELECT,
    });
    if (!stored) throw new NotFoundException(PROPOSAL_NOT_FOUND);
    if (!mayRunAction(stored.type, actor.permissions)) throw new ForbiddenException(ACTION_DENIED[stored.type]);
    const bill = parseBillProposal(stored.payload);
    if (!bill) throw new ConflictException(UNREADABLE_PROPOSAL_REFUSAL);
    return { stored, bill };
  }

  /**
   * Marks the proposal CONFIRMED with its bill, in the bill's transaction. The
   * row lock this update takes makes a concurrent confirm wait, then find the
   * proposal no longer PENDING and roll its own bill back.
   */
  private async markConfirmed(tx: Prisma.TransactionClient, id: string, billId: string): Promise<void> {
    const { count } = await tx.kitActionProposal.updateMany({
      where: { id, status: KitActionStatus.PENDING },
      data: { status: KitActionStatus.CONFIRMED, confirmedAt: new Date(), billId },
    });
    if (count !== 1) throw new ProposalSettledError();
  }
}

function respond(stored: StoredProposal): KitActionProposalResponse {
  const response = toProposalResponse(stored);
  if (!response) throw new ConflictException(UNREADABLE_PROPOSAL_REFUSAL);
  return response;
}

function toAuditActor({ id, name, email }: KitProposalActor): AuditActor {
  return { id, name, email };
}

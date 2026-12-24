import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  AuditAction,
  BillType,
  ChargeFrequency,
  ChargeItemSystemKey,
  KitActionStatus,
  KitActionType,
  KitChatRole,
  PropertyMode,
} from '@prisma/client';

import type { AiService } from '../../src/core/ai/ai.service';
import type { Permission } from '../../src/core/auth/permissions';
import { PropertyScope } from '../../src/core/auth/property-scope';
import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { BillsService } from '../../src/modules/bills/bills.service';
import { type BillDraftInput, KitBillDraftService } from '../../src/modules/kit/actions/bill-draft.service';
import {
  type KitActionProposalResponse,
  saveStagedProposals,
} from '../../src/modules/kit/actions/kit-action-proposal';
import { KitActionProposalsService, type KitProposalActor } from '../../src/modules/kit/actions/kit-action-proposals.service';
import type { KitStreamDone, KitStreamEvent } from '../../src/modules/kit/chat/kit-chat-stream';
import { KitChatService } from '../../src/modules/kit/chat/kit-chat.service';
import type { KitDataService } from '../../src/modules/kit/data/kit-data.service';
import type { KitDocsService } from '../../src/modules/kit/docs/kit-docs.service';
import type { KitDocumentService } from '../../src/modules/kit/documents/kit-document.service';
import type { KitResidentsService } from '../../src/modules/kit/residents/kit-residents.service';

// pdfmake's fonts load as ES modules, which Jest cannot require; nothing here renders a PDF.
jest.mock('../../src/modules/kit/documents/pdf-renderer.util', () => ({ renderPdf: jest.fn() }));

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const MANAGE: Permission[] = ['kit:use', 'bills:manage', 'bills:view'];

interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
}

/** A model that makes these tool calls, then writes `reply`. */
function modelThat(calls: ToolCall[], reply: string): AiService {
  return {
    streamToolLoop: async (
      request: { tools: Record<string, { execute: (input: unknown, options: unknown) => Promise<string> }> },
      onDelta: (text: string) => void,
    ) => {
      for (const call of calls) await request.tools[call.tool].execute(call.input, { toolCallId: call.tool, messages: [] });
      onDelta(reply);
      return { text: reply, stoppedEarly: false };
    },
  } as unknown as AiService;
}

/**
 * Kit's bill proposals against a real Postgres, connected as a NOBYPASSRLS
 * role so tenant isolation is the database's own. Confirming must create one
 * bill however many confirms race, through BillsService, audited as the user.
 */
describe('Kit action proposals (Postgres)', () => {
  const prisma = new PrismaService();
  const ids = { org: '', otherOrg: '', lease: '', ownership: '', maria: '', jose: '' };
  const users = { ada: { id: '', name: 'Ada Admin', email: '' }, ben: { id: '', name: 'Ben Member', email: '' }, cy: { id: '', name: 'Cy Outside', email: '' } };

  const tenantOf = (organizationId: string) =>
    new TenantPrismaService({ session: { session: { activeOrganizationId: organizationId } } } as never, prisma);
  const scope = {
    resolve: () => Promise.resolve(PropertyScope.ALL),
    assertProperty: () => Promise.resolve(),
  } as unknown as PropertyScopeService;

  function servicesFor(organizationId: string) {
    const tenant = tenantOf(organizationId);
    const bills = new BillsService(tenant, {} as R2StorageService, scope, prisma, new AuditEventsService(tenant));
    return { tenant, drafts: new KitBillDraftService(tenant), proposals: new KitActionProposalsService(tenant, bills) };
  }

  function chatFor(organizationId: string, ai: AiService): KitChatService {
    const tenant = tenantOf(organizationId);
    const residents = {
      prepareAsk: (content: string) => Promise.resolve({ content, text: content, residents: [] }),
    } as unknown as KitResidentsService;
    return new KitChatService(
      tenant,
      prisma,
      ai,
      {} as KitDocumentService,
      {} as KitDataService,
      scope,
      residents,
      {} as KitDocsService,
      new KitBillDraftService(tenant),
    );
  }

  const actor = (user: { id: string; name: string; email: string }, permissions = MANAGE): KitProposalActor => ({
    ...user,
    permissions,
  });

  /** Kit drafts the bill with its real lookups, and the proposal is saved on a reply in Ada's conversation. */
  async function propose(input: BillDraftInput): Promise<KitActionProposalResponse> {
    const { drafts } = servicesFor(ids.org);
    const outcome = await drafts.draftBill({ propertyScope: PropertyScope.ALL, permissions: MANAGE, residents: [], recentResidentIds: [] }, input);
    if (outcome.kind !== 'proposal') throw new Error(`expected a proposal, got ${outcome.kind}`);
    const saved = await runInTenantTransaction(prisma, ids.org, async (tx) => {
      const conversation = await tx.kitConversation.create({ data: { organizationId: ids.org, userId: users.ada.id, title: 'Bills' } });
      const message = await tx.kitMessage.create({
        data: { organizationId: ids.org, conversationId: conversation.id, role: KitChatRole.ASSISTANT, content: 'Ready to confirm.' },
      });
      return saveStagedProposals(
        tx,
        { organizationId: ids.org, conversationId: conversation.id, messageId: message.id, requestedById: users.ada.id },
        [{ type: KitActionType.CREATE_BILL, payload: outcome.proposal, replacesId: null }],
      );
    });
    return { id: saved[0].id } as KitActionProposalResponse;
  }

  const billsOf = (billId: string | null) =>
    runInTenantTransaction(prisma, ids.org, (tx) => tx.bill.findMany({ where: billId ? { id: billId } : { id: 'none' } }));
  const billCountFor = (leaseId: string, notes: string) =>
    runInTenantTransaction(prisma, ids.org, (tx) => tx.bill.count({ where: { leaseId, notes } }));

  beforeAll(async () => {
    const [organization, other] = await Promise.all([
      prisma.organization.create({ data: { name: 'Kit proposals', slug: `kit-proposals-${randomUUID()}` } }),
      prisma.organization.create({ data: { name: 'Elsewhere', slug: `kit-elsewhere-${randomUUID()}` } }),
    ]);
    ids.org = organization.id;
    ids.otherOrg = other.id;
    for (const key of ['ada', 'ben', 'cy'] as const) {
      const email = `kit-${key}-${randomUUID()}@example.test`;
      const user = await prisma.user.create({ data: { name: users[key].name, email } });
      users[key] = { id: user.id, name: user.name, email };
    }

    await runInTenantTransaction(prisma, ids.org, async (tx) => {
      const organizationId = ids.org;
      const propertyType = await tx.propertyType.create({ data: { organizationId, name: 'Building' } });
      const property = await tx.property.create({
        data: { organizationId, name: 'Mabini Residences', addressLine: '1 Mabini St.', city: 'Manila', mode: PropertyMode.RENTAL, propertyTypeId: propertyType.id },
      });
      const floor = await tx.floor.create({ data: { organizationId, propertyId: property.id, level: 4 } });
      const unit4b = await tx.unit.create({ data: { organizationId, propertyId: property.id, floorId: floor.id, unitNo: '4B' } });
      const unit7c = await tx.unit.create({ data: { organizationId, propertyId: property.id, floorId: floor.id, unitNo: '7C' } });
      const maria = await tx.resident.create({ data: { organizationId, firstName: 'Maria', lastName: 'Santos', contactNo: '09170000000' } });
      const jose = await tx.resident.create({ data: { organizationId, firstName: 'Jose', lastName: 'Cruz', contactNo: '09170000001' } });
      ids.maria = maria.id;
      ids.jose = jose.id;
      ids.lease = (
        await tx.lease.create({
          data: { organizationId, unitId: unit4b.id, residentId: maria.id, startDate: day('2026-01-01'), endDate: day('2099-12-31'), monthlyRent: 18000, dueDay: 5 },
        })
      ).id;
      ids.ownership = (
        await tx.unitOwnership.create({ data: { organizationId, unitId: unit7c.id, residentId: jose.id, startDate: day('2025-06-01') } })
      ).id;
      await tx.chargeItem.createMany({
        data: [
          { organizationId, name: 'Security Deposit', billType: BillType.OTHER, frequency: ChargeFrequency.ONE_TIME, systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT, isDeposit: true },
          { organizationId, name: 'Key Replacement', billType: BillType.OTHER, frequency: ChargeFrequency.ONE_TIME },
        ],
      });
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('proposes a bill in chat without billing anything, and done and the reloaded conversation carry it', async () => {
    const input = { tenant: 'Maria Santos', charge: 'rent', amount: 18000, dueDate: '2027-01-05', notes: 'chat-proposal' };
    const chat = chatFor(ids.org, modelThat([{ tool: 'propose_bill', input }], 'The rent bill is ready for you to confirm.'));
    const events: KitStreamEvent[] = [];

    await chat.startConversationStream({ ...users.ada, permissions: MANAGE }, { content: 'Bill Maria rent' }, (event) => events.push(event));

    const done = events.find((event) => event.event === 'done')?.data as KitStreamDone;
    const [proposal] = done.conversation?.messages.at(-1)?.actionProposals ?? [];
    expect(proposal).toMatchObject({
      type: KitActionType.CREATE_BILL,
      status: KitActionStatus.PENDING,
      billId: null,
      bill: { kind: 'LEASE', leaseId: ids.lease, type: BillType.RENT, label: 'Rent', amount: '18000.00', dueDate: '2027-01-05', unit: { unitNo: '4B' } },
    });
    expect(await billCountFor(ids.lease, 'chat-proposal')).toBe(0);

    const reloaded = await chat.getConversation(done.conversation?.id ?? '', users.ada.id);
    expect(reloaded.messages.at(-1)?.actionProposals).toEqual([expect.objectContaining({ id: proposal.id, status: KitActionStatus.PENDING })]);

    const { proposals } = servicesFor(ids.org);
    const confirmed = await proposals.confirmActionProposal(proposal.id, actor(users.ada));
    const afterConfirm = await chat.getConversation(done.conversation?.id ?? '', users.ada.id);
    expect(afterConfirm.messages.at(-1)?.actionProposals).toEqual([
      expect.objectContaining({ id: proposal.id, status: KitActionStatus.CONFIRMED, billId: confirmed.billId }),
    ]);
  });

  it('confirms through BillsService as the confirming user: one bill, its audit event, and the link back', async () => {
    const { proposals, tenant } = servicesFor(ids.org);
    const { id } = await propose({ tenant: 'Maria Santos', charge: 'Key Replacement', amount: 350, dueDate: '2027-01-10', notes: 'audited' });

    const confirmed = await proposals.confirmActionProposal(id, actor(users.ada));

    expect(confirmed).toMatchObject({
      status: KitActionStatus.CONFIRMED,
      billId: expect.any(String) as string,
      confirmedAt: expect.any(Date) as Date,
    });
    const [bill] = await billsOf(confirmed.billId);
    expect(bill).toMatchObject({ leaseId: ids.lease, residentId: ids.maria, type: BillType.OTHER, chargeName: 'Key Replacement', notes: 'audited' });
    expect(bill.amount.toFixed(2)).toBe('350.00');
    const event = await tenant.client.auditEvent.findFirstOrThrow({ where: { targetId: bill.id, action: AuditAction.BILL_CREATED } });
    expect(event).toMatchObject({ actorUserId: users.ada.id, actorName: 'Ada Admin', actorEmail: users.ada.email });
    expect(event.after).toMatchObject({ label: 'Key Replacement', dueDate: '2027-01-10', status: 'Unpaid' });
  });

  it('creates one bill however many confirms race or repeat', async () => {
    const { proposals } = servicesFor(ids.org);
    const { id } = await propose({ tenant: 'Maria Santos', type: 'INTERNET', amount: 1299, dueDate: '2027-01-20', notes: 'raced' });

    const results = await Promise.allSettled(Array.from({ length: 6 }, () => proposals.confirmActionProposal(id, actor(users.ada))));
    const again = await proposals.confirmActionProposal(id, actor(users.ada));

    const billIds = results.map((result) => (result.status === 'fulfilled' ? result.value.billId : `rejected: ${String(result.reason)}`));
    expect(new Set(billIds)).toEqual(new Set([again.billId]));
    expect(await billCountFor(ids.lease, 'raced')).toBe(1);
  });

  it('confirms a refundable deposit on the lease and a bill to a unit owner', async () => {
    const { proposals } = servicesFor(ids.org);
    const deposit = await propose({ tenant: 'Maria Santos', charge: 'Security Deposit', amount: 36000, dueDate: '2027-01-05' });
    const dues = await propose({ tenant: 'Jose Cruz', type: 'ASSOCIATION_DUES', amount: 2500, dueDate: '2027-01-15' });

    const [depositBill] = await billsOf((await proposals.confirmActionProposal(deposit.id, actor(users.ada))).billId);
    const [duesBill] = await billsOf((await proposals.confirmActionProposal(dues.id, actor(users.ada))).billId);

    expect(depositBill).toMatchObject({ leaseId: ids.lease, isDeposit: true, chargeName: 'Security Deposit', type: BillType.OTHER });
    expect(duesBill).toMatchObject({ ownershipId: ids.ownership, leaseId: null, residentId: ids.jose, type: BillType.ASSOCIATION_DUES });
  });

  it('cancels a pending proposal, which then cannot be confirmed, and refuses to cancel a confirmed one', async () => {
    const { proposals } = servicesFor(ids.org);
    const cancelledOne = await propose({ tenant: 'Maria Santos', charge: 'rent', amount: 18000, dueDate: '2027-02-05', notes: 'cancelled' });
    const confirmedOne = await propose({ tenant: 'Maria Santos', charge: 'rent', amount: 18000, dueDate: '2027-03-05', notes: 'kept' });

    const cancelled = await proposals.cancelActionProposal(cancelledOne.id, actor(users.ada));
    const cancelledAgain = await proposals.cancelActionProposal(cancelledOne.id, actor(users.ada));
    await proposals.confirmActionProposal(confirmedOne.id, actor(users.ada));

    expect(cancelled).toMatchObject({ status: KitActionStatus.CANCELLED, cancelledAt: expect.any(Date) as Date, billId: null });
    expect(cancelledAgain.status).toBe(KitActionStatus.CANCELLED);
    await expect(proposals.confirmActionProposal(cancelledOne.id, actor(users.ada))).rejects.toThrow(ConflictException);
    await expect(proposals.cancelActionProposal(confirmedOne.id, actor(users.ada))).rejects.toThrow(ConflictException);
    expect(await billCountFor(ids.lease, 'cancelled')).toBe(0);
  });

  it('keeps proposals to their own user and organization, and to users who may create bills', async () => {
    const { id } = await propose({ tenant: 'Maria Santos', charge: 'rent', amount: 18000, dueDate: '2027-04-05', notes: 'isolated' });
    const sameOrg = servicesFor(ids.org).proposals;
    const otherOrg = servicesFor(ids.otherOrg).proposals;

    await expect(sameOrg.confirmActionProposal(id, actor(users.ben))).rejects.toThrow(NotFoundException);
    await expect(sameOrg.cancelActionProposal(id, actor(users.ben))).rejects.toThrow(NotFoundException);
    await expect(otherOrg.confirmActionProposal(id, actor(users.cy))).rejects.toThrow(NotFoundException);
    await expect(otherOrg.cancelActionProposal(id, actor(users.cy))).rejects.toThrow(NotFoundException);
    await expect(sameOrg.confirmActionProposal(id, actor(users.ada, ['kit:use', 'bills:view']))).rejects.toThrow(ForbiddenException);
    // RLS hides it from the other organization even when the id is asked for outright.
    const leaked = await runInTenantTransaction(prisma, ids.otherOrg, (tx) => tx.kitActionProposal.findMany({ where: { id } }));

    expect(leaked).toEqual([]);
    expect(await billCountFor(ids.lease, 'isolated')).toBe(0);
    expect((await sameOrg.confirmActionProposal(id, actor(users.ada))).status).toBe(KitActionStatus.CONFIRMED);
  });

  it('proposes nothing for a user without Manage bills, and the database refuses a half-settled proposal', async () => {
    const chat = chatFor(
      ids.org,
      modelThat([{ tool: 'propose_bill', input: { tenant: 'Maria Santos', charge: 'rent', amount: 1, dueDate: '2027-05-05' } }], 'You cannot.'),
    );
    const events: KitStreamEvent[] = [];
    await chat.startConversationStream({ ...users.ada, permissions: ['kit:use', 'bills:view'] }, { content: 'Bill Maria' }, (event) => events.push(event));
    const done = events.find((event) => event.event === 'done')?.data as KitStreamDone;
    expect(done.conversation?.messages.at(-1)?.actionProposals).toEqual([]);

    const { id } = await propose({ tenant: 'Maria Santos', charge: 'rent', amount: 18000, dueDate: '2027-06-05' });
    await expect(
      runInTenantTransaction(prisma, ids.org, (tx) =>
        tx.kitActionProposal.update({ where: { id }, data: { status: KitActionStatus.CONFIRMED } }),
      ),
    ).rejects.toThrow(/kit_action_proposals_settled_once/);
  });
});

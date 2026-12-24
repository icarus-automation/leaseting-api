import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { BillType, KitActionStatus, KitActionType } from '@prisma/client';

import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { BillCreatedHook, BillsService } from '../../bills/bills.service';
import type { BillProposal } from './bill-proposal';
import { BILLS_MANAGE_DENIED, type StoredProposal } from './kit-action-proposal';
import {
  CANCELLED_PROPOSAL_REFUSAL,
  CONFIRMED_PROPOSAL_REFUSAL,
  KitActionProposalsService,
  type KitProposalActor,
} from './kit-action-proposals.service';

const ACTOR: KitProposalActor = {
  id: 'user-1',
  name: 'Pat Reyes',
  email: 'pat@example.test',
  permissions: ['kit:use', 'bills:manage'],
};

const RENT: BillProposal = {
  kind: 'LEASE',
  leaseId: 'lease-1',
  chargeItemId: null,
  type: BillType.RENT,
  label: 'Rent',
  amount: 18000,
  dueDate: '2027-01-05',
  notes: 'January rent',
  tenant: { id: 'resident-maria', name: 'Maria Santos' },
  unit: { id: 'unit-4b', unitNo: '4B' },
  property: { id: 'property-mabini', name: 'Mabini Residences' },
};

function stored(overrides: Partial<StoredProposal> = {}): StoredProposal {
  return {
    id: 'proposal-1',
    type: KitActionType.CREATE_BILL,
    status: KitActionStatus.PENDING,
    payload: RENT,
    billId: null,
    createdAt: new Date('2026-12-24T01:00:00.000Z'),
    confirmedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

const CONFIRMED = stored({ status: KitActionStatus.CONFIRMED, billId: 'bill-1', confirmedAt: new Date('2026-12-24T02:00:00.000Z') });
const CANCELLED = stored({ status: KitActionStatus.CANCELLED, cancelledAt: new Date('2026-12-24T02:00:00.000Z') });

function build() {
  const tx = { kitActionProposal: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
  const client = {
    kitActionProposal: {
      findFirst: jest.fn().mockResolvedValue(stored()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const tenantPrisma = { organizationId: 'org-1', client };
  /** Runs the hook the way insertBill does: inside the bill's transaction, after the audit event. */
  const createWithHook = jest.fn(async (_id: string, _body: unknown, _actor: unknown, onCreated: BillCreatedHook) => {
    await onCreated(tx as never, { id: 'bill-1' });
    return { id: 'bill-1' };
  });
  const bills = { createBill: createWithHook, createDepositBill: jest.fn(createWithHook), createOwnershipBill: jest.fn(createWithHook) };
  const service = new KitActionProposalsService(
    tenantPrisma as unknown as TenantPrismaService,
    bills as unknown as BillsService,
  );
  return { service, client, tx, bills };
}

describe('KitActionProposalsService.confirmActionProposal', () => {
  it('creates the bill through BillsService as the confirming user, and marks the proposal in its transaction', async () => {
    const { service, client, tx, bills } = build();
    client.kitActionProposal.findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(CONFIRMED);

    const confirmed = await service.confirmActionProposal('proposal-1', ACTOR);

    expect(bills.createBill).toHaveBeenCalledWith(
      'lease-1',
      { type: BillType.RENT, chargeItemId: undefined, amount: 18000, dueDate: '2027-01-05', notes: 'January rent' },
      { id: 'user-1', name: 'Pat Reyes', email: 'pat@example.test' },
      expect.any(Function),
    );
    expect(tx.kitActionProposal.updateMany).toHaveBeenCalledWith({
      where: { id: 'proposal-1', status: KitActionStatus.PENDING },
      data: { status: KitActionStatus.CONFIRMED, confirmedAt: expect.any(Date) as Date, billId: 'bill-1' },
    });
    expect(confirmed).toMatchObject({ id: 'proposal-1', status: KitActionStatus.CONFIRMED, billId: 'bill-1' });
    expect(confirmed.bill).toMatchObject({ kind: 'LEASE', leaseId: 'lease-1', label: 'Rent', amount: '18000.00' });
    expect(confirmed).not.toHaveProperty('payload');
  });

  it('confirms a deposit and an ownership bill through their own BillsService calls', async () => {
    const { service, client, bills } = build();
    const deposit: BillProposal = { ...RENT, kind: 'DEPOSIT', chargeItemId: 'charge-deposit', label: 'Security Deposit' };
    const { leaseId: _leaseId, ...rest } = RENT;
    const owner: BillProposal = { ...rest, kind: 'OWNERSHIP', ownershipId: 'ownership-1' };
    client.kitActionProposal.findFirst
      .mockResolvedValueOnce(stored({ payload: deposit }))
      .mockResolvedValueOnce(stored({ ...CONFIRMED, payload: deposit }))
      .mockResolvedValueOnce(stored({ payload: owner }))
      .mockResolvedValueOnce(stored({ ...CONFIRMED, payload: owner }));

    await service.confirmActionProposal('proposal-1', ACTOR);
    await service.confirmActionProposal('proposal-1', ACTOR);

    expect(bills.createDepositBill).toHaveBeenCalledWith(
      'lease-1',
      { chargeItemId: 'charge-deposit', amount: 18000, dueDate: '2027-01-05', notes: 'January rent' },
      expect.objectContaining({ id: 'user-1' }),
      expect.any(Function),
    );
    expect(bills.createOwnershipBill).toHaveBeenCalledWith(
      'ownership-1',
      expect.objectContaining({ type: BillType.RENT, amount: 18000 }),
      expect.objectContaining({ id: 'user-1' }),
      expect.any(Function),
    );
  });

  it('returns a confirmed proposal as it is, creating no second bill', async () => {
    const { service, client, bills } = build();
    client.kitActionProposal.findFirst.mockResolvedValue(CONFIRMED);

    const again = await service.confirmActionProposal('proposal-1', ACTOR);

    expect(again).toMatchObject({ status: KitActionStatus.CONFIRMED, billId: 'bill-1' });
    expect(bills.createBill).not.toHaveBeenCalled();
  });

  it('rolls its bill back when a concurrent confirm settled the proposal first, and returns that outcome', async () => {
    const { service, client, tx, bills } = build();
    client.kitActionProposal.findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(CONFIRMED);
    // The other confirm's update committed first: this one matches no PENDING row.
    tx.kitActionProposal.updateMany.mockResolvedValue({ count: 0 });

    const result = await service.confirmActionProposal('proposal-1', ACTOR);

    // The hook threw inside the bill's transaction, so BillsService rolled this bill back.
    await expect(bills.createBill.mock.results[0].value).rejects.toThrow();
    expect(result).toMatchObject({ status: KitActionStatus.CONFIRMED, billId: 'bill-1' });
  });

  it('refuses a cancelled proposal, including one cancelled while the bill was being created', async () => {
    const { service, client, tx, bills } = build();
    client.kitActionProposal.findFirst.mockResolvedValueOnce(CANCELLED);

    await expect(service.confirmActionProposal('proposal-1', ACTOR)).rejects.toThrow(
      new ConflictException(CANCELLED_PROPOSAL_REFUSAL),
    );
    expect(bills.createBill).not.toHaveBeenCalled();

    client.kitActionProposal.findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(CANCELLED);
    tx.kitActionProposal.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.confirmActionProposal('proposal-1', ACTOR)).rejects.toThrow(CANCELLED_PROPOSAL_REFUSAL);
  });

  it('leaves the proposal pending when BillsService refuses the bill', async () => {
    const { service, bills, tx } = build();
    bills.createBill.mockRejectedValueOnce(new ConflictException('This lease is terminated, so it takes no new deposits.'));

    await expect(service.confirmActionProposal('proposal-1', ACTOR)).rejects.toThrow('This lease is terminated');
    expect(tx.kitActionProposal.updateMany).not.toHaveBeenCalled();
  });

  it('needs Manage bills, and reads only the caller’s own conversations in the active organization', async () => {
    const { service, client, bills } = build();

    await expect(
      service.confirmActionProposal('proposal-1', { ...ACTOR, permissions: ['kit:use', 'bills:view'] }),
    ).rejects.toThrow(new ForbiddenException(BILLS_MANAGE_DENIED));
    expect(client.kitActionProposal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'proposal-1', organizationId: 'org-1', conversation: { userId: 'user-1' } } }),
    );

    client.kitActionProposal.findFirst.mockResolvedValueOnce(null);
    await expect(service.confirmActionProposal('proposal-1', ACTOR)).rejects.toThrow(NotFoundException);
    expect(bills.createBill).not.toHaveBeenCalled();
  });
});

describe('KitActionProposalsService.cancelActionProposal', () => {
  it('cancels a pending proposal without creating anything', async () => {
    const { service, client, bills } = build();
    client.kitActionProposal.findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(CANCELLED);

    const cancelled = await service.cancelActionProposal('proposal-1', ACTOR);

    expect(client.kitActionProposal.updateMany).toHaveBeenCalledWith({
      where: { id: 'proposal-1', status: KitActionStatus.PENDING },
      data: { status: KitActionStatus.CANCELLED, cancelledAt: expect.any(Date) as Date },
    });
    expect(cancelled).toMatchObject({ status: KitActionStatus.CANCELLED, billId: null });
    expect(bills.createBill).not.toHaveBeenCalled();
  });

  it('returns a cancelled proposal as it is', async () => {
    const { service, client } = build();
    client.kitActionProposal.findFirst.mockResolvedValue(CANCELLED);

    expect(await service.cancelActionProposal('proposal-1', ACTOR)).toMatchObject({ status: KitActionStatus.CANCELLED });
    expect(client.kitActionProposal.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a confirmed proposal, including one confirmed just before the cancel landed', async () => {
    const { service, client } = build();
    client.kitActionProposal.findFirst.mockResolvedValueOnce(CONFIRMED);

    await expect(service.cancelActionProposal('proposal-1', ACTOR)).rejects.toThrow(
      new ConflictException(CONFIRMED_PROPOSAL_REFUSAL),
    );

    client.kitActionProposal.findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(CONFIRMED);
    client.kitActionProposal.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.cancelActionProposal('proposal-1', ACTOR)).rejects.toThrow(CONFIRMED_PROPOSAL_REFUSAL);
  });

  it('needs Manage bills, and answers 404 outside the caller’s own conversations', async () => {
    const { service, client } = build();

    await expect(service.cancelActionProposal('proposal-1', { ...ACTOR, permissions: ['kit:use'] })).rejects.toThrow(
      ForbiddenException,
    );
    client.kitActionProposal.findFirst.mockResolvedValueOnce(null);
    await expect(service.cancelActionProposal('proposal-1', ACTOR)).rejects.toThrow(NotFoundException);
    expect(client.kitActionProposal.updateMany).not.toHaveBeenCalled();
  });
});

import { BillType, KitActionStatus, KitActionType } from '@prisma/client';

import { PropertyScope } from '../../../core/auth/property-scope';
import { type KitToolContext, kitTools, newToolLog } from '../chat/kit-tools';
import type { KitResident } from '../residents/resident-lookup';
import { type BillProposal, toBillProposalCard } from './bill-proposal';
import type { BillDraftOutcome } from './bill-draft.service';
import { BILLS_MANAGE_DENIED, type KitActionProposalResponse } from './kit-action-proposal';
import { MAX_PROPOSALS_PER_TURN } from './propose-bill.tool';

interface TestTool {
  inputSchema: { safeParse: (input: unknown) => { success: boolean } };
  execute: (input: unknown, options: unknown) => Promise<string>;
}

const MARIA: KitResident = { id: 'resident-maria', name: 'Maria Santos', unitNo: '4B', propertyName: 'Mabini Residences' };
const SCOPE = PropertyScope.forMember('manager', ['property-mabini']);

const RENT: BillProposal = {
  kind: 'LEASE',
  leaseId: 'lease-1',
  chargeItemId: null,
  type: BillType.RENT,
  label: 'Rent',
  amount: 18000,
  dueDate: '2027-01-05',
  notes: null,
  tenant: { id: MARIA.id, name: MARIA.name },
  unit: { id: 'unit-4b', unitNo: '4B' },
  property: { id: 'property-mabini', name: 'Mabini Residences' },
};

const DEPOSIT: BillProposal = {
  ...RENT,
  kind: 'DEPOSIT',
  chargeItemId: 'charge-deposit',
  type: BillType.OTHER,
  label: 'Security Deposit',
  amount: 36000,
};

const OWNER_DUES: BillProposal = {
  kind: 'OWNERSHIP',
  ownershipId: 'ownership-1',
  chargeItemId: null,
  type: BillType.ASSOCIATION_DUES,
  label: 'Association Dues',
  amount: 2500,
  dueDate: '2027-01-15',
  notes: 'January dues',
  tenant: { id: 'resident-jose', name: 'Jose Cruz' },
  unit: { id: 'unit-7c', unitNo: '7C' },
  property: { id: 'property-palm', name: 'Palm Court' },
};

function openProposal(id: string, bill: BillProposal): KitActionProposalResponse {
  return {
    id,
    type: KitActionType.CREATE_BILL,
    status: KitActionStatus.PENDING,
    bill: toBillProposalCard(bill),
    billId: null,
    createdAt: new Date('2026-12-24T01:00:00.000Z'),
    confirmedAt: null,
    cancelledAt: null,
  };
}

function setup(overrides: Partial<KitToolContext> = {}) {
  const context: KitToolContext = {
    organizationId: 'org-1',
    history: [],
    propertyScope: SCOPE,
    permissions: ['kit:use', 'bills:manage'],
    residents: [MARIA],
    recentResidentIds: ['resident-recent'],
    language: 'english',
    ...overrides,
  };
  const bills = { draftBill: jest.fn<Promise<BillDraftOutcome>, unknown[]>() };
  const data = { read: jest.fn(), find: jest.fn(), unitHistory: jest.fn() };
  const docs = { sectionsFor: jest.fn() };
  const log = newToolLog();
  const tools = kitTools({ data, docs, bills }, context, log) as unknown as Record<string, TestTool>;
  const propose = (input: unknown) => tools.propose_bill.execute(input, { toolCallId: 'propose_bill', messages: [] });
  return { bills, log, tool: tools.propose_bill, propose };
}

describe('propose_bill', () => {
  it('stages a lease bill for the user to confirm, and drafts within the asker’s limits', async () => {
    const { bills, log, propose } = setup();
    bills.draftBill.mockResolvedValue({ kind: 'proposal', proposal: RENT });

    const text = await propose({ charge: 'rent', amount: 18000, dueDate: '2027-01-05' });

    expect(bills.draftBill).toHaveBeenCalledWith(
      {
        propertyScope: SCOPE,
        permissions: ['kit:use', 'bills:manage'],
        residents: [MARIA],
        recentResidentIds: ['resident-recent'],
      },
      { charge: 'rent', amount: 18000, dueDate: '2027-01-05' },
    );
    expect(log.proposals).toEqual([{ type: KitActionType.CREATE_BILL, payload: RENT, replacesId: null }]);
    expect(log.calls).toEqual(['propose_bill']);
    expect(text).toContain('Proposed: Rent, ₱18,000.00, due 2027-01-05, for Maria Santos, unit 4B at Mabini Residences.');
    expect(text).toContain('Nothing is billed until they confirm');
    expect(text).toContain('Never say the bill was created');
  });

  it('stages a refundable deposit on the lease', async () => {
    const { bills, log, propose } = setup();
    bills.draftBill.mockResolvedValue({ kind: 'proposal', proposal: DEPOSIT });

    const text = await propose({ charge: 'Security Deposit', amount: 36000, dueDate: '2027-01-05' });

    expect(log.proposals.map((staged) => staged.payload)).toEqual([DEPOSIT]);
    expect(text).toContain('Security Deposit (refundable deposit), ₱36,000.00');
  });

  it('stages a bill to a unit owner', async () => {
    const { bills, log, propose } = setup({ residents: [] });
    bills.draftBill.mockResolvedValue({ kind: 'proposal', proposal: OWNER_DUES });

    const text = await propose({ tenant: 'Jose Cruz', charge: 'dues', amount: 2500, dueDate: '2027-01-15' });

    expect(log.proposals.map((staged) => staged.payload)).toEqual([OWNER_DUES]);
    expect(text).toContain('for Jose Cruz (unit owner), unit 7C at Palm Court');
  });

  it('asks for every missing detail at once and stages nothing', async () => {
    const { bills, log, propose } = setup();
    bills.draftBill.mockResolvedValue({ kind: 'missing', fields: ['amount', 'dueDate'] });

    const text = await propose({ charge: 'rent' });

    expect(log.proposals).toEqual([]);
    expect(text).toContain('Ask the user for the amount and the due date in one short question');
    expect(text).toContain('Do not guess them');
  });

  it('tells a user without Manage bills that they may not create bills, and stages nothing', async () => {
    const { bills, log, propose } = setup({ permissions: ['kit:use', 'bills:view'] });
    bills.draftBill.mockResolvedValue({ kind: 'forbidden' });

    const text = await propose({ charge: 'rent', amount: 18000, dueDate: '2027-01-05' });

    expect(bills.draftBill).toHaveBeenCalledWith(
      expect.objectContaining({ permissions: ['kit:use', 'bills:view'] }),
      expect.anything(),
    );
    expect(log.proposals).toEqual([]);
    expect(text).toContain(BILLS_MANAGE_DENIED);
  });

  it('asks which person or unit when the draft is unclear, naming the options', async () => {
    const { bills, propose } = setup({ residents: [] });
    bills.draftBill.mockResolvedValueOnce({
      kind: 'ambiguous_tenant',
      search: 'Maria Santos',
      candidates: [MARIA, { ...MARIA, id: 'resident-maria-2', unitNo: '102', propertyName: 'Brickstone' }],
    });
    bills.draftBill.mockResolvedValueOnce({
      kind: 'ambiguous_source',
      who: 'Maria Santos',
      options: [
        {
          kind: 'lease',
          id: 'lease-1',
          resident: MARIA,
          unit: { id: 'unit-4b', unitNo: '4B' },
          property: { id: 'property-mabini', name: 'Mabini Residences' },
          startDate: new Date('2026-01-01T00:00:00.000Z'),
          billsElectricity: true,
          billsWater: true,
        },
        {
          kind: 'ownership',
          id: 'ownership-1',
          resident: MARIA,
          unit: { id: 'unit-7c', unitNo: '7C' },
          property: { id: 'property-palm', name: 'Palm Court' },
          startDate: new Date('2025-06-01T00:00:00.000Z'),
          billsElectricity: false,
          billsWater: false,
        },
      ],
    });

    const people = await propose({ tenant: 'Maria Santos', charge: 'rent', amount: 1, dueDate: '2027-01-05' });
    const places = await propose({ tenant: 'Maria Santos', charge: 'rent', amount: 1, dueDate: '2027-01-05' });

    expect(people).toContain('- Maria Santos, Unit 102, Brickstone');
    expect(people).toContain('Do not pick one');
    expect(places).toContain('- Unit 4B at Mabini Residences (lease from 2026-01-01)');
    expect(places).toContain('- Unit 7C at Palm Court (unit owner)');
  });

  it('gives the Bills page’s own reason when a bill cannot be raised', async () => {
    const { bills, log, propose } = setup();
    const reason = "Leaseting doesn't bill water on this lease. Turn it on under the lease's utility billing first.";
    bills.draftBill.mockResolvedValue({ kind: 'refused', reason });

    const text = await propose({ type: 'WATER', amount: 450, dueDate: '2027-01-05' });

    expect(log.proposals).toEqual([]);
    expect(text).toContain(reason);
  });

  it('replaces an open proposal named by its ref', async () => {
    const { bills, log, propose } = setup({ openProposals: [openProposal('proposal-old', RENT)] });
    const corrected: BillProposal = { ...RENT, amount: 17500 };
    bills.draftBill.mockResolvedValue({ kind: 'proposal', proposal: corrected });

    const text = await propose({ charge: 'rent', amount: 17500, dueDate: '2027-01-05', replaces: 'p1' });

    expect(log.proposals).toEqual([{ type: KitActionType.CREATE_BILL, payload: corrected, replacesId: 'proposal-old' }]);
    expect(text).toContain('It replaces P1, which is now cancelled.');
  });

  it('refuses a ref that names no open proposal, before drafting', async () => {
    const { bills, log, propose } = setup({ openProposals: [openProposal('proposal-old', RENT)] });

    const text = await propose({ charge: 'rent', amount: 17500, dueDate: '2027-01-05', replaces: 'P4' });

    expect(bills.draftBill).not.toHaveBeenCalled();
    expect(log.proposals).toEqual([]);
    expect(text).toContain('There is no open proposal P4. The open ones are P1.');
  });

  it('stages the same bill once, and at most a turn’s worth of bills', async () => {
    const { bills, log, propose } = setup();
    bills.draftBill.mockResolvedValueOnce({ kind: 'proposal', proposal: RENT });
    bills.draftBill.mockResolvedValueOnce({ kind: 'proposal', proposal: RENT });

    await propose({ charge: 'rent', amount: 18000, dueDate: '2027-01-05' });
    const again = await propose({ charge: 'rent', amount: 18000, dueDate: '2027-01-05' });

    expect(again).toContain('You already proposed exactly this bill');
    expect(log.proposals).toHaveLength(1);

    for (let index = 1; index < MAX_PROPOSALS_PER_TURN; index += 1) {
      bills.draftBill.mockResolvedValueOnce({ kind: 'proposal', proposal: { ...RENT, amount: 18000 + index } });
      await propose({ charge: 'rent', amount: 18000 + index, dueDate: '2027-01-05' });
    }
    const over = await propose({ charge: 'rent', amount: 99, dueDate: '2027-01-05' });

    expect(log.proposals).toHaveLength(MAX_PROPOSALS_PER_TURN);
    expect(over).toContain(`You proposed ${MAX_PROPOSALS_PER_TURN} bills this turn`);
  });

  it('ends the turn on the failure line when the lookup errors', async () => {
    const { bills, log, propose } = setup();
    bills.draftBill.mockResolvedValue({ kind: 'unavailable' });

    const text = await propose({ charge: 'rent', amount: 18000, dueDate: '2027-01-05' });

    expect(log.failure).toEqual({ dataset: 'Bills' });
    expect(log.proposals).toEqual([]);
    expect(text).toBe('These records could not be loaded just now.');
  });

  it('checks its input before anything runs: no parking pass bills, real dates, centavos at most', () => {
    const { tool } = setup();

    expect(tool.inputSchema.safeParse({ type: 'PARKING_PASS' }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ dueDate: '2027-02-30' }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ dueDate: 'next friday' }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ amount: 10.005 }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ amount: 0 }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ amount: 100_000_000 }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ amount: 19.99, dueDate: '2027-02-28', type: 'WATER' }).success).toBe(true);
    expect(tool.inputSchema.safeParse({ notes: 'x'.repeat(2001) }).success).toBe(false);
  });
});

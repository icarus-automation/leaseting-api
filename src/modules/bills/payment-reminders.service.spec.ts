import { Prisma, SmsLogStatus } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { SmsService } from '../../core/sms/sms.service';
import { PaymentRemindersService, reminderStage } from './payment-reminders.service';

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: (prisma: unknown) => prisma,
}));

const utc = (iso: string): Date => new Date(iso);

const sentBody = (mock: jest.Mock): string => (mock.mock.calls as [[string, string]])[0][1];
const containing = (shape: Record<string, unknown>): unknown => expect.objectContaining(shape) as unknown;

describe('reminderStage', () => {
  const dueDate = utc('2026-07-15');

  it.each([
    ['2026-07-11', null],
    ['2026-07-12', 'PRE_DUE'],
    ['2026-07-14', 'PRE_DUE'],
    ['2026-07-15', 'DUE'],
    ['2026-07-21', 'DUE'],
    ['2026-07-22', 'OVERDUE_1'],
    ['2026-07-29', 'OVERDUE_2'],
    ['2026-08-26', 'OVERDUE_6'],
  ])('%s → %s', (today, expected) => {
    expect(reminderStage(dueDate, utc(today))).toBe(expected);
  });

  it('caps at OVERDUE_12 so ancient bills stop texting', () => {
    expect(reminderStage(dueDate, utc('2027-07-15'))).toBe('OVERDUE_12');
    expect(reminderStage(dueDate, utc('2028-07-15'))).toBe('OVERDUE_12');
  });
});

describe('PaymentRemindersService.runForAllOrganizations', () => {
  const bill = (overrides: Record<string, unknown> = {}) => ({
    id: 'bill-1',
    type: 'RENT',
    amount: new Prisma.Decimal(12000),
    dueDate: utc('2026-07-15'),
    payments: [],
    resident: { firstName: 'Juan', contactNo: '09171234567' },
    lease: { unit: { unitNo: '2B' } },
    ...overrides,
  });

  const setup = (options: {
    today: string;
    bills: Record<string, unknown>[];
    sentLogs?: { billId: string; reminderStage: string }[];
    smsConfigured?: boolean;
    smsOk?: boolean;
  }) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${options.today}T04:00:00Z`));

    const smsLogCreate = jest.fn().mockResolvedValue({});
    const sendSms = jest.fn().mockResolvedValue({
      ok: options.smsOk ?? true,
      recipient: '639171234567',
      providerMessageId: 'msg-1',
      error: options.smsOk === false ? 'boom' : null,
    });

    const prisma = {
      organization: { findMany: jest.fn().mockResolvedValue([{ id: 'org-1', name: 'Brickstone' }]) },
      bill: { findMany: jest.fn().mockResolvedValue(options.bills) },
      smsLog: {
        findMany: jest.fn().mockResolvedValue(options.sentLogs ?? []),
        create: smsLogCreate,
      },
    } as unknown as PrismaService;

    const sms = {
      get isConfigured() {
        return options.smsConfigured ?? true;
      },
      sendSms,
    } as unknown as SmsService;

    return { service: new PaymentRemindersService(prisma, sms), sendSms, smsLogCreate, prisma };
  };

  afterEach(() => jest.restoreAllMocks());

  it('is a no-op when the SMS gateway is unconfigured', async () => {
    const { service, prisma } = setup({ today: '2026-07-15', bills: [bill()], smsConfigured: false });
    await service.runForAllOrganizations();
    expect((prisma as unknown as { organization: { findMany: jest.Mock } }).organization.findMany).not.toHaveBeenCalled();
  });

  it('sends the due-day reminder and logs it with the stage', async () => {
    const { service, sendSms, smsLogCreate } = setup({ today: '2026-07-15', bills: [bill()] });
    await service.runForAllOrganizations();

    expect(sendSms).toHaveBeenCalledTimes(1);
    const body = sentBody(sendSms);
    expect(body).toContain('[Brickstone]');
    expect(body).toContain('12,000.00');
    expect(body).toContain('due today');
    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({
        data: containing({ billId: 'bill-1', reminderStage: 'DUE', status: SmsLogStatus.SENT }),
      }),
    );
  });

  it('never re-sends a stage already SENT', async () => {
    const { service, sendSms } = setup({
      today: '2026-07-15',
      bills: [bill()],
      sentLogs: [{ billId: 'bill-1', reminderStage: 'DUE' }],
    });
    await service.runForAllOrganizations();
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('retries a stage whose only attempt FAILED (not in SENT logs)', async () => {
    const { service, sendSms, smsLogCreate } = setup({
      today: '2026-07-15',
      bills: [bill()],
      smsOk: false,
    });
    await service.runForAllOrganizations();

    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({
        data: containing({ status: SmsLogStatus.FAILED, error: 'boom' }),
      }),
    );
  });

  it('sends only the highest eligible stage after downtime — no burst', async () => {
    const { service, sendSms, smsLogCreate } = setup({ today: '2026-08-05', bills: [bill()] });
    await service.runForAllOrganizations();

    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({ data: containing({ reminderStage: 'OVERDUE_3' }) }),
    );
    expect(sentBody(sendSms)).toContain('21 days overdue');
  });

  it('texts the outstanding balance, not the face value', async () => {
    const { service, sendSms } = setup({
      today: '2026-07-15',
      bills: [bill({ payments: [{ amount: new Prisma.Decimal(5000) }] })],
    });
    await service.runForAllOrganizations();
    expect(sentBody(sendSms)).toContain('7,000.00');
  });

  it('never selects posted late fees for the ladder', async () => {
    const { service, prisma } = setup({ today: '2026-07-15', bills: [bill()] });
    await service.runForAllOrganizations();
    expect((prisma as unknown as { bill: { findMany: jest.Mock } }).bill.findMany).toHaveBeenCalledWith(
      containing({
        where: containing({ sourceRentBillId: null }),
      }),
    );
  });

  it('never texts about unpaid deposit bills', async () => {
    const { service, prisma } = setup({ today: '2026-07-15', bills: [bill()] });
    await service.runForAllOrganizations();
    expect((prisma as unknown as { bill: { findMany: jest.Mock } }).bill.findMany).toHaveBeenCalledWith(
      containing({
        where: containing({ isDeposit: false }),
      }),
    );
  });

  it('never texts about parking pass bills, which send no notifications', async () => {
    const { service, prisma } = setup({ today: '2026-07-15', bills: [bill()] });
    await service.runForAllOrganizations();
    expect((prisma as unknown as { bill: { findMany: jest.Mock } }).bill.findMany).toHaveBeenCalledWith(
      containing({
        where: containing({ type: { not: 'PARKING_PASS' } }),
      }),
    );
  });

  it('skips tenants without a valid PH mobile number, silently', async () => {
    const { service, sendSms, smsLogCreate } = setup({
      today: '2026-07-15',
      bills: [bill({ resident: { firstName: 'Juan', contactNo: '123' } })],
    });
    await service.runForAllOrganizations();

    expect(sendSms).not.toHaveBeenCalled();
    expect(smsLogCreate).not.toHaveBeenCalled();
  });
});

describe('PaymentRemindersService.sendManualReminder', () => {
  const bill = (overrides: Record<string, unknown> = {}) => ({
    id: 'bill-1',
    type: 'RENT',
    amount: new Prisma.Decimal(12000),
    dueDate: utc('2026-07-15'),
    payments: [],
    resident: { firstName: 'Juan', contactNo: '09171234567' },
    lease: { unit: { unitNo: '2B' } },
    ...overrides,
  });

  const setup = (options: {
    today: string;
    bill?: Record<string, unknown> | null;
    smsConfigured?: boolean;
    smsOk?: boolean;
  }) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${options.today}T04:00:00Z`));

    const smsLogCreate = jest.fn().mockResolvedValue({});
    const sendSms = jest.fn().mockResolvedValue({
      ok: options.smsOk ?? true,
      recipient: '639171234567',
      providerMessageId: 'msg-1',
      error: options.smsOk === false ? 'boom' : null,
    });

    const prisma = {
      organization: { findUniqueOrThrow: jest.fn().mockResolvedValue({ name: 'Brickstone' }) },
      bill: { findUnique: jest.fn().mockResolvedValue(options.bill === undefined ? bill() : options.bill) },
      smsLog: { create: smsLogCreate },
    } as unknown as PrismaService;

    const sms = {
      get isConfigured() {
        return options.smsConfigured ?? true;
      },
      sendSms,
    } as unknown as SmsService;

    return { service: new PaymentRemindersService(prisma, sms), sendSms, smsLogCreate };
  };

  afterEach(() => jest.restoreAllMocks());

  it('marks the log MANUAL so operator sends never skew the ladder stats', async () => {
    const { service, smsLogCreate } = setup({ today: '2026-07-15' });
    await service.sendManualReminder('org-1', 'bill-1');

    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({ data: containing({ origin: 'MANUAL', reminderStage: 'DUE' }) }),
    );
  });

  it("records the stage the bill stands at, so tonight's cron text is suppressed", async () => {
    const { service, smsLogCreate } = setup({ today: '2026-08-05' });
    await service.sendManualReminder('org-1', 'bill-1');

    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({ data: containing({ reminderStage: 'OVERDUE_3' }) }),
    );
  });

  it('uses a stage of its own when chasing before the ladder would fire', async () => {
    const { service, smsLogCreate } = setup({ today: '2026-07-01' });
    await service.sendManualReminder('org-1', 'bill-1');

    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({ data: containing({ reminderStage: 'MANUAL' }) }),
    );
  });

  it('refuses when the gateway is switched off', async () => {
    const { service, sendSms } = setup({ today: '2026-07-15', smsConfigured: false });

    await expect(service.sendManualReminder('org-1', 'bill-1')).rejects.toThrow(/not configured/i);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('refuses a bill that no longer exists', async () => {
    const { service } = setup({ today: '2026-07-15', bill: null });
    await expect(service.sendManualReminder('org-1', 'bill-1')).rejects.toThrow(/not found/i);
  });

  it('refuses to chase a settled bill', async () => {
    const { service, sendSms } = setup({
      today: '2026-07-15',
      bill: bill({ payments: [{ amount: new Prisma.Decimal(12000) }] }),
    });

    await expect(service.sendManualReminder('org-1', 'bill-1')).rejects.toThrow(/already settled/i);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('refuses to chase a late fee bill', async () => {
    const { service, sendSms } = setup({
      today: '2026-07-15',
      bill: bill({ sourceRentBillId: 'rent-1' }),
    });

    await expect(service.sendManualReminder('org-1', 'bill-1')).rejects.toThrow(/Late fees are not chased/i);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('refuses a number no SMS can reach, and says which', async () => {
    const { service, sendSms } = setup({
      today: '2026-07-15',
      bill: bill({ resident: { firstName: 'Juan', contactNo: '123' } }),
    });

    await expect(service.sendManualReminder('org-1', 'bill-1')).rejects.toThrow(/123/);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('reports a provider failure instead of throwing, and still logs the attempt', async () => {
    const { service, smsLogCreate } = setup({ today: '2026-07-15', smsOk: false });
    const result = await service.sendManualReminder('org-1', 'bill-1');

    expect(result).toEqual(containing({ ok: false, error: 'boom' }));
    expect(smsLogCreate).toHaveBeenCalledWith(
      containing({ data: containing({ status: SmsLogStatus.FAILED, origin: 'MANUAL' }) }),
    );
  });
});

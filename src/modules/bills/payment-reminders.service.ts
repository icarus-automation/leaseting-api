import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillStatus, Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import { billLabel } from '../../common/constants/bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../common/constants/confirmed-payment.const';
import { dateOnlyToday } from '../../common/utils/date.util';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';
import { normalizePhMobile } from '../../core/sms/ph-mobile.util';
import { SmsService } from '../../core/sms/sms.service';
import { addDaysUtc, diffDaysUtc } from './billing-period.util';

/** Reminders start this many days before the due date. */
const PRE_DUE_LEAD_DAYS = 3;
/** Overdue nudges repeat weekly… */
const OVERDUE_INTERVAL_DAYS = 7;
/** …up to ~90 days, after which a bill stops texting forever. */
const MAX_OVERDUE_STAGE = 12;

/**
 * The single reminder stage a bill is eligible for on a given day, or null
 * when it isn't due for any. Each stage is sent at most once (SmsLog dedupe),
 * and only the HIGHEST eligible stage is ever considered — so a bill gets at
 * most one SMS per day and downtime never causes a catch-up burst: missed
 * stages are simply superseded by the current one.
 */
export function reminderStage(dueDate: Date, today: Date): string | null {
  const daysOverdue = diffDaysUtc(dueDate, today);
  if (daysOverdue >= OVERDUE_INTERVAL_DAYS) {
    const stage = Math.min(Math.floor(daysOverdue / OVERDUE_INTERVAL_DAYS), MAX_OVERDUE_STAGE);
    return `OVERDUE_${stage}`;
  }
  if (daysOverdue >= 0) return 'DUE';
  if (daysOverdue >= -PRE_DUE_LEAD_DAYS) return 'PRE_DUE';
  return null;
}

/** What a hand-sent chase reports back, so the caller can toast the outcome. */
export interface ManualReminderResult {
  ok: boolean;
  /** Ladder stage the send stood in for, or MANUAL when outside the ladder. */
  stage: string;
  recipient: string;
  body: string;
  error: string | null;
}

/**
 * Stage recorded when a manual chase happens outside the ladder's reach — more
 * than PRE_DUE_LEAD_DAYS before the due date. It deliberately matches no
 * scheduled stage, so texting someone early never suppresses the reminder they
 * are still due to get.
 */
const MANUAL_STAGE = 'MANUAL';

export type ReminderBill = Prisma.BillGetPayload<{
  select: {
    id: true;
    type: true;
    chargeName: true;
    amount: true;
    dueDate: true;
    payments: typeof CONFIRMED_PAYMENT_AMOUNT_SELECT;
    lease: {
      select: {
        tenant: { select: { firstName: true; contactNo: true } };
        unit: { select: { unitNo: true } };
      };
    };
  };
}>;

/**
 * Daily 09:00 Manila payment-reminder texts over the existing Semaphore
 * gateway. Same org-iteration pattern as RentBillingService; a no-op when the
 * gateway isn't configured. Delivery attempts land in SmsLog with the bill and
 * stage, which doubles as the "already sent" marker — only SENT counts, so a
 * FAILED attempt retries on the next run.
 */
@Injectable()
export class PaymentRemindersService {
  private readonly logger = new Logger(PaymentRemindersService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
  ) {}

  @Cron('0 0 9 * * *', { timeZone: 'Asia/Manila' })
  async handleDailyRun(): Promise<void> {
    await this.runForAllOrganizations();
  }

  async runForAllOrganizations(): Promise<void> {
    if (!this.sms.isConfigured || this.running) return;
    this.running = true;
    try {
      const organizations = await this.prisma.organization.findMany({ select: { id: true, name: true } });
      let sent = 0;
      for (const organization of organizations) {
        try {
          sent += await this.runForOrganization(organization.id, organization.name);
        } catch (error) {
          this.logger.error(
            `Payment reminders failed for organization ${organization.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      this.logger.log(`Payment reminders: ${sent} SMS sent across ${organizations.length} organization(s)`);
    } catch (error) {
      this.logger.error(
        'Payment reminders could not enumerate organizations',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * Chase one bill now, from a report, outside the daily run.
   *
   * The log records the ladder stage the bill currently stands at rather than a
   * marker of its own, so tonight's scheduled text for that same stage is
   * suppressed by the existing dedupe — a tenant chased by hand is not also
   * chased by the cron a few hours later. `origin` is what keeps the two
   * distinguishable afterwards.
   *
   * Provider failures come back as `ok: false` rather than throwing: the
   * attempt is a real, logged event and the caller needs to report it, not
   * retry it. Only refusals that the operator can act on throw.
   */
  async sendManualReminder(organizationId: string, billId: string): Promise<ManualReminderResult> {
    if (!this.sms.isConfigured) {
      throw new ServiceUnavailableException('The SMS gateway is not configured for this environment');
    }

    const db = withTenantContext(this.prisma, organizationId);
    const bill = await db.bill.findUnique({
      where: { id: billId },
      select: {
        id: true,
        type: true,
        chargeName: true,
        sourceRentBillId: true,
        amount: true,
        dueDate: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
        lease: {
          select: {
            tenant: { select: { firstName: true, contactNo: true } },
            unit: { select: { unitNo: true } },
          },
        },
      },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.sourceRentBillId) {
      throw new BadRequestException('Late fees are not chased by SMS.');
    }

    const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
    if (bill.amount.minus(paid).lessThanOrEqualTo(0)) {
      throw new BadRequestException('This bill is already settled, so there is nothing to chase.');
    }
    if (!normalizePhMobile(bill.lease.tenant.contactNo)) {
      throw new BadRequestException(
        `${bill.lease.tenant.contactNo} is not a mobile number an SMS can reach`,
      );
    }

    const today = dateOnlyToday();
    const stage = reminderStage(bill.dueDate, today) ?? MANUAL_STAGE;
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true },
    });

    const body = buildReminderBody(bill, organization.name, today);
    const result = await this.sms.sendSms(bill.lease.tenant.contactNo, body);
    const recipient = result.recipient ?? bill.lease.tenant.contactNo;

    await db.smsLog.create({
      data: {
        organizationId,
        billId: bill.id,
        reminderStage: stage,
        origin: SmsLogOrigin.MANUAL,
        recipient,
        body,
        status: result.ok ? SmsLogStatus.SENT : SmsLogStatus.FAILED,
        providerMessageId: result.providerMessageId,
        error: result.error,
      },
    });

    return { ok: result.ok, stage, recipient, body, error: result.error };
  }

  private async runForOrganization(organizationId: string, organizationName: string): Promise<number> {
    const db = withTenantContext(this.prisma, organizationId);
    const today = dateOnlyToday();

    const bills: ReminderBill[] = await db.bill.findMany({
      where: {
        status: BillStatus.UNPAID,
        dueDate: { lte: addDaysUtc(today, PRE_DUE_LEAD_DAYS) },
        sourceRentBillId: null,
      },
      select: {
        id: true,
        type: true,
        chargeName: true,
        amount: true,
        dueDate: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
        lease: {
          select: {
            tenant: { select: { firstName: true, contactNo: true } },
            unit: { select: { unitNo: true } },
          },
        },
      },
    });
    if (bills.length === 0) return 0;

    // One query instead of per-bill lookups: every stage already SENT.
    const sentLogs = await db.smsLog.findMany({
      where: {
        billId: { in: bills.map((bill) => bill.id) },
        reminderStage: { not: null },
        status: SmsLogStatus.SENT,
      },
      select: { billId: true, reminderStage: true },
    });
    const alreadySent = new Set(sentLogs.map((log) => `${log.billId}:${log.reminderStage}`));

    let sent = 0;
    for (const bill of bills) {
      const stage = reminderStage(bill.dueDate, today);
      if (!stage || alreadySent.has(`${bill.id}:${stage}`)) continue;
      // Silently skip numbers Semaphore can't deliver to — logging a FAILED
      // row every day for a landline would just be noise.
      if (!normalizePhMobile(bill.lease.tenant.contactNo)) continue;

      const body = buildReminderBody(bill, organizationName, today);
      const result = await this.sms.sendSms(bill.lease.tenant.contactNo, body);
      if (result.ok) sent += 1;

      await db.smsLog.create({
        data: {
          organizationId,
          billId: bill.id,
          reminderStage: stage,
          recipient: result.recipient ?? bill.lease.tenant.contactNo,
          body,
          status: result.ok ? SmsLogStatus.SENT : SmsLogStatus.FAILED,
          providerMessageId: result.providerMessageId,
          error: result.error,
        },
      });
    }
    return sent;
  }
}

/**
 * Summary only, ≤160 chars where the org name allows (one SMS credit). The
 * wording follows the actual calendar, not the stage name — a DUE stage that
 * fires late (server was off on the due date) still reads "overdue".
 */
export function buildReminderBody(bill: ReminderBill, organizationName: string, today: Date): string {
  const orgTag = organizationName.slice(0, 24);
  const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
  const outstanding = bill.amount.minus(paid);
  const amount = formatMoney(outstanding.lessThan(0) ? new Prisma.Decimal(0) : outstanding);
  const label = billLabel(bill);
  const unit = bill.lease.unit.unitNo;
  const name = bill.lease.tenant.firstName;
  const due = formatShortDate(bill.dueDate);
  const daysOverdue = diffDaysUtc(bill.dueDate, today);

  if (daysOverdue > 0) {
    return `[${orgTag}] Hi ${name}, PHP ${amount} ${label} for Unit ${unit} is ${daysOverdue} day${daysOverdue === 1 ? '' : 's'} overdue (due ${due}). Pls settle ASAP. Thank you!`;
  }
  const when = daysOverdue === 0 ? `due today (${due})` : `due ${due}`;
  return `[${orgTag}] Hi ${name}, PHP ${amount} ${label} for Unit ${unit} is ${when}. Pls settle on/before the due date. Thank you!`;
}

function formatMoney(value: Prisma.Decimal): string {
  return Number(value.toFixed(2)).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatShortDate(date: Date): string {
  return date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

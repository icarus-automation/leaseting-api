import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { CONFIRMED_PAYMENT_WHERE } from '../../common/constants/confirmed-payment.const';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { SmsService } from '../../core/sms/sms.service';
import {
  DelinquencyBill,
  DelinquencyReport,
  REMINDER_ATTRIBUTION_DAYS,
  ReminderLog,
  buildEffectiveness,
  buildProfiles,
} from './delinquency.util';
import { DelinquencyQueryDTO } from './dto/delinquency-query.dto';
import { resolveAsOf } from './receivables.service';
import { billMemo, fullName, toDateOnly, unitLabel } from './report-format.util';

@Injectable()
export class DelinquencyService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly sms: SmsService,
  ) {}

  async getReport(query: DelinquencyQueryDTO): Promise<DelinquencyReport> {
    const asOf = resolveAsOf(query.asOf);
    const windowFrom = monthsBefore(asOf, query.months);

    const bills = await this.billsSince(windowFrom, query.propertyId);
    const logs = await this.reminderLogs(bills);

    // Profiles judge behaviour, so they only see bills that have actually come
    // due. Effectiveness also needs the not-yet-due ones: a PRE_DUE text goes
    // out three days early, and dropping its bill would score that stage at
    // zero for the one job it exists to do.
    const matured = bills.filter((bill) => bill.dueDate <= asOf);
    const tenants = buildProfiles(matured, logs, asOf);

    return {
      asOf: toDateOnly(asOf),
      windowFrom: toDateOnly(windowFrom),
      months: query.months,
      tenants,
      effectiveness: buildEffectiveness(bills, logs),
      effectivenessWindowDays: REMINDER_ATTRIBUTION_DAYS,
      totals: {
        tenantCount: tenants.length,
        chronicCount: tenants.filter((tenant) => tenant.tier === 'chronic').length,
        criticalCount: tenants.filter((tenant) => tenant.tier === 'critical').length,
        openOverdue: tenants
          .reduce((sum, tenant) => sum.plus(tenant.openOverdueAmount), new Prisma.Decimal(0))
          .toFixed(2),
        remindersSent: tenants.reduce((count, tenant) => count + tenant.remindersSent, 0),
      },
      smsEnabled: this.sms.isConfigured,
    };
  }

  /** Every bill due since the window opened, with the payments that settled it. */
  private async billsSince(windowFrom: Date, propertyId?: string): Promise<DelinquencyBill[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: {
        dueDate: { gte: windowFrom },
        ...(propertyId ? { lease: { unit: { propertyId } } } : {}),
      },
      select: {
        id: true,
        type: true,
        amount: true,
        dueDate: true,
        notes: true,
        billingPeriod: true,
        payments: { where: CONFIRMED_PAYMENT_WHERE, select: { amount: true, paidOn: true } },
        lease: {
          select: {
            tenant: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
            unit: { select: { unitNo: true, property: { select: { name: true } } } },
          },
        },
      },
    });

    return bills.map((bill) => ({
      billId: bill.id,
      tenantId: bill.lease.tenant.id,
      tenantName: fullName(bill.lease.tenant),
      contactNo: bill.lease.tenant.contactNo,
      unitLabel: unitLabel(bill.lease.unit.unitNo, bill.lease.unit.property.name),
      billLabel: billMemo(bill.type, bill.billingPeriod, bill.notes),
      dueDate: bill.dueDate,
      amount: bill.amount,
      payments: bill.payments,
    }));
  }

  /**
   * The ladder's trail for those same bills. The tenant and the bill's own
   * description are resolved from the bills already in hand rather than
   * re-joined through the log, which keeps one description per bill across
   * both halves of the report.
   */
  private async reminderLogs(bills: DelinquencyBill[]): Promise<ReminderLog[]> {
    if (bills.length === 0) return [];
    const byBillId = new Map(bills.map((bill) => [bill.billId, bill]));

    const logs = await this.tenantPrisma.client.smsLog.findMany({
      where: { billId: { in: [...byBillId.keys()] }, reminderStage: { not: null } },
      select: {
        id: true,
        billId: true,
        reminderStage: true,
        status: true,
        origin: true,
        createdAt: true,
      },
    });

    return logs.map((log) => {
      const bill = log.billId ? byBillId.get(log.billId) : undefined;
      return {
        id: log.id,
        billId: log.billId,
        tenantId: bill?.tenantId ?? null,
        // `reminderStage: { not: null }` guarantees the stage; the fallback
        // only exists to satisfy the nullable column type.
        stage: log.reminderStage ?? 'DUE',
        status: log.status,
        origin: log.origin,
        sentAt: log.createdAt,
        billLabel: bill?.billLabel ?? 'Bill',
      };
    });
  }
}

function monthsBefore(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, date.getUTCDate()));
}

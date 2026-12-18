import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NOT_CANCELLED } from '../bills/bill-cancellation';
import { billSourceUnit, billSourceUnitSelect, billSourceUnitWhere } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_WHERE } from '../bills/confirmed-payment.const';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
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
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getReport(query: DelinquencyQueryDTO): Promise<DelinquencyReport> {
    const asOf = resolveAsOf(query.asOf);
    const windowFrom = monthsBefore(asOf, query.months);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);

    const bills = await this.billsSince(windowFrom, scope, query.propertyId);
    const logs = await this.reminderLogs(bills);

    const matured = bills.filter((bill) => bill.dueDate <= asOf);
    const residents = buildProfiles(matured, logs, asOf);

    return {
      asOf: toDateOnly(asOf),
      windowFrom: toDateOnly(windowFrom),
      months: query.months,
      residents,
      effectiveness: buildEffectiveness(bills, logs),
      effectivenessWindowDays: REMINDER_ATTRIBUTION_DAYS,
      totals: {
        residentCount: residents.length,
        chronicCount: residents.filter((resident) => resident.tier === 'chronic').length,
        criticalCount: residents.filter((resident) => resident.tier === 'critical').length,
        openOverdue: residents
          .reduce((sum, resident) => sum.plus(resident.openOverdueAmount), new Prisma.Decimal(0))
          .toFixed(2),
        remindersSent: residents.reduce((count, resident) => count + resident.remindersSent, 0),
      },
      smsEnabled: this.sms.isConfigured,
    };
  }

  private async billsSince(windowFrom: Date, scope: PropertyScope, propertyId?: string): Promise<DelinquencyBill[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({
        dueDate: { gte: windowFrom },
        ...NOT_CANCELLED,
        ...(propertyId ? billSourceUnitWhere({ propertyId }) : {}),
      }),
      select: {
        id: true,
        type: true,
        amount: true,
        dueDate: true,
        notes: true,
        billingPeriod: true,
        payments: { where: CONFIRMED_PAYMENT_WHERE, select: { amount: true, paidOn: true } },
        resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
        ...billSourceUnitSelect({ unitNo: true, property: { select: { name: true } } }),
      },
    });

    return bills.map((bill) => {
      const unit = billSourceUnit(bill);
      return {
        billId: bill.id,
        residentId: bill.resident.id,
        residentName: fullName(bill.resident),
        contactNo: bill.resident.contactNo,
        unitLabel: unitLabel(unit.unitNo, unit.property.name),
        billLabel: billMemo(bill.type, bill.billingPeriod, bill.notes),
        dueDate: bill.dueDate,
        amount: bill.amount,
        payments: bill.payments,
      };
    });
  }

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
        residentId: bill?.residentId ?? null,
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

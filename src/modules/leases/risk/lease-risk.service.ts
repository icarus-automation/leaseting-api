import { Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { NOT_CANCELLED } from '../../bills/bill-cancellation';
import { CONFIRMED_PAYMENT_WHERE } from '../../bills/confirmed-payment.const';
import { dateOnlyToday, daysBetweenUtc } from '../../../common/utils/date.util';
import { PropertyScope } from '../../../core/auth/property-scope';
import { PropertyScopeService } from '../../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { fetchResidentArrears } from '../../reports/resident-arrears.query';
import {
  ConsumptionEvent,
  ConsumptionSignals,
  PaymentSignals,
  RentEvent,
  readConsumptionSignals,
  readPaymentSignals,
} from './payment-behaviour.util';
import {
  BandedPayment,
  BandedRetention,
  RENEWAL_WINDOW_DAYS,
  bandPayment,
  bandRetention,
} from './risk-band.util';

const RENT_HISTORY_LIMIT = 12;
const CONSUMPTION_HISTORY_LIMIT = 6;

export interface ResidentRiskProfile {
  residentId: string;
  leaseId: string | null;
  payment: BandedPayment;
  retention: BandedRetention | null;
  signals: {
    payment: PaymentSignals;
    consumption: ConsumptionSignals;
    outstandingBalance: string;
    maxDaysOverdue: number;
    monthlyRent: string;
    tenureMonths: number;
    priorLeaseCount: number;
  };
  asOf: Date;
}

@Injectable()
export class LeaseRiskService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  /** Read from the caller's properties only, like the resident's record. */
  async getResidentRisk(residentId: string): Promise<ResidentRiskProfile> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();

    const resident = await this.tenantPrisma.client.resident.findFirst({
      where: { id: residentId },
      select: {
        id: true,
        leases: {
          where: scope.leaseWhere(),
          orderBy: { startDate: 'desc' },
          select: {
            id: true,
            startDate: true,
            endDate: true,
            monthlyRent: true,
            terminatedAt: true,
          },
        },
      },
    });
    if (!resident) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(residentId);

    const current = currentLease(resident.leases, today);
    const arrears = await fetchResidentArrears(this.tenantPrisma.client, {
      asOf: today,
      residentIds: [residentId],
      propertyScope: scope,
    });
    const owed = arrears.get(residentId);
    const outstandingBalance = owed?.balance ?? new Prisma.Decimal(0);

    const [rentEvents, consumptionEvents] = await Promise.all([
      this.readRentHistory(residentId, scope),
      this.readConsumptionHistory(residentId, scope),
    ]);

    const paymentSignals = readPaymentSignals(rentEvents, today);
    const consumptionSignals = readConsumptionSignals(consumptionEvents);

    const payment = bandPayment(
      {
        signals: paymentSignals,
        maxDaysOverdue: owed?.maxDaysOverdue ?? 0,
        outstandingBalance: outstandingBalance.toNumber(),
        monthlyRent: current ? current.monthlyRent.toNumber() : 0,
      },
      consumptionSignals,
    );

    const priorLeaseCount = current
      ? resident.leases.filter((lease) => lease.startDate < current.startDate).length
      : 0;

    const retention = current
      ? bandRetention({
          daysToLeaseEnd: daysBetweenUtc(today, current.endDate),
          paymentBand: payment.band,
          priorLeaseCount,
          tenureMonths: monthsBetween(current.startDate, today),
          abandonmentWatch: payment.abandonmentWatch,
        })
      : null;

    return {
      residentId,
      leaseId: current?.id ?? null,
      payment,
      retention,
      signals: {
        payment: paymentSignals,
        consumption: consumptionSignals,
        outstandingBalance: outstandingBalance.toFixed(2),
        maxDaysOverdue: owed?.maxDaysOverdue ?? 0,
        monthlyRent: current ? current.monthlyRent.toFixed(2) : '0.00',
        tenureMonths: current ? monthsBetween(current.startDate, today) : 0,
        priorLeaseCount,
      },
      asOf: today,
    };
  }

  private async readRentHistory(residentId: string, scope: PropertyScope): Promise<RentEvent[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({ residentId, type: BillType.RENT, ...NOT_CANCELLED }),
      orderBy: { dueDate: 'desc' },
      take: RENT_HISTORY_LIMIT,
      select: {
        dueDate: true,
        status: true,
        payments: { where: CONFIRMED_PAYMENT_WHERE, orderBy: { paidOn: 'desc' }, take: 1, select: { paidOn: true } },
      },
    });

    return bills.map((bill) => ({
      dueDate: bill.dueDate,
      settledOn: bill.status === BillStatus.PAID ? (bill.payments[0]?.paidOn ?? null) : null,
    }));
  }

  private async readConsumptionHistory(residentId: string, scope: PropertyScope): Promise<ConsumptionEvent[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({
        residentId,
        type: { in: [BillType.ELECTRICITY, BillType.WATER] },
        utilityDetail: { not: Prisma.DbNull },
        ...NOT_CANCELLED,
      }),
      orderBy: { dueDate: 'desc' },
      take: CONSUMPTION_HISTORY_LIMIT,
      select: { dueDate: true, utilityDetail: true },
    });

    return bills.flatMap((bill) => {
      const consumption = readConsumption(bill.utilityDetail);
      return consumption === null ? [] : [{ periodStart: bill.dueDate, consumption }];
    });
  }
}

function currentLease<T extends { startDate: Date; endDate: Date; terminatedAt: Date | null }>(
  leases: T[],
  today: Date,
): T | null {
  const active = leases.find(
    (lease) => lease.terminatedAt === null && lease.startDate <= today && lease.endDate >= today,
  );
  return active ?? leases[0] ?? null;
}

function monthsBetween(from: Date, to: Date): number {
  const months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  return Math.max(0, to.getUTCDate() >= from.getUTCDate() ? months : months - 1);
}

function readConsumption(detail: Prisma.JsonValue): number | null {
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;

  const record = detail as Record<string, unknown>;
  const previous = Number(record.previousReading);
  const present = Number(record.presentReading);
  if (!Number.isFinite(previous) || !Number.isFinite(present)) return null;

  const consumed = present - previous;
  return consumed < 0 ? null : consumed;
}

export { RENEWAL_WINDOW_DAYS };

import { Injectable } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { dateOnlyToday, manilaDay, manilaDayRange } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { billBalance } from '../bills/bill-balance';
import { billSourceUnitSelect, billSourceUnitWhere } from '../bills/bill-source';
import { passPaymentsWhere } from '../parking-overview/parking-collections.util';
import { passBillReviewReason, passCovers } from '../parking-passes/parking-pass.util';
import { ActivePassesQueryDTO, UnpaidPassBillsQueryDTO } from './dto/parking-pass-report-query.dto';
import { ParkingReportQueryDTO } from './dto/parking-report-query.dto';
import {
  ActivePassesReport,
  DEFAULT_EXPIRING_WITHIN_DAYS,
  OpenPassBill,
  ParkingPassPaymentsReport,
  PassMoneyEntry,
  PassMoneyTotals,
  PassResident,
  UnpaidPassBillsReport,
  buildActivePassesReport,
  buildParkingPassPaymentsReport,
  buildUnpaidPassBillsReport,
  passMoneyNet,
  passPaymentSource,
} from './parking-pass-reports.util';
import { resolveParkingReportWindow } from './parking-report-window';
import { fullName } from './report-format.util';

const ZERO = new Prisma.Decimal(0);

const residentSourceSelect = {
  lease: { select: { resident: { select: { id: true, firstName: true, lastName: true } }, unit: { select: { unitNo: true } } } },
  ownership: {
    select: { resident: { select: { id: true, firstName: true, lastName: true } }, unit: { select: { unitNo: true } } },
  },
} satisfies Prisma.ParkingPassSelect;

const passPaymentSelect = {
  id: true,
  amount: true,
  method: true,
  destinationName: true,
  billId: true,
  shiftId: true,
  periodStart: true,
  periodEnd: true,
  paidAt: true,
  createdAt: true,
  takenBy: { select: { id: true, name: true } },
  pass: {
    select: {
      id: true,
      plateDisplay: true,
      holderName: true,
      propertyId: true,
      property: { select: { name: true } },
      vehicleType: { select: { name: true } },
    },
  },
} satisfies Prisma.ParkingPassPaymentSelect;

type PassPaymentRow = Prisma.ParkingPassPaymentGetPayload<{ select: typeof passPaymentSelect }>;

type ResidentSource = {
  resident: { id: string; firstName: string; lastName: string };
  unit: { unitNo: string };
} | null;

@Injectable()
export class ParkingPassReportsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getActivePasses(query: ActivePassesQueryDTO, today = dateOnlyToday()): Promise<ActivePassesReport> {
    const scope = await this.scopeFor(query.propertyId);
    const passes = await this.tenantPrisma.client.parkingPass.findMany({
      where: scope.parkingPassWhere({ endedAt: null, ...(query.propertyId && { propertyId: query.propertyId }) }),
      select: {
        id: true,
        plateDisplay: true,
        holderName: true,
        holderContact: true,
        paidUntil: true,
        autoRenew: true,
        leaseId: true,
        ownershipId: true,
        propertyId: true,
        property: { select: { name: true, parkingPassSettings: { select: { graceDays: true } } } },
        vehicleType: { select: { name: true } },
        ...residentSourceSelect,
      },
    });

    return buildActivePassesReport(
      passes.map((pass) => ({
        id: pass.id,
        plateDisplay: pass.plateDisplay,
        vehicleTypeName: pass.vehicleType.name,
        holderName: pass.holderName,
        holderContact: pass.holderContact,
        propertyId: pass.propertyId,
        propertyName: pass.property.name,
        paidUntil: pass.paidUntil,
        graceDays: pass.property.parkingPassSettings?.graceDays ?? 0,
        autoRenew: pass.autoRenew && (pass.leaseId !== null || pass.ownershipId !== null),
        leaseId: pass.leaseId,
        ownershipId: pass.ownershipId,
        resident: toResident(pass.lease ?? pass.ownership),
      })),
      today,
      query.withinDays ?? DEFAULT_EXPIRING_WITHIN_DAYS,
    );
  }

  async getPassPayments(query: ParkingReportQueryDTO): Promise<ParkingPassPaymentsReport> {
    const window = resolveParkingReportWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);
    const scope = await this.propertyScope.assertParkingFilter(query);
    return buildParkingPassPaymentsReport(await this.getPassMoney(scope, query, start, end), window);
  }

  /**
   * Pass payments and refunds made in `[start, end)`, a payment by the day it was paid,
   * as the parking revenue trends date it. A terminal filter keeps the
   * payments taken on that terminal's shifts, so office and bill payments drop out.
   */
  async getPassMoney(
    scope: PropertyScope,
    filter: PassMoneyFilter,
    start: Date,
    end: Date,
  ): Promise<PassMoneyEntry[]> {
    const where = passMoneyWhere(scope, filter, start, end);
    const [payments, refunds] = await Promise.all([
      this.tenantPrisma.client.parkingPassPayment.findMany({
        where: where.payments,
        select: passPaymentSelect,
      }),
      this.tenantPrisma.client.parkingPassRefund.findMany({
        where: where.refunds,
        select: {
          id: true,
          amount: true,
          reason: true,
          createdAt: true,
          refundedBy: { select: { id: true, name: true } },
          payment: { select: passPaymentSelect },
        },
      }),
    ]);

    return [
      ...payments.map((payment) => ({
        ...passMoneyBase(payment),
        id: payment.id,
        kind: 'payment' as const,
        at: payment.paidAt,
        recordedAt: payment.createdAt,
        amount: payment.amount,
        takerId: payment.takenBy.id,
        takerName: payment.takenBy.name,
        reason: null,
      })),
      ...refunds.map((refund) => ({
        ...passMoneyBase(refund.payment),
        id: refund.id,
        kind: 'refund' as const,
        at: refund.createdAt,
        recordedAt: refund.createdAt,
        amount: refund.amount,
        takerId: refund.refundedBy.id,
        takerName: refund.refundedBy.name,
        reason: refund.reason,
      })),
    ];
  }

  /** What `getPassMoney` adds up to, without loading its rows. */
  async getPassMoneyTotals(
    scope: PropertyScope,
    filter: PassMoneyFilter,
    start: Date,
    end: Date,
  ): Promise<PassMoneyTotals> {
    const where = passMoneyWhere(scope, filter, start, end);
    const [payments, refunds] = await Promise.all([
      this.tenantPrisma.client.parkingPassPayment.aggregate({
        where: where.payments,
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.tenantPrisma.client.parkingPassRefund.aggregate({
        where: where.refunds,
        _count: { _all: true },
        _sum: { amount: true },
      }),
    ]);
    return passMoneyNet(
      { count: payments._count._all, amount: payments._sum.amount ?? ZERO },
      { count: refunds._count._all, amount: refunds._sum.amount ?? ZERO },
    );
  }

  async getUnpaidPassBills(query: UnpaidPassBillsQueryDTO, today = dateOnlyToday()): Promise<UnpaidPassBillsReport> {
    const scope = await this.scopeFor(query.propertyId);
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({
        type: BillType.PARKING_PASS,
        status: BillStatus.UNPAID,
        parkingPassId: { not: null },
        ...(query.propertyId && billSourceUnitWhere({ propertyId: query.propertyId })),
      }),
      select: {
        id: true,
        amount: true,
        dueDate: true,
        billingPeriod: true,
        leaseId: true,
        ownershipId: true,
        resident: { select: { id: true, firstName: true, lastName: true } },
        ...billSourceUnitSelect({ unitNo: true }),
        payments: { select: { amount: true, voidedAt: true } },
        _count: { select: { submissions: true } },
        parkingPass: {
          select: {
            id: true,
            plateDisplay: true,
            holderName: true,
            paidUntil: true,
            endedAt: true,
            autoRenew: true,
            payments: { select: { periodStart: true, periodEnd: true, anchorDay: true, billId: true } },
            propertyId: true,
            property: { select: { name: true, parkingPassSettings: { select: { graceDays: true } } } },
            vehicleType: { select: { name: true } },
          },
        },
      },
    });

    const rows: OpenPassBill[] = bills.flatMap((bill) => {
      const pass = bill.parkingPass;
      if (!pass) return [];
      const unit = bill.lease?.unit ?? bill.ownership?.unit;
      const { paid, balance } = billBalance({
        amount: bill.amount,
        payments: bill.payments.filter((payment) => payment.voidedAt === null),
      });
      return [
        {
          id: bill.id,
          amount: bill.amount,
          paidAmount: paid,
          balance,
          dueDate: bill.dueDate,
          billingPeriod: bill.billingPeriod,
          leaseId: bill.leaseId,
          ownershipId: bill.ownershipId,
          resident: { id: bill.resident.id, name: fullName(bill.resident), unitNo: unit?.unitNo ?? '' },
          propertyId: pass.propertyId,
          propertyName: pass.property.name,
          passId: pass.id,
          plateDisplay: pass.plateDisplay,
          vehicleTypeName: pass.vehicleType.name,
          holderName: pass.holderName,
          paidUntil: pass.paidUntil,
          passEnded: pass.endedAt !== null,
          passValid:
            pass.endedAt === null && passCovers(pass.paidUntil, pass.property.parkingPassSettings?.graceDays ?? 0, today),
          reviewReason: passBillReviewReason(
            {
              id: bill.id,
              billingPeriod: bill.billingPeriod ?? bill.dueDate,
              dueDate: bill.dueDate,
              hasActivity: bill.payments.length > 0 || bill._count.submissions > 0,
            },
            { endDay: pass.endedAt && manilaDay(pass.endedAt), autoRenew: pass.autoRenew, paid: pass.payments },
            today,
          ),
        },
      ];
    });
    return buildUnpaidPassBillsReport(rows, today);
  }

  private async scopeFor(propertyId: string | undefined): Promise<PropertyScope> {
    const scope = await this.propertyScope.resolve();
    if (propertyId) scope.assertIncludes(propertyId);
    return scope;
  }
}

interface PassMoneyFilter {
  propertyId?: string;
  terminalId?: string;
}

function passMoneyWhere(scope: PropertyScope, filter: PassMoneyFilter, start: Date, end: Date) {
  const payment = passPaymentsWhere(scope, filter);
  const window = { gte: start, lt: end };
  return {
    payments: { AND: [payment, { paidAt: window }] } satisfies Prisma.ParkingPassPaymentWhereInput,
    refunds: { createdAt: window, payment } satisfies Prisma.ParkingPassRefundWhereInput,
  };
}

function passMoneyBase(payment: PassPaymentRow) {
  return {
    method: payment.method,
    destinationName: payment.destinationName,
    source: passPaymentSource(payment),
    paymentId: payment.id,
    billId: payment.billId,
    passId: payment.pass.id,
    plateDisplay: payment.pass.plateDisplay,
    holderName: payment.pass.holderName,
    vehicleTypeName: payment.pass.vehicleType.name,
    propertyId: payment.pass.propertyId,
    propertyName: payment.pass.property.name,
    periodStart: payment.periodStart,
    periodEnd: payment.periodEnd,
  };
}

function toResident(source: ResidentSource): PassResident | null {
  if (!source) return null;
  return { id: source.resident.id, name: fullName(source.resident), unitNo: source.unit.unitNo };
}

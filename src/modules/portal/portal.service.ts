import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BillStatus, PaymentSubmissionStatus, Prisma } from '@prisma/client';
import { hashPassword, verifyPassword } from 'better-auth/crypto';

import { NOT_CANCELLED } from '../bills/bill-cancellation';
import { billBalance } from '../bills/bill-balance';
import { billSourceUnit, billSourceUnitSelect } from '../bills/bill-source';
import { billDisplay } from '../bills/bill-type-labels.const';
import {
  CONFIRMED_PAYMENT_AMOUNT_SELECT,
  CONFIRMED_PAYMENT_SETTLEMENT_SELECT,
} from '../bills/confirmed-payment.const';
import { passCovers } from '../parking-passes/parking-pass.util';
import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { PAYMENT_DESTINATION_INCLUDE } from '../bills/bill-settlement';
import { toPaymentResponse, type PaymentResponse } from '../bills/payments.service';
import {
  PaymentDestinationsService,
  ResidentDestinationResponse,
  toResidentDestinationResponse,
} from '../payment-destinations/payment-destinations.service';
import {
  PaymentSubmissionResponse,
  PaymentSubmissionsService,
  toSubmissionResponse,
} from '../payment-submissions/payment-submissions.service';
import { PortalPrivacyStatus, PrivacyConsentsService } from '../privacy/privacy-consents.service';
import { PortalDepositsResponse, readPortalDeposits } from '../deposits/portal-deposits';
import {
  PortalPaymentReceipt,
  RECEIPT_BILL_SELECT,
  RECEIPT_ORGANIZATION_SELECT,
  toPaymentReceipt,
} from './receipts/payment-receipt';
import { FilterPortalBillsDTO } from './dto/filter-portal-bills.dto';
import { PortalAccountContext } from './portal-session.service';

export interface PortalMeResponse {
  residentId: string;
  firstName: string;
  lastName: string;
  email: string;
  role: 'resident';
  organization: { id: string; name: string; logo: string | null };
  /** The current privacy notice. Residence Care asks for agreement while consentRequired is true. */
  privacyNotice: PortalPrivacyStatus;
  residence: ({
    leaseId: string;
    propertyId: string;
    propertyName: string;
    unitId: string;
    unitNo: string;
  } | {
    ownershipId: string;
    startDate: Date;
    propertyId: string;
    propertyName: string;
    unitId: string;
    unitNo: string;
  }) | null;
}

export interface PortalDashboardResponse {
  totalBalance: string;
  overdueCount: number;
  pendingSubmissionCount: number;
  nextDue: {
    billId: string;
    type: string;
    dueDate: Date;
    balance: string;
  } | null;
}

/** A pass linked to the resident's lease or ownership. Open bills are paid through the portal bill routes. */
export interface PortalParkingPassResponse {
  id: string;
  plateDisplay: string;
  holderName: string;
  vehicleTypeName: string;
  propertyName: string;
  paidUntil: string;
  graceDays: number;
  valid: boolean;
  autoRenew: boolean;
  endedAt: Date | null;
  openBills: { id: string; amount: string; balance: string; dueDate: string }[];
}

/** A confirmed payment in the tenant's history, with the bill it paid as the tenant knows it. */
export type PortalPaymentResponse = PaymentResponse & {
  bill: { id: string; type: string; chargeName: string | null; label: string; isDeposit: boolean };
};

export type PortalPaymentDetailResponse = PortalPaymentResponse & { receipt: PortalPaymentReceipt };

/** Latest confirmed payment date. Null when the bill has no confirmed payment. */
export function latestConfirmedPaidOn(payments: { paidOn: Date }[]): Date | null {
  return payments.reduce<Date | null>((latest, payment) => {
    if (!latest || payment.paidOn > latest) return payment.paidOn;
    return latest;
  }, null);
}

@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly submissions: PaymentSubmissionsService,
    private readonly destinations: PaymentDestinationsService,
    private readonly privacyConsents: PrivacyConsentsService,
  ) {}

  async getMe(ctx: PortalAccountContext): Promise<PortalMeResponse> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: ctx.organizationId },
      select: { id: true, name: true, logo: true },
    });
    if (!organization) throw new NotFoundException('Organization not found');

    const today = dateOnlyToday();
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: {
        residentId: ctx.residentId,
        terminatedAt: null,
        startDate: { lte: today },
        endDate: { gte: today },
      },
      orderBy: { startDate: 'desc' },
      select: {
        id: true,
        unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
      },
    });
    const ownership = lease
      ? null
      : await this.tenantPrisma.client.unitOwnership.findFirst({
          where: { residentId: ctx.residentId, startDate: { lte: today }, endDate: null },
          orderBy: { startDate: 'desc' },
          select: {
            id: true,
            startDate: true,
            unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
          },
        });

    return {
      residentId: ctx.residentId,
      firstName: ctx.firstName,
      lastName: ctx.lastName,
      email: ctx.email,
      role: 'resident',
      organization,
      privacyNotice: await this.privacyConsents.getPortalStatus(ctx),
      residence: lease
        ? {
            leaseId: lease.id,
            propertyId: lease.unit.property.id,
            propertyName: lease.unit.property.name,
            unitId: lease.unit.id,
            unitNo: lease.unit.unitNo,
          }
        : ownership
          ? {
              ownershipId: ownership.id,
              startDate: ownership.startDate,
              propertyId: ownership.unit.property.id,
              propertyName: ownership.unit.property.name,
              unitId: ownership.unit.id,
              unitNo: ownership.unit.unitNo,
            }
          : null,
    };
  }

  async changePassword(
    ctx: PortalAccountContext,
    currentPassword: string,
    newPassword: string,
    currentSessionId: string,
  ): Promise<{ ok: true }> {
    const account = await this.prisma.account.findFirst({
      where: { userId: ctx.userId, providerId: 'credential' },
    });
    if (!account?.password) throw new BadRequestException('Password sign-in is not available');

    const valid = await verifyPassword({ hash: account.password, password: currentPassword });
    if (!valid) throw new BadRequestException('Current password is incorrect');

    await runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      await tx.account.update({
        where: { id: account.id },
        data: { password: await hashPassword(newPassword) },
      });
      if (currentSessionId) {
        await tx.session.deleteMany({
          where: { userId: ctx.userId, id: { not: currentSessionId } },
        });
      }
    });

    return { ok: true };
  }

  async getDashboard(ctx: PortalAccountContext): Promise<PortalDashboardResponse> {
    const today = dateOnlyToday();
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: { residentId: ctx.residentId, status: BillStatus.UNPAID },
      select: {
        id: true,
        type: true,
        amount: true,
        dueDate: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
      },
      orderBy: { dueDate: 'asc' },
    });

    let total = new Prisma.Decimal(0);
    let overdueCount = 0;
    let nextDue: PortalDashboardResponse['nextDue'] = null;

    for (const bill of bills) {
      const { balance } = billBalance(bill);
      if (balance.isZero()) continue;
      total = total.plus(balance);
      if (bill.dueDate < today) overdueCount += 1;
      if (!nextDue) {
        nextDue = { billId: bill.id, type: bill.type, dueDate: bill.dueDate, balance: balance.toFixed(2) };
      }
    }

    const pendingSubmissionCount = await this.tenantPrisma.client.paymentSubmission.count({
      where: { residentId: ctx.residentId, status: PaymentSubmissionStatus.PENDING_REVIEW },
    });

    return {
      totalBalance: total.toFixed(2),
      overdueCount,
      pendingSubmissionCount,
      nextDue,
    };
  }

  /** Open passes first, then ended ones, latest paid-through date first. */
  async getParkingPasses(ctx: PortalAccountContext, today = dateOnlyToday()): Promise<PortalParkingPassResponse[]> {
    const passes = await this.tenantPrisma.client.parkingPass.findMany({
      where: { OR: [{ lease: { residentId: ctx.residentId } }, { ownership: { residentId: ctx.residentId } }] },
      orderBy: [{ endedAt: { sort: 'desc', nulls: 'first' } }, { paidUntil: 'desc' }],
      select: {
        id: true,
        plateDisplay: true,
        holderName: true,
        paidUntil: true,
        endedAt: true,
        autoRenew: true,
        property: { select: { name: true, parkingPassSettings: { select: { graceDays: true } } } },
        vehicleType: { select: { name: true } },
        bills: {
          where: { status: BillStatus.UNPAID, residentId: ctx.residentId },
          orderBy: { dueDate: 'asc' },
          select: { id: true, amount: true, dueDate: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
        },
      },
    });

    return passes.map((pass) => {
      const graceDays = pass.property.parkingPassSettings?.graceDays ?? 0;
      return {
        id: pass.id,
        plateDisplay: pass.plateDisplay,
        holderName: pass.holderName,
        vehicleTypeName: pass.vehicleType.name,
        propertyName: pass.property.name,
        paidUntil: pass.paidUntil.toISOString().slice(0, 10),
        graceDays,
        valid: pass.endedAt === null && passCovers(pass.paidUntil, graceDays, today),
        autoRenew: pass.endedAt === null && pass.autoRenew,
        endedAt: pass.endedAt,
        openBills: pass.bills.map((bill) => ({
          id: bill.id,
          amount: bill.amount.toFixed(2),
          balance: billBalance(bill).balance.toFixed(2),
          dueDate: bill.dueDate.toISOString().slice(0, 10),
        })),
      };
    });
  }

  async getBills(ctx: PortalAccountContext, query: FilterPortalBillsDTO): Promise<PaginatedResponse<unknown>> {
    // Cancelled bills are never shown to residents: Residence Care knows only unpaid and paid.
    const where: Prisma.BillWhereInput = {
      residentId: ctx.residentId,
      ...(query.status ? { status: query.status } : NOT_CANCELLED),
      ...(query.type && { type: query.type }),
    };

    const [bills, total] = await Promise.all([
      this.tenantPrisma.client.bill.findMany({
        where,
        orderBy: { dueDate: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          payments: CONFIRMED_PAYMENT_SETTLEMENT_SELECT,
          submissions: {
            orderBy: { createdAt: 'desc' },
            select: { id: true, status: true, amount: true },
            take: 1,
          },
        },
      }),
      this.tenantPrisma.client.bill.count({ where }),
    ]);

    return toPaginated(
      bills.map((bill) => {
        const { paid: paidAmount, balance } = billBalance(bill);
        const latestSubmission = bill.submissions[0] ?? null;
        return {
          id: bill.id,
          type: bill.type,
          ...billDisplay(bill),
          amount: bill.amount,
          paidAmount,
          balance,
          dueDate: bill.dueDate,
          status: bill.status,
          paidAt: bill.paidAt,
          isDeposit: bill.isDeposit,
          settledOn: latestConfirmedPaidOn(bill.payments),
          notes: bill.notes,
          latestSubmission,
          pendingSubmission:
            latestSubmission?.status === PaymentSubmissionStatus.PENDING_REVIEW ? latestSubmission : null,
        };
      }),
      total,
      query,
    );
  }

  async getBill(ctx: PortalAccountContext, billId: string) {
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id: billId, residentId: ctx.residentId, ...NOT_CANCELLED },
      include: {
        payments: { orderBy: { paidOn: 'desc' }, include: PAYMENT_DESTINATION_INCLUDE },
        submissions: {
          orderBy: { createdAt: 'desc' },
          include: { payment: { include: PAYMENT_DESTINATION_INCLUDE } },
        },
        lease: {
          select: {
            id: true,
            rentCharges: true,
            unit: { select: { unitNo: true, property: { select: { id: true, name: true } } } },
          },
        },
        ownership: {
          select: {
            id: true,
            startDate: true,
            unit: { select: { unitNo: true, property: { select: { id: true, name: true } } } },
          },
        },
      },
    });
    if (!bill) throw new NotFoundException('Bill not found');

    const confirmed = bill.payments.filter((payment) => payment.voidedAt === null);
    const { paid: paidAmount, balance } = billBalance({ amount: bill.amount, payments: confirmed });

    return {
      id: bill.id,
      type: bill.type,
      ...billDisplay(bill),
      amount: bill.amount,
      paidAmount,
      balance,
      dueDate: bill.dueDate,
      status: bill.status,
      paidAt: bill.paidAt,
      isDeposit: bill.isDeposit,
      notes: bill.notes,
      utilityDetail: bill.utilityDetail,
      ...(bill.lease ? { lease: bill.lease } : { ownership: bill.ownership }),
      payments: confirmed.map(toPaymentResponse),
      submissions: bill.submissions.map((row) => toSubmissionResponse(row)),
    };
  }

  async getDestinationsForBill(ctx: PortalAccountContext, billId: string): Promise<ResidentDestinationResponse[]> {
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id: billId, residentId: ctx.residentId, ...NOT_CANCELLED },
      select: billSourceUnitSelect({ propertyId: true }),
    });
    if (!bill) throw new NotFoundException('Bill not found');
    const destinations = await this.destinations.getEffectiveDestinations(billSourceUnit(bill).propertyId);
    return destinations.map(toResidentDestinationResponse);
  }

  async getSubmissions(ctx: PortalAccountContext): Promise<PaymentSubmissionResponse[]> {
    const rows = await this.tenantPrisma.client.paymentSubmission.findMany({
      where: { residentId: ctx.residentId, bill: NOT_CANCELLED },
      orderBy: { createdAt: 'desc' },
      include: {
        resident: { select: { id: true, firstName: true, lastName: true } },
        bill: {
          select: {
            id: true,
            type: true,
            amount: true,
            dueDate: true,
            status: true,
            ...billSourceUnitSelect({ unitNo: true, property: { select: { id: true, name: true } } }),
          },
        },
        payment: { include: PAYMENT_DESTINATION_INCLUDE },
      },
    });
    return rows.map((row) => toSubmissionResponse(row));
  }

  async getSubmission(ctx: PortalAccountContext, id: string): Promise<PaymentSubmissionResponse> {
    const row = await this.tenantPrisma.client.paymentSubmission.findFirst({
      where: { id, residentId: ctx.residentId, bill: NOT_CANCELLED },
      include: {
        resident: { select: { id: true, firstName: true, lastName: true } },
        bill: {
          select: {
            id: true,
            type: true,
            amount: true,
            dueDate: true,
            status: true,
            ...billSourceUnitSelect({ unitNo: true, property: { select: { id: true, name: true } } }),
          },
        },
        payment: { include: PAYMENT_DESTINATION_INCLUDE },
      },
    });
    if (!row) throw new NotFoundException('Payment submission not found');
    return toSubmissionResponse(row);
  }

  /** Deposits held for the tenant and their history. A paid deposit is held, not part of the amount due. */
  async getDeposits(ctx: PortalAccountContext): Promise<PortalDepositsResponse> {
    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, (tx) =>
      readPortalDeposits(tx, ctx.residentId),
    );
  }

  async getPayments(ctx: PortalAccountContext): Promise<PortalPaymentResponse[]> {
    const payments = await this.tenantPrisma.client.payment.findMany({
      where: { bill: { residentId: ctx.residentId }, voidedAt: null },
      include: {
        bill: { select: { id: true, type: true, chargeName: true, isDeposit: true } },
        ...PAYMENT_DESTINATION_INCLUDE,
      },
      orderBy: { paidOn: 'desc' },
    });
    return payments.map(({ bill, ...payment }) => ({
      ...toPaymentResponse(payment),
      bill: { id: bill.id, type: bill.type, isDeposit: bill.isDeposit, ...billDisplay(bill) },
    }));
  }

  /** One confirmed payment with everything its acknowledgement receipt shows. A voided payment has no receipt. */
  async getPayment(ctx: PortalAccountContext, id: string): Promise<PortalPaymentDetailResponse> {
    const [row, organization] = await Promise.all([
      this.tenantPrisma.client.payment.findFirst({
        where: { id, bill: { residentId: ctx.residentId }, voidedAt: null },
        include: { ...PAYMENT_DESTINATION_INCLUDE, bill: { select: RECEIPT_BILL_SELECT } },
      }),
      this.prisma.organization.findUnique({
        where: { id: ctx.organizationId },
        select: RECEIPT_ORGANIZATION_SELECT,
      }),
    ]);
    if (!row) throw new NotFoundException('Payment not found');
    if (!organization) throw new NotFoundException('Organization not found');

    const { bill, ...payment } = row;
    return {
      ...toPaymentResponse(payment),
      bill: { id: bill.id, type: bill.type, isDeposit: bill.isDeposit, ...billDisplay(bill) },
      receipt: toPaymentReceipt(organization, bill),
    };
  }

  async createSubmission(
    residentId: string,
    body: Parameters<PaymentSubmissionsService['createResidentSubmission']>[1],
    proof: Express.Multer.File,
    idempotencyKey?: string,
  ) {
    return this.submissions.createResidentSubmission(residentId, body, proof, idempotencyKey);
  }

  async cancelSubmission(residentId: string, id: string) {
    return this.submissions.cancelResidentSubmission(residentId, id);
  }

  async streamSubmissionProof(ctx: PortalAccountContext, id: string): Promise<string> {
    const row = await this.tenantPrisma.client.paymentSubmission.findFirst({
      where: { id, residentId: ctx.residentId, bill: NOT_CANCELLED },
      select: { proofKey: true },
    });
    if (!row) throw new NotFoundException('Proof not found');
    return row.proofKey;
  }

  async streamPaymentProof(ctx: PortalAccountContext, id: string): Promise<string> {
    const row = await this.tenantPrisma.client.payment.findFirst({
      where: { id, bill: { residentId: ctx.residentId }, voidedAt: null },
      select: { receiptKey: true },
    });
    if (!row?.receiptKey) throw new NotFoundException('Proof not found');
    return row.receiptKey;
  }

  async streamDestinationQr(ctx: PortalAccountContext, id: string): Promise<string> {
    const destination = await this.tenantPrisma.client.paymentDestination.findFirst({
      where: { id, isEnabled: true, organizationId: ctx.organizationId },
    });
    if (!destination) throw new NotFoundException('Payment destination not found');

    const [leases, ownerships] = await Promise.all([
      this.tenantPrisma.client.lease.findMany({
        where: { residentId: ctx.residentId, terminatedAt: null },
        select: { unit: { select: { propertyId: true } } },
      }),
      this.tenantPrisma.client.unitOwnership.findMany({
        where: { residentId: ctx.residentId, endDate: null },
        select: { unit: { select: { propertyId: true } } },
      }),
    ]);
    const propertyIds = [
      ...new Set([
        ...leases.map((lease) => lease.unit.propertyId),
        ...ownerships.map((ownership) => ownership.unit.propertyId),
      ]),
    ];
    const effective = (
      await Promise.all(propertyIds.map((propertyId) => this.destinations.getEffectiveDestinations(propertyId)))
    ).flat();
    if (!effective.some((row) => row.id === id)) {
      throw new NotFoundException('Payment destination not found');
    }
    return destination.qrImageKey;
  }
}

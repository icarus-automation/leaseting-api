import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  PaymentMethod,
  PaymentSource,
  PaymentSubmission,
  PaymentSubmissionStatus,
  Prisma,
} from '@prisma/client';

import { money } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { assertDateOrder, containsText, everyTerm, personNameTerm } from '../../common/utils/text-search.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { allocateAcknowledgementNo } from '../bills/acknowledgement-number';
import { NOT_CANCELLED } from '../bills/bill-cancellation';
import { billSourceUnit, billSourceUnitSelect, billSourceUnitWhere } from '../bills/bill-source';
import { emailPaymentProofRejected, emailPaymentReceipt } from '../bills/payment-email';
import {
  assertBillNotCancelled,
  lockBill,
  PAYMENT_DESTINATION_INCLUDE,
  recomputeBillSettlement,
  sumConfirmedPayments,
  toPaymentResponse,
  type PaymentResponse,
  type PaymentWithDestination,
} from '../bills/payments.service';
import { destinationPayee } from '../payment-destinations/payment-destinations.service';
import { holdDepositPayment, toDepositActor } from '../deposits/deposit-ledger';
import { CreatePaymentSubmissionDTO } from './dto/create-payment-submission.dto';
import { FilterPaymentSubmissionsDTO } from './dto/filter-payment-submissions.dto';

/** A word of the search box: in the tenant's name, the reference number, or the destination or account name. */
function submissionSearchTerm(term: string): Prisma.PaymentSubmissionWhereInput {
  return {
    OR: [
      { resident: personNameTerm(term) },
      { referenceNo: containsText(term) },
      { destinationName: containsText(term) },
      { accountName: containsText(term) },
    ],
  };
}

/** Bill and search filters sit under AND: each would otherwise replace another's `bill` or OR. */
function buildSubmissionWhere(query: FilterPaymentSubmissionsDTO): Prisma.PaymentSubmissionWhereInput {
  const amount = {
    ...(query.amountMin !== undefined && { gte: query.amountMin }),
    ...(query.amountMax !== undefined && { lte: query.amountMax }),
  };
  const clauses = [
    query.propertyId ? { bill: billSourceUnitWhere({ propertyId: query.propertyId }) } : null,
    query.billType ? { bill: { type: query.billType } } : null,
    everyTerm(query.q, submissionSearchTerm),
  ].filter((clause) => clause !== null);

  return {
    ...(query.status && { status: query.status }),
    ...(query.residentId && { residentId: query.residentId }),
    ...(query.billId && { billId: query.billId }),
    ...(Object.keys(amount).length > 0 && { amount }),
    ...((query.paidFrom || query.paidTo) && {
      paidOn: {
        ...(query.paidFrom && { gte: new Date(query.paidFrom) }),
        ...(query.paidTo && { lte: new Date(query.paidTo) }),
      },
    }),
    ...(clauses.length > 0 && { AND: clauses }),
  };
}

export interface PaymentSubmissionResponse {
  id: string;
  status: PaymentSubmissionStatus;
  amount: Prisma.Decimal;
  paidOn: Date;
  referenceNo: string | null;
  residentNote: string | null;
  destinationName: string;
  accountName: string;
  accountNumber: string;
  destinationId: string | null;
  rejectionReason: string | null;
  reviewedAt: Date | null;
  reviewedByUserId: string | null;
  cancelledAt: Date | null;
  billId: string;
  leaseId: string | null;
  ownershipId: string | null;
  residentId: string;
  paymentId: string | null;
  createdAt: Date;
  updatedAt: Date;
  resident?: { id: string; firstName: string; lastName: string };
  bill?: SubmissionBill;
  payment?: PaymentResponse | null;
}

interface SubmissionBill {
  id: string;
  type: string;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: string;
  lease: { unit: { unitNo: string; property: { id: string; name: string } } } | null;
  ownership: { unit: { unitNo: string; property: { id: string; name: string } } } | null;
}

type SubmissionWithRelations = PaymentSubmission & {
  resident?: { id: string; firstName: string; lastName: string };
  bill?: SubmissionBill;
  payment?: PaymentWithDestination | null;
};

const reviewInclude = {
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
} as const;

export function toSubmissionResponse(row: SubmissionWithRelations): PaymentSubmissionResponse {
  return {
    id: row.id,
    status: row.status,
    amount: row.amount,
    paidOn: row.paidOn,
    referenceNo: row.referenceNo,
    residentNote: row.residentNote,
    destinationName: row.destinationName,
    accountName: row.accountName,
    accountNumber: row.accountNumber,
    destinationId: row.destinationId,
    rejectionReason: row.rejectionReason,
    reviewedAt: row.reviewedAt,
    reviewedByUserId: row.reviewedByUserId,
    cancelledAt: row.cancelledAt,
    billId: row.billId,
    leaseId: row.leaseId,
    ownershipId: row.ownershipId,
    residentId: row.residentId,
    paymentId: row.payment?.id ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resident: row.resident,
    bill: row.bill,
    payment: row.payment ? toPaymentResponse(row.payment) : null,
  };
}

@Injectable()
export class PaymentSubmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  async getAllSubmissions(query: FilterPaymentSubmissionsDTO): Promise<PaginatedResponse<PaymentSubmissionResponse>> {
    assertDateOrder(query.paidFrom, query.paidTo, ['paidFrom', 'paidTo']);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const where: Prisma.PaymentSubmissionWhereInput = scope.paymentSubmissionWhere(buildSubmissionWhere(query));

    const [rows, total] = await Promise.all([
      this.tenantPrisma.client.paymentSubmission.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: reviewInclude,
      }),
      this.tenantPrisma.client.paymentSubmission.count({ where }),
    ]);

    return toPaginated(rows.map(toSubmissionResponse), total, query);
  }

  async getPendingCount(): Promise<{ pendingCount: number }> {
    const scope = await this.propertyScope.resolve();
    const pendingCount = await this.tenantPrisma.client.paymentSubmission.count({
      where: scope.paymentSubmissionWhere({ status: PaymentSubmissionStatus.PENDING_REVIEW }),
    });
    return { pendingCount };
  }

  async getSubmission(id: string): Promise<SubmissionWithRelations> {
    const submission = await this.tenantPrisma.client.paymentSubmission.findFirst({
      where: { id },
      include: reviewInclude,
    });
    if (!submission) throw new NotFoundException('Payment submission not found');
    await this.propertyScope.assertProperty(billSourceUnit(submission.bill).property.id);
    return submission;
  }

  async getSubmissionDetail(id: string): Promise<PaymentSubmissionResponse> {
    return toSubmissionResponse(await this.getSubmission(id));
  }

  async createResidentSubmission(
    residentId: string,
    body: CreatePaymentSubmissionDTO,
    proof: Express.Multer.File,
    idempotencyKey?: string,
  ): Promise<PaymentSubmissionResponse> {
    if (idempotencyKey) {
      const replay = await this.tenantPrisma.client.paymentSubmission.findFirst({
        where: { residentId, idempotencyKey },
        include: reviewInclude,
      });
      if (replay) return toSubmissionResponse(replay);
    }

    // A cancelled bill is not the resident's to pay: the portal never shows it.
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id: body.billId, residentId, ...NOT_CANCELLED },
      include: billSourceUnitSelect({ propertyId: true }),
    });
    if (!bill) throw new NotFoundException('Bill not found');

    const propertyDestinations = await this.tenantPrisma.client.paymentDestination.findMany({
      where: { propertyId: billSourceUnit(bill).propertyId, isEnabled: true },
    });
    const fallback = await this.tenantPrisma.client.paymentDestination.findMany({
      where: { propertyId: null, isEnabled: true },
    });
    const effective = propertyDestinations.length > 0 ? propertyDestinations : fallback;
    const destination = effective.find((row) => row.id === body.destinationId);
    if (!destination) throw new NotFoundException('Payment destination not found');

    const proofKey = await this.storage.uploadObject(proof, 'payment-proofs');
    try {
      const created = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        await lockBill(tx, bill.id);
        await assertBillNotCancelled(tx, bill.id);
        const paid = await sumConfirmedPayments(tx, bill.id);
        const amount = new Prisma.Decimal(body.amount);
        const remaining = bill.amount.minus(paid);
        if (amount.greaterThan(remaining) || remaining.lte(0)) {
          throw new ConflictException(`Amount exceeds the remaining balance of ${remaining.toFixed(2)}`);
        }

        try {
          return await tx.paymentSubmission.create({
            data: {
              organizationId: this.tenantPrisma.organizationId,
              residentId,
              leaseId: bill.leaseId,
              ownershipId: bill.ownershipId,
              billId: bill.id,
              destinationId: destination.id,
              amount,
              paidOn: new Date(body.paidOn),
              referenceNo: body.referenceNo?.trim() || null,
              residentNote: body.residentNote?.trim() || null,
              proofKey,
              proofMime: proof.mimetype,
              proofBytes: proof.size,
              destinationName: destination.displayName,
              ...destinationPayee(destination),
              idempotencyKey: idempotencyKey || null,
            },
            include: reviewInclude,
          });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            if (idempotencyKey) {
              const replay = await tx.paymentSubmission.findFirst({
                where: { residentId, idempotencyKey },
                include: reviewInclude,
              });
              if (replay) return replay;
            }
            throw new ConflictException('This bill already has a payment submission awaiting review');
          }
          throw error;
        }
      });
      if (created.proofKey !== proofKey) await this.storage.deleteObject(proofKey);
      return toSubmissionResponse(created);
    } catch (error) {
      await this.storage.deleteObject(proofKey);
      throw error;
    }
  }

  async cancelResidentSubmission(residentId: string, id: string): Promise<PaymentSubmissionResponse> {
    const submission = await this.tenantPrisma.client.paymentSubmission.findFirst({ where: { id } });
    if (!submission) throw new NotFoundException('Payment submission not found');
    if (submission.residentId !== residentId) {
      throw new ForbiddenException('You can only cancel your own submission');
    }
    if (submission.status !== PaymentSubmissionStatus.PENDING_REVIEW) {
      throw new ConflictException('Only a pending submission can be cancelled');
    }

    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockSubmission(tx, this.tenantPrisma.organizationId, id);
      const current = await tx.paymentSubmission.findFirst({ where: { id } });
      if (!current) throw new NotFoundException('Payment submission not found');
      if (current.status !== PaymentSubmissionStatus.PENDING_REVIEW) {
        throw new ConflictException('Only a pending submission can be cancelled');
      }
      return tx.paymentSubmission.update({
        where: { id },
        data: { status: PaymentSubmissionStatus.CANCELLED, cancelledAt: new Date() },
        include: reviewInclude,
      });
    });
    return toSubmissionResponse(updated);
  }

  async approveSubmission(
    id: string,
    reviewerUserId: string,
    actor: AuditActor | null = null,
  ): Promise<PaymentSubmissionResponse> {
    const submission = await this.getSubmission(id);
    if (submission.status !== PaymentSubmissionStatus.PENDING_REVIEW) {
      throw new ConflictException('Submission is not awaiting review');
    }

    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockBill(tx, submission.billId);
      const current = await tx.paymentSubmission.findFirst({ where: { id } });
      if (!current || current.status !== PaymentSubmissionStatus.PENDING_REVIEW) {
        throw new ConflictException('Submission is not awaiting review');
      }

      const bill = await tx.bill.findFirstOrThrow({ where: { id: submission.billId } });
      const paid = await sumConfirmedPayments(tx, submission.billId);
      if (paid.plus(current.amount).greaterThan(bill.amount)) {
        const remaining = bill.amount.minus(paid);
        throw new ConflictException(
          `Submitted amount exceeds the remaining balance of ${remaining.toFixed(2)}. Reject the submission or wait until the balance can cover it.`,
        );
      }

      const payment = await tx.payment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          billId: current.billId,
          amount: current.amount,
          paidOn: current.paidOn,
          // A resident paid online to the destination they chose; it stays linked even if
          // staff disabled it since. Only a submission older than destination links has none.
          method: PaymentMethod.ONLINE,
          destinationId: current.destinationId,
          referenceNo: current.referenceNo,
          acknowledgementNo: await allocateAcknowledgementNo(tx, this.tenantPrisma.organizationId),
          notes: current.residentNote,
          receiptKey: current.proofKey,
          source: PaymentSource.SUBMISSION,
          createdByUserId: reviewerUserId,
          submissionId: current.id,
        },
        include: PAYMENT_DESTINATION_INCLUDE,
      });

      const approved = await tx.paymentSubmission.update({
        where: { id },
        data: {
          status: PaymentSubmissionStatus.APPROVED,
          reviewedAt: new Date(),
          reviewedByUserId: reviewerUserId,
        },
        include: reviewInclude,
      });

      await recomputeBillSettlement(tx, submission.billId);
      await holdDepositPayment(tx, payment, toDepositActor(actor, reviewerUserId));
      await emailPaymentReceipt(tx, this.tenantPrisma.organizationId, payment);
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PAYMENT_SUBMISSION_APPROVED,
        actor,
        target: { type: AuditTargetType.PAYMENT_SUBMISSION, id: approved.id, label: submission.destinationName },
        propertyId: submissionPropertyId(submission),
        before: { status: 'Pending review' },
        after: { status: 'Approved', amount: money(approved.amount) },
      });
      return { ...approved, payment };
    });

    return toSubmissionResponse(updated);
  }

  async rejectSubmission(
    id: string,
    reason: string,
    reviewerUserId: string,
    actor: AuditActor | null = null,
  ): Promise<PaymentSubmissionResponse> {
    const trimmed = reason.trim();
    if (!trimmed) throw new UnprocessableEntityException('A rejection reason is required');
    const submission = await this.getSubmission(id);

    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockSubmission(tx, this.tenantPrisma.organizationId, id);
      const current = await tx.paymentSubmission.findFirst({ where: { id } });
      if (!current) throw new NotFoundException('Payment submission not found');
      if (current.status !== PaymentSubmissionStatus.PENDING_REVIEW) {
        throw new ConflictException('Submission is not awaiting review');
      }

      const rejected = await tx.paymentSubmission.update({
        where: { id },
        data: {
          status: PaymentSubmissionStatus.REJECTED,
          rejectionReason: trimmed,
          reviewedAt: new Date(),
          reviewedByUserId: reviewerUserId,
        },
        include: reviewInclude,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PAYMENT_SUBMISSION_REJECTED,
        actor,
        target: { type: AuditTargetType.PAYMENT_SUBMISSION, id: rejected.id, label: submission.destinationName },
        propertyId: submissionPropertyId(submission),
        before: { status: 'Pending review' },
        after: { status: 'Rejected' },
      });
      await emailPaymentProofRejected(tx, this.tenantPrisma.organizationId, {
        id: rejected.id,
        billId: rejected.billId,
        amount: rejected.amount,
        createdAt: rejected.createdAt,
        rejectionReason: trimmed,
      });
      return rejected;
    });

    return toSubmissionResponse(updated);
  }
}

async function lockSubmission(tx: Prisma.TransactionClient, organizationId: string, id: string): Promise<void> {
  await tx.$executeRaw`
    SELECT 1 FROM "payment_submissions"
    WHERE "id" = ${id} AND "organization_id" = ${organizationId}
    FOR UPDATE
  `;
}

function submissionPropertyId(submission: { bill?: SubmissionBill }): string {
  if (!submission.bill) throw new NotFoundException('Payment submission not found');
  return billSourceUnit(submission.bill).property.id;
}

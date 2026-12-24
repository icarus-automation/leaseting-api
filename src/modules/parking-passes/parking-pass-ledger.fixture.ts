import { BillStatus, BillType, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

/**
 * An in-memory stand-in for the Prisma calls the parking pass billing paths make, so
 * specs can assert what the ledger looks like after a sale, a payment, or a void
 * instead of which mocks were called. It honours the (pass, billing period) unique among
 * bills that are not cancelled the way `createMany({ skipDuplicates })` does, and nothing
 * more: it is not a database. No bill can be deleted here, as in the app.
 */

type Decimal = Prisma.Decimal;
type Where = Record<string, unknown>;

export const PROPERTY_ID = 'prop-a';
export const CAR_ID = '11111111-1111-4111-8111-111111111111';
export const ORG_ID = 'org-1';

export interface LedgerPass {
  id: string;
  organizationId: string;
  propertyId: string;
  vehicleTypeId: string;
  plateDisplay: string;
  plateKey: string;
  holderName: string;
  holderContact: string | null;
  paidUntil: Date;
  autoRenew: boolean;
  endedAt: Date | null;
  endReason: string | null;
  endedById: string | null;
  leaseId: string | null;
  ownershipId: string | null;
  createdAt: Date;
}

export interface LedgerBill {
  id: string;
  organizationId: string;
  residentId: string;
  leaseId: string | null;
  ownershipId: string | null;
  type: BillType;
  amount: Decimal;
  dueDate: Date;
  billingPeriod: Date | null;
  status: BillStatus;
  paidAt: Date | null;
  chargeName: string | null;
  parkingPassId: string | null;
  notes: string | null;
  sourceRentBillId: string | null;
  utilityDetail: null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  cancelledByUserId: string | null;
  cancelledByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LedgerPayment {
  id: string;
  organizationId: string;
  billId: string;
  amount: Decimal;
  paidOn: Date;
  method: PaymentMethod;
  destinationId: string | null;
  checkNumber: string | null;
  checkBank: string | null;
  checkDate: Date | null;
  referenceNo: string | null;
  notes: string | null;
  receiptKey: string | null;
  source: PaymentSource;
  voidedAt: Date | null;
  voidReason: string | null;
  voidedByUserId: string | null;
  createdByUserId: string | null;
  submissionId: string | null;
  createdAt: Date;
}

export interface LedgerPassPayment {
  id: string;
  organizationId: string;
  passId: string;
  billId: string | null;
  amount: Decimal;
  periodStart: Date;
  periodEnd: Date;
  anchorDay: number;
  method: PaymentMethod;
  destinationId: string | null;
  destinationName: string | null;
  checkNumber: string | null;
  checkBank: string | null;
  checkDate: Date | null;
  takenById: string;
  shiftId: string | null;
  paidAt: Date;
  createdAt: Date;
}

export interface LedgerRefund {
  id: string;
  organizationId: string;
  paymentId: string;
  amount: Decimal;
  reason: string;
  refundedById: string;
  createdAt: Date;
}

interface LedgerLease {
  id: string;
  residentId: string;
  terminatedAt: Date | null;
  endDate: Date;
}

interface LedgerOwnership {
  id: string;
  residentId: string;
  endDate: Date | null;
}

export function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export function money(value: string | number): Decimal {
  return new Prisma.Decimal(value);
}

function sameDay(a: Date | null | undefined, b: Date | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.getTime() === b.getTime();
}

function matchesId(id: string, filter: unknown): boolean {
  if (typeof filter === 'string') return id === filter;
  if (filter && typeof filter === 'object') {
    const { in: list, not } = filter as { in?: string[]; not?: string };
    if (list) return list.includes(id);
    if (not) return id !== not;
  }
  return true;
}

/** The date filters the billing paths use: an exact day, `in`, or `gt`. */
function matchesDay(value: Date | null, filter: Date | { in?: Date[]; gt?: Date }): boolean {
  if (filter instanceof Date) return sameDay(value, filter);
  if (!value) return false;
  if (filter.in) return filter.in.some((day) => sameDay(value, day));
  return !filter.gt || value.getTime() > filter.gt.getTime();
}

/** Prisma delegates answer with promises; the ledger works synchronously underneath. */
function later<A extends unknown[], R>(answer: (...args: A) => R): (...args: A) => Promise<R> {
  return (...args: A) => {
    try {
      return Promise.resolve(answer(...args));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
}

export class ParkingPassLedger {
  passes: LedgerPass[] = [];
  bills: LedgerBill[] = [];
  payments: LedgerPayment[] = [];
  passPayments: LedgerPassPayment[] = [];
  refunds: LedgerRefund[] = [];
  submissions: LedgerSubmission[] = [];
  auditEvents: Record<string, unknown>[] = [];
  leases = new Map<string, LedgerLease>();
  ownerships = new Map<string, LedgerOwnership>();
  prices = new Map<string, Decimal>();
  /** Payment destinations by id, as the payment.destination relation reads them. */
  destinations = new Map<string, { id: string; displayName: string }>([['dest-gcash', { id: 'dest-gcash', displayName: 'GCash' }]]);
  graceDays = 0;
  private seq = 0;
  private ackValue = 0;
  private clock = Date.parse('2026-02-01T00:00:00.000Z');

  constructor() {
    this.prices.set(`${PROPERTY_ID}:${CAR_ID}`, money('1500.00'));
  }

  id(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  /** Strictly increasing instants, so "latest" orderings are deterministic. */
  now(): Date {
    this.clock += 60_000;
    return new Date(this.clock);
  }

  addLease(id: string, residentId: string, endDate = day('2099-12-31'), terminatedAt: Date | null = null): void {
    this.leases.set(id, { id, residentId, endDate, terminatedAt });
  }

  addOwnership(id: string, residentId: string, endDate: Date | null = null): void {
    this.ownerships.set(id, { id, residentId, endDate });
  }

  passBills(passId: string): LedgerBill[] {
    return this.bills.filter((bill) => bill.parkingPassId === passId);
  }

  cancelledPassBills(passId: string): LedgerBill[] {
    return this.passBills(passId).filter((bill) => bill.status === BillStatus.CANCELLED);
  }

  openPassBills(passId: string): LedgerBill[] {
    return this.passBills(passId).filter((bill) => bill.status === BillStatus.UNPAID);
  }

  pass(passId: string): LedgerPass {
    const pass = this.passes.find((row) => row.id === passId);
    if (!pass) throw new Error(`No pass ${passId}`);
    return pass;
  }

  /** Records a confirmed bill payment the way the staff and submission paths do, before settlement runs. */
  addBillPayment(billId: string, amount: string, paidOn: Date, recordedBy = 'user-1'): LedgerPayment {
    const payment: LedgerPayment = {
      id: this.id('payment'),
      organizationId: ORG_ID,
      billId,
      amount: money(amount),
      paidOn,
      method: PaymentMethod.ONLINE,
      destinationId: 'dest-gcash',
      checkNumber: null,
      checkBank: null,
      checkDate: null,
      referenceNo: null,
      notes: 'Collected',
      receiptKey: null,
      source: PaymentSource.STAFF,
      voidedAt: null,
      voidReason: null,
      voidedByUserId: null,
      createdByUserId: recordedBy,
      submissionId: null,
      createdAt: this.now(),
    };
    this.payments.push(payment);
    return payment;
  }

  private leaseView(id: string | null) {
    if (!id) return null;
    const lease = this.leases.get(id);
    if (!lease) throw new Error(`No lease ${id}`);
    return {
      ...lease,
      unit: { propertyId: PROPERTY_ID, unitNo: '101' },
      resident: { id: lease.residentId, firstName: 'Ada', lastName: 'Santos', contactNo: '09170000000', email: null },
    };
  }

  private ownershipView(id: string | null) {
    if (!id) return null;
    const ownership = this.ownerships.get(id);
    if (!ownership) throw new Error(`No ownership ${id}`);
    return {
      ...ownership,
      unit: { propertyId: PROPERTY_ID, unitNo: '301' },
      resident: { id: ownership.residentId, firstName: 'Elena', lastName: 'Cruz', contactNo: '09170000001', email: null },
    };
  }

  private passView(pass: LedgerPass) {
    return {
      ...pass,
      lease: this.leaseView(pass.leaseId),
      ownership: this.ownershipView(pass.ownershipId),
      property: { id: pass.propertyId, name: 'Brickstone', parkingPassSettings: { graceDays: this.graceDays } },
      vehicleType: { id: pass.vehicleTypeId, name: 'Car' },
      payments: this.passPayments
        .filter((payment) => payment.passId === pass.id)
        .sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime())
        .map((payment) => ({ ...payment, refunds: this.refunds.filter((refund) => refund.paymentId === payment.id) })),
      bills: this.openPassBills(pass.id)
        .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())
        .map((bill) => ({
          ...bill,
          payments: this.payments
            .filter((payment) => payment.billId === bill.id)
            .map((payment) => ({ amount: payment.amount, voidedAt: payment.voidedAt })),
          _count: { submissions: this.submissions.filter((row) => row.billId === bill.id).length },
        })),
    };
  }

  private billView(bill: LedgerBill) {
    const passPayment = this.passPayments.find((payment) => payment.billId === bill.id) ?? null;
    const unit = { propertyId: PROPERTY_ID, unitNo: '101', property: { id: PROPERTY_ID, name: 'Brickstone' } };
    return {
      ...bill,
      resident: { id: bill.residentId, firstName: 'Ada', lastName: 'Santos' },
      lease: bill.leaseId ? { id: bill.leaseId, unit } : null,
      ownership: bill.ownershipId ? { id: bill.ownershipId, unit } : null,
      lateFeeBill: null,
      payments: this.payments
        .filter((payment) => payment.billId === bill.id && payment.voidedAt === null)
        .map((payment) => ({ amount: payment.amount })),
      passPayment: passPayment && {
        id: passPayment.id,
        periodEnd: passPayment.periodEnd,
        createdAt: passPayment.createdAt,
        _count: { refunds: this.refunds.filter((refund) => refund.paymentId === passPayment.id).length },
      },
      _count: {
        payments: this.payments.filter((payment) => payment.billId === bill.id).length,
        submissions: this.submissions.filter((row) => row.billId === bill.id).length,
      },
    };
  }

  private billMatches(bill: LedgerBill, where: Where): boolean {
    if (where.id !== undefined && !matchesId(bill.id, where.id)) return false;
    if (where.parkingPassId !== undefined && bill.parkingPassId !== where.parkingPassId) return false;
    if (where.status !== undefined && !matchesId(bill.status, where.status)) return false;
    if (where.billingPeriod !== undefined) {
      if (!matchesDay(bill.billingPeriod, where.billingPeriod as Date | { in?: Date[]; gt?: Date })) return false;
    }
    return true;
  }

  private findPassMatch(where: Where): LedgerPass | undefined {
    if (typeof where.id === 'string') return this.passes.find((pass) => pass.id === where.id);
    return this.passes.find(
      (pass) =>
        pass.propertyId === where.propertyId &&
        pass.plateKey === where.plateKey &&
        pass.endedAt === null &&
        !(where.NOT && (where.NOT as { id: string }).id === pass.id),
    );
  }

  /** The tenant client and the transaction client, in one. */
  readonly client = {
    $executeRaw: later(() => 1),
    property: { findFirst: later(() => ({ id: PROPERTY_ID })) },
    lease: {
      findFirst: later(({ where }: { where: Where }) => this.leaseView(where.id as string)),
    },
    unitOwnership: {
      findFirst: later(({ where }: { where: Where }) => this.ownershipView(where.id as string)),
    },
    parkingShift: { findFirst: later(() => null) },
    vehicleType: { findFirst: later(() => ({ name: 'Car', isArchived: false })) },
    // Pass bills are never deposits, so no payment here has a deposit transaction.
    depositTransaction: { findUnique: later(() => null) },
    parkingPassPrice: {
      findUnique: later(
        ({ where }: { where: { propertyId_vehicleTypeId: { propertyId: string; vehicleTypeId: string } } }) => {
          const key = where.propertyId_vehicleTypeId;
          const amount = this.prices.get(`${key.propertyId}:${key.vehicleTypeId}`);
          return amount ? { amount } : null;
        },
      ),
    },
    parkingPass: {
      findFirst: later(({ where }: { where: Where }) => {
        const pass = this.findPassMatch(where);
        return pass ? this.passView(pass) : null;
      }),
      findUniqueOrThrow: later(({ where }: { where: { id: string } }) => this.passView(this.pass(where.id))),
      create: later(({ data }: { data: Record<string, unknown> }) => {
        const { payments, ...fields } = data as { payments?: { create: Record<string, unknown> } } & Record<string, unknown>;
        const pass = {
          endedAt: null,
          endReason: null,
          endedById: null,
          holderContact: null,
          leaseId: null,
          ownershipId: null,
          autoRenew: true,
          ...fields,
          id: this.id('pass'),
          createdAt: this.now(),
        } as LedgerPass;
        this.passes.push(pass);
        if (payments) this.insertPassPayment({ ...payments.create, passId: pass.id });
        return this.passView(pass);
      }),
      update: later(({ where, data }: { where: { id: string }; data: Partial<LedgerPass> }) => {
        Object.assign(this.pass(where.id), data);
        return this.passView(this.pass(where.id));
      }),
    },
    parkingPassPayment: {
      create: later(({ data }: { data: Record<string, unknown> }) => this.insertPassPayment(data)),
      delete: later(({ where }: { where: { id: string } }) => {
        const row = this.passPayments.find((payment) => payment.id === where.id);
        this.passPayments = this.passPayments.filter((payment) => payment.id !== where.id);
        return row;
      }),
      findMany: later(({ where }: { where: { passId: string } }) =>
        this.passPayments.filter((payment) => payment.passId === where.passId),
      ),
      count: later(({ where }: { where: { passId: string; periodStart: Date; createdAt: { gt: Date } } }) =>
        this.passPayments.filter(
          (payment) =>
            payment.passId === where.passId &&
            sameDay(payment.periodStart, where.periodStart) &&
            payment.createdAt.getTime() > where.createdAt.gt.getTime(),
        ).length,
      ),
      aggregate: later(({ where }: { where: { passId: string } }) => {
        const ends = this.passPayments
          .filter((payment) => payment.passId === where.passId)
          .map((payment) => payment.periodEnd.getTime());
        return { _max: { periodEnd: ends.length > 0 ? new Date(Math.max(...ends)) : null } };
      }),
      findFirst: later(({ where }: { where: { id?: string; passId?: string } }) => {
        if (where.passId !== undefined) {
          // The pass's latest month: orderBy periodEnd desc, then createdAt desc.
          const latest = this.passPayments
            .filter((payment) => payment.passId === where.passId)
            .sort((a, b) => b.periodEnd.getTime() - a.periodEnd.getTime() || b.createdAt.getTime() - a.createdAt.getTime())[0];
          return latest ?? null;
        }
        const row = this.passPayments.find((payment) => payment.id === where.id);
        if (!row) return null;
        const pass = this.pass(row.passId);
        return {
          ...row,
          refunds: this.refunds.filter((refund) => refund.paymentId === row.id),
          pass: { id: pass.id, propertyId: pass.propertyId, plateDisplay: pass.plateDisplay },
        };
      }),
    },
    parkingPassRefund: {
      create: later(({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: this.id('refund'), createdAt: this.now() } as LedgerRefund;
        this.refunds.push(row);
        return row;
      }),
    },
    bill: {
      findMany: later(({ where }: { where: Where }) =>
        this.bills.filter((bill) => this.billMatches(bill, where)).map((bill) => this.billView(bill)),
      ),
      findFirst: later(({ where }: { where: Where }) => {
        const bill = this.bills.find((row) => this.billMatches(row, where));
        return bill ? this.billView(bill) : null;
      }),
      findUnique: later(({ where }: { where: { id: string } }) => {
        const bill = this.bills.find((row) => row.id === where.id);
        return bill ? this.billView(bill) : null;
      }),
      findFirstOrThrow: later(({ where }: { where: Where }) => this.billView(this.requireBill((row) => this.billMatches(row, where)))),
      findUniqueOrThrow: later(({ where }: { where: { id: string } }) =>
        this.billView(this.requireBill((row) => row.id === where.id)),
      ),
      createMany: later(({ data, skipDuplicates }: { data: Record<string, unknown>[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const fields of data) {
          const duplicate = this.bills.some(
            (bill) =>
              fields.parkingPassId !== undefined &&
              bill.status !== BillStatus.CANCELLED &&
              bill.parkingPassId === fields.parkingPassId &&
              sameDay(bill.billingPeriod, fields.billingPeriod as Date),
          );
          if (duplicate) {
            if (skipDuplicates) continue;
            throw new Error('Unique constraint failed on (parking_pass_id, billing_period)');
          }
          const now = this.now();
          this.bills.push({
            status: BillStatus.UNPAID,
            paidAt: null,
            notes: null,
            chargeName: null,
            parkingPassId: null,
            billingPeriod: null,
            sourceRentBillId: null,
            utilityDetail: null,
            cancelledAt: null,
            cancellationReason: null,
            cancelledByUserId: null,
            cancelledByName: null,
            ...fields,
            id: this.id('bill'),
            createdAt: now,
            updatedAt: now,
          } as LedgerBill);
          count += 1;
        }
        return { count };
      }),
      update: later(({ where, data }: { where: { id: string }; data: Partial<LedgerBill> }) => {
        const bill = this.requireBill((row) => row.id === where.id);
        // Prisma takes a number for a Decimal column and hands back a Decimal.
        const amount = data.amount === undefined ? undefined : money(String(data.amount));
        const given = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
        Object.assign(bill, given, amount === undefined ? {} : { amount });
        return this.billView(bill);
      }),
      updateMany: later(({ where, data }: { where: Where; data: Partial<LedgerBill> }) => {
        const rows = this.bills.filter((bill) => this.billMatches(bill, where));
        rows.forEach((bill) => Object.assign(bill, data));
        return { count: rows.length };
      }),
      count: later(({ where }: { where: Where }) => this.bills.filter((bill) => this.billMatches(bill, where)).length),
    },
    payment: {
      findFirst: later(({ where }: { where: Where }) => {
        if (typeof where.id === 'string') {
          const payment = this.payments.find((row) => row.id === where.id);
          if (!payment) return null;
          const bill = this.bills.find((row) => row.id === payment.billId);
          return { ...payment, bill: bill ? this.billView(bill) : null };
        }
        const latest = this.payments
          .filter((payment) => payment.billId === where.billId && payment.voidedAt === null)
          .sort((a, b) => b.paidOn.getTime() - a.paidOn.getTime() || b.createdAt.getTime() - a.createdAt.getTime())[0];
        if (!latest) return null;
        const destination = latest.destinationId ? (this.destinations.get(latest.destinationId) ?? null) : null;
        return { ...latest, destination };
      }),
      aggregate: later(({ where }: { where: Where }) => {
        const confirmed = this.payments.filter((payment) => payment.billId === where.billId && payment.voidedAt === null);
        const amount = confirmed.reduce((sum, payment) => sum.plus(payment.amount), money(0));
        return { _sum: { amount: confirmed.length > 0 ? amount : null } };
      }),
      create: later(({ data }: { data: Record<string, unknown> }) => {
        const row = {
          voidedAt: null,
          voidReason: null,
          voidedByUserId: null,
          submissionId: null,
          destinationId: null,
          checkNumber: null,
          checkBank: null,
          checkDate: null,
          referenceNo: null,
          receiptKey: null,
          ...data,
          id: this.id('payment'),
          createdAt: this.now(),
        } as LedgerPayment;
        this.payments.push(row);
        return row;
      }),
      update: later(({ where, data }: { where: { id: string }; data: Partial<LedgerPayment> }) => {
        const payment = this.payments.find((row) => row.id === where.id);
        if (!payment) throw new Error('No payment');
        Object.assign(payment, data);
        return payment;
      }),
      count: later(({ where }: { where: Where }) => this.payments.filter((payment) => payment.billId === where.billId).length),
    },
    acknowledgementCounter: {
      upsert: later(() => {
        this.ackValue += 1;
        return { value: this.ackValue };
      }),
    },
    organization: {
      findUnique: later(() => null),
    },
    paymentSubmission: {
      count: later(({ where }: { where: { billId: string; status: string } }) =>
        this.submissions.filter((row) => row.billId === where.billId && row.status === where.status).length,
      ),
      findFirst: later(({ where }: { where: { id: string } }) => {
        const submission = this.submissions.find((row) => row.id === where.id);
        if (!submission) return null;
        const bill = this.bills.find((row) => row.id === submission.billId);
        return {
          ...submission,
          resident: { id: 'resident-1', firstName: 'Ada', lastName: 'Santos' },
          bill: bill ? this.billView(bill) : null,
          payment: null,
        };
      }),
      update: later(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const submission = this.submissions.find((row) => row.id === where.id);
        if (!submission) throw new Error('No submission');
        Object.assign(submission, data);
        return { ...submission, resident: undefined, bill: undefined, payment: null };
      }),
    },
    auditEvent: {
      create: later(({ data }: { data: Record<string, unknown> }) => {
        this.auditEvents.push(data);
        return data;
      }),
    },
    kitEvent: { updateMany: later(() => ({ count: 0 })) },
  };

  private insertPassPayment(data: Record<string, unknown>): LedgerPassPayment {
    const createdAt = this.now();
    const row = {
      billId: null,
      destinationId: null,
      destinationName: null,
      checkNumber: null,
      checkBank: null,
      checkDate: null,
      shiftId: null,
      ...data,
      id: this.id('pass-payment'),
      // The column defaults to now, as created_at does.
      paidAt: data.paidAt ?? createdAt,
      createdAt,
    } as LedgerPassPayment;
    if (typeof row.anchorDay !== 'number') throw new Error('null value in column "anchor_day" violates not-null constraint');
    // parking_pass_payments_method_details in prisma/rls/tenant-policies.sql.
    const online = row.method === PaymentMethod.ONLINE;
    const hasCheckDetails = [row.checkNumber, row.checkBank, row.checkDate].some((value) => value !== null);
    if (
      (row.destinationId !== null && !online) ||
      (online && row.destinationId === null && row.billId === null) ||
      (hasCheckDetails && row.method !== PaymentMethod.CHECK)
    ) {
      throw new Error('violates check constraint "parking_pass_payments_method_details"');
    }
    this.passPayments.push(row);
    return row;
  }

  private requireBill(matches: (bill: LedgerBill) => boolean): LedgerBill {
    const bill = this.bills.find(matches);
    if (!bill) throw new Error('No bill');
    return bill;
  }

  /** A resident's pending GCash submission for the whole balance of `billId`. */
  addSubmission(billId: string, amount: string, paidOn: Date): string {
    const id = this.id('submission');
    this.submissions.push({
      id,
      billId,
      destinationId: 'dest-gcash',
      destinationName: 'GCash',
      status: 'PENDING_REVIEW',
      amount: money(amount),
      paidOn,
      referenceNo: 'GC-1',
      residentNote: null,
      proofKey: 'payment-proofs/proof.jpg',
    });
    return id;
  }
}

interface LedgerSubmission {
  id: string;
  billId: string;
  destinationId: string | null;
  destinationName: string;
  status: string;
  amount: Decimal;
  paidOn: Date;
  referenceNo: string | null;
  residentNote: string | null;
  proofKey: string;
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma, SmsLogStatus, SoaSmsStatus, SoaStatement } from '@prisma/client';
import { Readable } from 'node:stream';

import { BILL_TYPE_LABELS } from '../../common/constants/bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../common/constants/confirmed-payment.const';
import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { toRentCharges } from '../../common/utils/lease-rent-charges.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { SmsService } from '../../core/sms/sms.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { UTILITY_BILL_TYPES } from '../bills/utility-detail.util';
import { FilterSoaDTO } from './dto/filter-soa.dto';
import { GenerateSoaDTO } from './dto/generate-soa.dto';
import { SoaLine, buildSoaWorkbook } from './soa-workbook.util';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface StoredUtilityDetail {
  periodFrom: string;
  periodTo: string;
  previousReading: string;
  presentReading: string;
  multiplier: string;
  /** Absent on bills stored before admin fees existed — treat as 0. */
  adminFeeRate?: string;
  vatRate: string;
  whtRate: string;
}

export interface SoaResponse {
  id: string;
  soaNo: string;
  statementDate: Date;
  totalDue: Prisma.Decimal;
  smsStatus: SoaSmsStatus;
  leaseId: string;
  createdAt: Date;
  /** Frozen statement lines, including any rent breakdown captured at generation. */
  lines: SoaLine[];
  lease: {
    id: string;
    tenant: { id: string; firstName: string; lastName: string };
    unit: { id: string; unitNo: string; property: { id: string; name: string } };
  };
}

const soaLeaseSelect = {
  lease: {
    select: {
      id: true,
      tenant: { select: { id: true, firstName: true, lastName: true } },
      unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
    },
  },
} as const;

type SoaWithLease = Prisma.SoaStatementGetPayload<{ include: typeof soaLeaseSelect }>;

function toSoaResponse(statement: SoaWithLease): SoaResponse {
  // Rest-omit internal storage and tenant keys; expose the frozen line snapshot
  // so both newly generated and historical statements can be rendered on screen.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { fileKey: _fileKey, organizationId: _org, lines, ...rest } = statement;
  return { ...rest, lines: lines as unknown as SoaLine[] };
}

@Injectable()
export class SoaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly sms: SmsService,
  ) {}

  get smsConfigured(): boolean {
    return this.sms.isConfigured;
  }

  async generateSoa(leaseId: string, body: GenerateSoaDTO, preparedBy: string): Promise<SoaResponse> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id: leaseId },
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
        unit: { select: { unitNo: true, property: { select: { name: true } } } },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');

    const bills = await this.tenantPrisma.client.bill.findMany({
      where: { id: { in: body.billIds }, leaseId, status: BillStatus.UNPAID },
      orderBy: { dueDate: 'asc' },
      include: { payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
    });
    if (bills.length !== body.billIds.length) {
      throw new BadRequestException('Every selected bill must be an unpaid bill of this lease');
    }

    const rentCharges = toRentCharges(lease.rentCharges);

    // Balances (not raw amounts): partially paid bills bill only what's left.
    const lines: SoaLine[] = bills.map((bill) => {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const balance = bill.amount.minus(paid);
      const label = BILL_TYPE_LABELS[bill.type] ?? bill.type;
      const dueDate = formatDate(bill.dueDate);
      const detail = bill.utilityDetail as StoredUtilityDetail | null;
      if (detail && UTILITY_BILL_TYPES.includes(bill.type)) {
        const adminFeeRate = detail.adminFeeRate ?? '0';
        const consumed = new Prisma.Decimal(detail.presentReading).minus(detail.previousReading);
        const total = consumed.times(detail.multiplier).toDecimalPlaces(2);
        const adminFee = total.times(adminFeeRate).toDecimalPlaces(2);
        const vat = total.times(detail.vatRate).toDecimalPlaces(2);
        const wht = total.times(detail.whtRate).toDecimalPlaces(2);
        return {
          kind: 'utility',
          label,
          coveredPeriod: `${formatDate(new Date(detail.periodFrom))} to ${formatDate(new Date(detail.periodTo))}`,
          previousReading: detail.previousReading,
          presentReading: detail.presentReading,
          consumed: consumed.toFixed(2),
          multiplier: detail.multiplier,
          total: total.toFixed(2),
          adminFeeRate,
          adminFee: adminFee.toFixed(2),
          vatRate: detail.vatRate,
          vat: vat.toFixed(2),
          whtRate: detail.whtRate,
          wht: wht.toFixed(2),
          netDue: balance.toFixed(2),
        };
      }
      // The nested amounts describe the full monthly charge, while netDue is
      // the remaining balance after payments. Keeping and explicitly labelling
      // both is more useful than hiding the lease snapshot on partial payment.
      const breakdown =
        bill.type === BillType.RENT && rentCharges && rentCharges.length > 1
          ? rentCharges.map((charge) => ({
              label: charge.description ? `${charge.name} · ${charge.description}` : charge.name,
              amount: new Prisma.Decimal(charge.amount).toFixed(2),
            }))
          : undefined;
      return {
        kind: 'flat',
        label,
        description: bill.notes?.trim() || `${label} due ${dueDate}`,
        dueDate,
        netDue: balance.toFixed(2),
        ...(breakdown ? { breakdown } : {}),
      };
    });

    const totalDue = bills.reduce((sum, bill) => {
      const paid = bill.payments.reduce((acc, payment) => acc.plus(payment.amount), new Prisma.Decimal(0));
      return sum.plus(bill.amount.minus(paid));
    }, new Prisma.Decimal(0));

    const organization = await this.tenantPrisma.client.organization.findUnique({
      where: { id: this.tenantPrisma.organizationId },
      select: { name: true },
    });

    const statementDate = new Date();
    const soaNo = await this.nextSoaNo(statementDate.getFullYear());

    const workbook = await buildSoaWorkbook({
      organizationName: organization?.name ?? 'Property Management',
      soaNo,
      statementDate: formatDate(statementDate),
      propertyName: lease.unit.property.name,
      unitNo: lease.unit.unitNo,
      tenantName: `${lease.tenant.firstName} ${lease.tenant.lastName}`,
      lines,
      totalDue: totalDue.toFixed(2),
      preparedBy,
    });

    const fileKey = await this.storage.uploadObject(
      {
        buffer: workbook,
        originalname: `${soaNo}.xlsx`,
        mimetype: XLSX_MIME,
        size: workbook.byteLength,
      } as Express.Multer.File,
      'soa',
    );

    let statement: SoaWithLease;
    try {
      statement = await this.tenantPrisma.client.soaStatement.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          leaseId,
          soaNo,
          statementDate,
          totalDue,
          lines: lines as unknown as Prisma.InputJsonArray,
          fileKey,
        },
        include: soaLeaseSelect,
      });
    } catch (error) {
      await this.storage.deleteObject(fileKey);
      throw error;
    }

    // SMS is best-effort: the statement exists either way, the dialog shows
    // the delivery result and offers a resend.
    if (body.sendSms) {
      const smsStatus = await this.sendSummarySms(statement, lease.tenant.contactNo, {
        unitNo: lease.unit.unitNo,
        organizationName: organization?.name ?? 'Property Management',
        dueDate: earliestDueDate(bills.map((bill) => bill.dueDate)),
      });
      statement = { ...statement, smsStatus };
    }

    return toSoaResponse(statement);
  }

  async getAllSoaStatements(query: FilterSoaDTO): Promise<PaginatedResponse<SoaResponse>> {
    const where: Prisma.SoaStatementWhereInput = {
      ...(query.leaseId && { leaseId: query.leaseId }),
      ...(query.tenantId && { lease: { tenantId: query.tenantId } }),
    };

    const [statements, total] = await Promise.all([
      this.tenantPrisma.client.soaStatement.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: soaLeaseSelect,
      }),
      this.tenantPrisma.client.soaStatement.count({ where }),
    ]);

    return toPaginated(statements.map(toSoaResponse), total, query);
  }

  /** Authenticated download — SOAs are financial documents, so no public proxy. */
  async openSoaFile(id: string): Promise<{ stream: Readable; fileName: string; contentType: string }> {
    const statement = await this.tenantPrisma.client.soaStatement.findFirst({ where: { id } });
    if (!statement) throw new NotFoundException('Statement not found');

    const object = await this.storage.getObject(statement.fileKey);
    if (!object) throw new NotFoundException('Statement file is missing from storage');
    return { stream: object.stream, fileName: `${statement.soaNo}.xlsx`, contentType: XLSX_MIME };
  }

  async resendSoaSms(id: string): Promise<SoaResponse> {
    const statement = await this.tenantPrisma.client.soaStatement.findFirst({
      where: { id },
      include: {
        ...soaLeaseSelect,
        lease: {
          select: {
            ...soaLeaseSelect.lease.select,
            tenant: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
          },
        },
      },
    });
    if (!statement) throw new NotFoundException('Statement not found');

    const organization = await this.tenantPrisma.client.organization.findUnique({
      where: { id: this.tenantPrisma.organizationId },
      select: { name: true },
    });

    const smsStatus = await this.sendSummarySms(statement, statement.lease.tenant.contactNo, {
      unitNo: statement.lease.unit.unitNo,
      organizationName: organization?.name ?? 'Property Management',
      dueDate: null,
    });
    return toSoaResponse({ ...statement, smsStatus });
  }

  /**
   * Summary only, never the full breakdown (client's requirement): kept
   * within one 160-char SMS credit where the org name allows.
   */
  private async sendSummarySms(
    statement: SoaStatement,
    contactNo: string,
    context: { unitNo: string; organizationName: string; dueDate: string | null },
  ): Promise<SoaSmsStatus> {
    const orgTag = context.organizationName.slice(0, 24);
    const due = context.dueDate ? ` due ${context.dueDate}` : '';
    const body =
      `[${orgTag}] SOA ${statement.soaNo}: PHP ${formatMoney(statement.totalDue)}${due} ` +
      `for Unit ${context.unitNo}. Pls settle on/before the due date. Full SOA at the office.`;

    const result = await this.sms.sendSms(contactNo, body);
    const smsStatus = result.ok ? SoaSmsStatus.SENT : SoaSmsStatus.FAILED;

    await this.tenantPrisma.client.smsLog.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        soaId: statement.id,
        recipient: result.recipient ?? contactNo,
        body,
        status: result.ok ? SmsLogStatus.SENT : SmsLogStatus.FAILED,
        providerMessageId: result.providerMessageId,
        error: result.error,
      },
    });
    await this.tenantPrisma.client.soaStatement.update({ where: { id: statement.id }, data: { smsStatus } });
    return smsStatus;
  }

  /** Per-org, per-year sequence — the upsert's row lock serializes callers. */
  private async nextSoaNo(year: number): Promise<string> {
    const counter = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, (tx) =>
      tx.soaCounter.upsert({
        where: { organizationId_year: { organizationId: this.tenantPrisma.organizationId, year } },
        create: { organizationId: this.tenantPrisma.organizationId, year, value: 1 },
        update: { value: { increment: 1 } },
      }),
    );
    return `SOA-${year}-${String(counter.value).padStart(4, '0')}`;
  }
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatMoney(value: Prisma.Decimal): string {
  return Number(value.toFixed(2)).toLocaleString('en-PH', { minimumFractionDigits: 2 });
}

function earliestDueDate(dates: Date[]): string | null {
  if (dates.length === 0) return null;
  const earliest = dates.reduce((min, date) => (date < min ? date : min));
  return formatDate(earliest);
}

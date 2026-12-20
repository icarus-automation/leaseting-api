import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma, SmsLogStatus, SoaSmsStatus, SoaStatement } from '@prisma/client';
import { Readable } from 'node:stream';

import { BILL_TYPE_LABELS } from '../bills/bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { assertDateOrder, containsText, everyTerm, personNameTerm } from '../../common/utils/text-search.util';
import { toRentCharges } from '../leases/lease-rent-charges.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { SmsService } from '../../core/sms/sms.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { UTILITY_BILL_TYPES, type StoredUtilityDetail, utilityChargeLines } from '../bills/utility-detail.util';
import { FilterSoaDTO } from './dto/filter-soa.dto';
import { GenerateSoaDTO } from './dto/generate-soa.dto';
import { SoaLine, buildSoaWorkbook } from './soa-workbook.util';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface SoaResponse {
  id: string;
  soaNo: string;
  statementDate: Date;
  totalDue: Prisma.Decimal;
  smsStatus: SoaSmsStatus;
  leaseId: string | null;
  ownershipId: string | null;
  createdAt: Date;
  lines: SoaLine[];
  lease: {
    id: string;
    resident: { id: string; firstName: string; lastName: string };
    unit: { id: string; unitNo: string; property: { id: string; name: string } };
  } | null;
  ownership: {
    id: string;
    resident: { id: string; firstName: string; lastName: string };
    unit: { id: string; unitNo: string; property: { id: string; name: string } };
  } | null;
}

/** A statement's lease or ownership matches `where`. */
function soaSourceWhere(where: Prisma.LeaseWhereInput & Prisma.UnitOwnershipWhereInput): Prisma.SoaStatementWhereInput {
  return { OR: [{ lease: where }, { ownership: where }] };
}

/** A word of the search box: in the SOA number, the tenant's name or the unit number. */
function soaSearchTerm(term: string): Prisma.SoaStatementWhereInput {
  return {
    OR: [
      { soaNo: containsText(term) },
      soaSourceWhere({ resident: personNameTerm(term) }),
      soaSourceWhere({ unit: { unitNo: containsText(term) } }),
    ],
  };
}

/** Each source filter is an OR across lease and ownership, so they all sit under AND. */
function buildSoaWhere(query: FilterSoaDTO): Prisma.SoaStatementWhereInput {
  const clauses = [
    query.residentId ? soaSourceWhere({ residentId: query.residentId }) : null,
    query.propertyId ? soaSourceWhere({ unit: { propertyId: query.propertyId } }) : null,
    everyTerm(query.q, soaSearchTerm),
  ].filter((clause) => clause !== null);

  return {
    ...(query.leaseId && { leaseId: query.leaseId }),
    ...(query.ownershipId && { ownershipId: query.ownershipId }),
    ...(query.smsStatus && { smsStatus: query.smsStatus }),
    ...((query.statementFrom || query.statementTo) && {
      statementDate: {
        ...(query.statementFrom && { gte: new Date(query.statementFrom) }),
        ...(query.statementTo && { lte: new Date(query.statementTo) }),
      },
    }),
    ...(clauses.length > 0 && { AND: clauses }),
  };
}

const soaSourceSelect = {
  lease: {
    select: {
      id: true,
      resident: { select: { id: true, firstName: true, lastName: true } },
      unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
    },
  },
  ownership: {
    select: {
      id: true,
      resident: { select: { id: true, firstName: true, lastName: true } },
      unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
    },
  },
} as const;

type SoaWithSource = Prisma.SoaStatementGetPayload<{ include: typeof soaSourceSelect }>;

function toSoaResponse(statement: SoaWithSource): SoaResponse {
  return {
    id: statement.id,
    soaNo: statement.soaNo,
    statementDate: statement.statementDate,
    totalDue: statement.totalDue,
    smsStatus: statement.smsStatus,
    leaseId: statement.leaseId,
    ownershipId: statement.ownershipId,
    createdAt: statement.createdAt,
    lines: statement.lines as unknown as SoaLine[],
    lease: statement.lease,
    ownership: statement.ownership,
  };
}

interface StatementSource {
  kind: 'lease' | 'ownership';
  id: string;
  rentCharges: Prisma.JsonValue | null;
  resident: { id: string; firstName: string; lastName: string; contactNo: string };
  unit: { unitNo: string; propertyId: string; property: { name: string } };
}

@Injectable()
export class SoaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly sms: SmsService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  get smsConfigured(): boolean {
    return this.sms.isConfigured;
  }

  async generateSoa(leaseId: string, body: GenerateSoaDTO, preparedBy: string): Promise<SoaResponse> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id: leaseId },
      include: {
        resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
        unit: { select: { unitNo: true, propertyId: true, property: { select: { name: true } } } },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    return this.generateForSource(
      { kind: 'lease', id: lease.id, rentCharges: lease.rentCharges, resident: lease.resident, unit: lease.unit },
      body,
      preparedBy,
    );
  }

  async generateOwnershipSoa(
    ownershipId: string,
    body: GenerateSoaDTO,
    preparedBy: string,
  ): Promise<SoaResponse> {
    const ownership = await this.tenantPrisma.client.unitOwnership.findFirst({
      where: { id: ownershipId },
      include: {
        resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
        unit: { select: { unitNo: true, propertyId: true, property: { select: { name: true } } } },
      },
    });
    if (!ownership) throw new NotFoundException('Ownership not found');
    return this.generateForSource(
      {
        kind: 'ownership',
        id: ownership.id,
        rentCharges: null,
        resident: ownership.resident,
        unit: ownership.unit,
      },
      body,
      preparedBy,
    );
  }

  private async generateForSource(
    source: StatementSource,
    body: GenerateSoaDTO,
    preparedBy: string,
  ): Promise<SoaResponse> {
    await this.propertyScope.assertProperty(source.unit.propertyId);

    const bills = await this.tenantPrisma.client.bill.findMany({
      where: {
        id: { in: body.billIds },
        ...(source.kind === 'lease' ? { leaseId: source.id } : { ownershipId: source.id }),
        status: BillStatus.UNPAID,
      },
      orderBy: { dueDate: 'asc' },
      include: { payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
    });
    if (bills.length !== body.billIds.length) {
      throw new BadRequestException('Every selected bill must be an unpaid bill of this billing account');
    }

    const rentCharges = toRentCharges(source.rentCharges);

    const lines: SoaLine[] = bills.map((bill) => {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const balance = bill.amount.minus(paid);
      const label = BILL_TYPE_LABELS[bill.type] ?? bill.type;
      const dueDate = formatDate(bill.dueDate);
      const detail = bill.utilityDetail as StoredUtilityDetail | null;
      if (detail && UTILITY_BILL_TYPES.includes(bill.type)) {
        // The bill's own stored amounts, never worked out again from rates.
        const chargeLines = utilityChargeLines(detail, bill.amount);
        return {
          kind: 'utility',
          label,
          coveredPeriod: `${formatDate(new Date(detail.periodFrom))} to ${formatDate(new Date(detail.periodTo))}`,
          previousReading: detail.previousReading,
          presentReading: detail.presentReading,
          consumed: new Prisma.Decimal(detail.presentReading).minus(detail.previousReading).toFixed(2),
          multiplier: detail.multiplier,
          breakdown: paid.isZero() || chargeLines.length === 0
            ? chargeLines
            : [...chargeLines, { label: 'Paid', amount: paid.negated().toFixed(2) }],
          netDue: balance.toFixed(2),
        };
      }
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

    // UTC midnight of the Manila day, so its UTC parts are the Manila date whatever zone the server runs in.
    const statementDate = dateOnlyToday();
    const soaNo = await this.nextSoaNo(statementDate.getUTCFullYear());

    const workbook = await buildSoaWorkbook({
      organizationName: organization?.name ?? 'Property Management',
      soaNo,
      statementDate: formatDate(statementDate),
      propertyName: source.unit.property.name,
      unitNo: source.unit.unitNo,
      residentName: `${source.resident.firstName} ${source.resident.lastName}`,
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

    let statement: SoaWithSource;
    try {
      statement = await this.tenantPrisma.client.soaStatement.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          leaseId: source.kind === 'lease' ? source.id : null,
          ownershipId: source.kind === 'ownership' ? source.id : null,
          soaNo,
          statementDate,
          totalDue,
          lines: lines as unknown as Prisma.InputJsonArray,
          fileKey,
        },
        include: soaSourceSelect,
      });
    } catch (error) {
      await this.storage.deleteObject(fileKey);
      throw error;
    }

    if (body.sendSms) {
      const smsStatus = await this.sendSummarySms(statement, source.resident.contactNo, {
        unitNo: source.unit.unitNo,
        organizationName: organization?.name ?? 'Property Management',
        dueDate: earliestDueDate(bills.map((bill) => bill.dueDate)),
      });
      statement = { ...statement, smsStatus };
    }

    return toSoaResponse(statement);
  }

  async getAllSoaStatements(query: FilterSoaDTO): Promise<PaginatedResponse<SoaResponse>> {
    assertDateOrder(query.statementFrom, query.statementTo, ['statementFrom', 'statementTo']);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const where: Prisma.SoaStatementWhereInput = scope.soaStatementWhere(buildSoaWhere(query));

    const [statements, total] = await Promise.all([
      this.tenantPrisma.client.soaStatement.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: soaSourceSelect,
      }),
      this.tenantPrisma.client.soaStatement.count({ where }),
    ]);

    return toPaginated(statements.map(toSoaResponse), total, query);
  }

  async openSoaFile(id: string): Promise<{ stream: Readable; fileName: string; contentType: string }> {
    const statement = await this.tenantPrisma.client.soaStatement.findFirst({
      where: { id },
      include: {
        lease: { select: { unit: { select: { propertyId: true } } } },
        ownership: { select: { unit: { select: { propertyId: true } } } },
      },
    });
    if (!statement) throw new NotFoundException('Statement not found');
    const unit = statement.lease?.unit ?? statement.ownership?.unit;
    if (!unit) throw new NotFoundException('Statement billing source not found');
    await this.propertyScope.assertProperty(unit.propertyId);

    const object = await this.storage.getObject(statement.fileKey);
    if (!object) throw new NotFoundException('Statement file is missing from storage');
    return { stream: object.stream, fileName: `${statement.soaNo}.xlsx`, contentType: XLSX_MIME };
  }

  async resendSoaSms(id: string): Promise<SoaResponse> {
    const statement = await this.tenantPrisma.client.soaStatement.findFirst({
      where: { id },
      include: {
        lease: {
          select: {
            id: true,
            resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
            unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
          },
        },
        ownership: {
          select: {
            id: true,
            resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
            unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
          },
        },
      },
    });
    if (!statement) throw new NotFoundException('Statement not found');
    const source = statement.lease ?? statement.ownership;
    if (!source) throw new NotFoundException('Statement billing source not found');
    await this.propertyScope.assertProperty(source.unit.property.id);

    const organization = await this.tenantPrisma.client.organization.findUnique({
      where: { id: this.tenantPrisma.organizationId },
      select: { name: true },
    });

    const smsStatus = await this.sendSummarySms(statement, source.resident.contactNo, {
      unitNo: source.unit.unitNo,
      organizationName: organization?.name ?? 'Property Management',
      dueDate: null,
    });
    return toSoaResponse({ ...statement, smsStatus });
  }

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

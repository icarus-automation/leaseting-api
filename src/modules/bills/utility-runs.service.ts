import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BillType, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter, billsUtilityFilter } from '../leases/lease-filters.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { NOT_CANCELLED } from './bill-cancellation';
import { BILL_TYPE_LABELS } from './bill-type-labels.const';
import { leaseBillSource, ownershipBillSource } from './bill-source';
import { rentDueDate } from './billing-period.util';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import { UtilityDetailDTO } from './dto/utility-detail.dto';
import { assertUtilityBillType, utilityBillFields } from './utility-detail.util';

interface UtilityRunIdentity {
  leaseId?: string;
  ownershipId?: string;
}

export interface UtilityRunPreviewRow extends UtilityRunIdentity {
  unitNo: string;
  residentName: string;
  dueDay: number;
  previousReading: string | null;
  lastPeriodTo: string | null;
}

export interface UtilityRunSkippedRow extends UtilityRunIdentity {
  unitNo: string;
  reason: string;
}

export interface UtilityRunResult {
  created: number;
  skipped: UtilityRunSkippedRow[];
  totalAmount: string;
}

interface StoredReading {
  presentReading?: string;
  periodTo?: string;
}

interface UtilityBillingAccount {
  kind: 'lease' | 'ownership';
  id: string;
  residentId: string;
  dueDay: number;
  unit: { unitNo: string };
  resident: { firstName: string; lastName: string };
}

const accountKey = (kind: UtilityBillingAccount['kind'], id: string): string => `${kind}:${id}`;

function rowKey(row: UtilityRunIdentity): string | null {
  if (Boolean(row.leaseId) === Boolean(row.ownershipId)) return null;
  return row.leaseId ? accountKey('lease', row.leaseId) : accountKey('ownership', row.ownershipId!);
}

function accountIdentity(account: UtilityBillingAccount): UtilityRunIdentity {
  return account.kind === 'lease' ? { leaseId: account.id } : { ownershipId: account.id };
}

@Injectable()
export class UtilityRunsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async previewRun(query: PreviewUtilityRunDTO): Promise<UtilityRunPreviewRow[]> {
    assertUtilityBillType(query.type);
    await this.propertyScope.assertProperty(query.propertyId);
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: query.propertyId, isArchived: false },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');

    const accounts = await this.billedPropertyAccounts(query.propertyId, query.type);
    if (accounts.length === 0) return [];

    const leaseIds = accounts.filter((account) => account.kind === 'lease').map((account) => account.id);
    const ownershipIds = accounts.filter((account) => account.kind === 'ownership').map((account) => account.id);

    const lastBills = await this.tenantPrisma.client.bill.findMany({
      where: {
        type: query.type,
        OR: [{ leaseId: { in: leaseIds } }, { ownershipId: { in: ownershipIds } }],
        utilityDetail: { not: Prisma.DbNull },
        // A cancelled bill's reading is not carried forward as the previous one.
        ...NOT_CANCELLED,
      },
      orderBy: { dueDate: 'desc' },
      select: { leaseId: true, ownershipId: true, utilityDetail: true },
    });
    const readings = new Map<string, StoredReading>();
    for (const bill of lastBills) {
      const key = bill.leaseId
        ? accountKey('lease', bill.leaseId)
        : bill.ownershipId
          ? accountKey('ownership', bill.ownershipId)
          : null;
      if (key && !readings.has(key)) readings.set(key, bill.utilityDetail as StoredReading);
    }

    return accounts.map((account) => {
      const reading = readings.get(accountKey(account.kind, account.id));
      return {
        ...accountIdentity(account),
        unitNo: account.unit.unitNo,
        residentName: `${account.resident.firstName} ${account.resident.lastName}`,
        dueDay: account.dueDay,
        previousReading: reading?.presentReading ?? null,
        lastPeriodTo: reading?.periodTo ?? null,
      };
    });
  }

  async createRun(body: CreateUtilityRunDTO): Promise<UtilityRunResult> {
    assertUtilityBillType(body.type);
    await this.propertyScope.assertProperty(body.propertyId);
    const rate = this.resolveRate(body);

    const accounts = await this.billedPropertyAccounts(body.propertyId, body.type);
    const accountByKey = new Map(accounts.map((account) => [accountKey(account.kind, account.id), account]));
    for (const row of body.rows) {
      const key = rowKey(row);
      if (!key || !accountByKey.has(key)) {
        throw new BadRequestException(
          `Every row must be an active lease of the selected property where Leaseting bills ${BILL_TYPE_LABELS[body.type].toLowerCase()}, or a current ownership with that utility enabled`,
        );
      }
    }
    const duplicate = body.rows.find(
      (row, index) => body.rows.findIndex((other) => rowKey(other) === rowKey(row)) !== index,
    );
    if (duplicate) throw new BadRequestException('Duplicate billing account in the run');

    const billingPeriod = new Date(`${body.billingMonth}-01`);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const existing = await tx.bill.findMany({
        where: {
          type: body.type,
          billingPeriod,
          ...NOT_CANCELLED,
          OR: [
            { leaseId: { in: body.rows.flatMap((row) => (row.leaseId ? [row.leaseId] : [])) } },
            { ownershipId: { in: body.rows.flatMap((row) => (row.ownershipId ? [row.ownershipId] : [])) } },
          ],
        },
        select: { leaseId: true, ownershipId: true },
      });
      const alreadyBilled = new Set(
        existing.flatMap((bill) => {
          if (bill.leaseId) return [accountKey('lease', bill.leaseId)];
          if (bill.ownershipId) return [accountKey('ownership', bill.ownershipId)];
          return [];
        }),
      );

      const skipped: UtilityRunSkippedRow[] = [];
      const bills: Prisma.BillCreateManyInput[] = [];
      let totalAmount = new Prisma.Decimal(0);

      for (const row of body.rows) {
        const key = rowKey(row)!;
        const account = accountByKey.get(key)!;
        if (alreadyBilled.has(key)) {
          skipped.push({
            ...accountIdentity(account),
            unitNo: account.unit.unitNo,
            reason: 'Already billed for this month',
          });
          continue;
        }

        const detail: UtilityDetailDTO = Object.assign(new UtilityDetailDTO(), {
          periodFrom: body.periodFrom,
          periodTo: body.periodTo,
          previousReading: row.previousReading,
          presentReading: row.presentReading,
          multiplier: rate.perUnit,
          adminFeeRate: body.adminFeeRate,
          vatRate: body.vatRate,
          taxBasis: body.taxBasis,
          whtRate: body.whtRate,
          totalBillAmount: rate.derived ? body.totalBillAmount : undefined,
          totalConsumption: rate.derived ? body.totalConsumption : undefined,
        });
        const { amount, utilityDetail } = utilityBillFields(detail);
        if (amount.lessThanOrEqualTo(0)) {
          skipped.push({
            ...accountIdentity(account),
            unitNo: account.unit.unitNo,
            reason: 'Computed amount is zero',
          });
          continue;
        }

        bills.push({
          organizationId,
          ...(account.kind === 'lease' ? leaseBillSource(account) : ownershipBillSource(account)),
          type: body.type,
          amount,
          dueDate: rentDueDate(billingPeriod, account.dueDay),
          billingPeriod,
          utilityDetail,
        });
        totalAmount = totalAmount.plus(amount);
      }
      if (bills.length > 0) await tx.bill.createMany({ data: bills });

      return { created: bills.length, skipped, totalAmount: totalAmount.toFixed(2) };
    });
  }

  private resolveRate(body: CreateUtilityRunDTO): { perUnit: number; derived: boolean } {
    const hasDirect = body.ratePerUnit != null;
    const hasDerived = body.totalBillAmount != null && body.totalConsumption != null;
    if (hasDirect === hasDerived) {
      throw new BadRequestException(
        'Enter a price per unit, or the provider bill total and the total usage, not both.',
      );
    }
    if (hasDirect) return { perUnit: body.ratePerUnit!, derived: false };
    const rate = new Prisma.Decimal(body.totalBillAmount!).div(body.totalConsumption!).toDecimalPlaces(4);
    if (rate.lessThanOrEqualTo(0)) throw new BadRequestException('The price per unit must be above zero.');
    return { perUnit: rate.toNumber(), derived: true };
  }

  /** The property's active leases where Leaseting bills this utility: the only ones a run lists. */
  private billedPropertyLeases(propertyId: string, type: BillType) {
    return this.tenantPrisma.client.lease.findMany({
      where: { ...activeLeaseFilter(dateOnlyToday()), ...billsUtilityFilter(type), unit: { propertyId } },
      orderBy: { unit: { unitNo: 'asc' } },
      select: {
        id: true,
        residentId: true,
        dueDay: true,
        unit: { select: { unitNo: true } },
        resident: { select: { firstName: true, lastName: true } },
      },
    });
  }

  /** Current owners whose copied ownership setting enables this utility. */
  private billedPropertyOwnerships(propertyId: string, type: BillType) {
    return this.tenantPrisma.client.unitOwnership.findMany({
      where: {
        endDate: null,
        startDate: { lte: dateOnlyToday() },
        ...(type === BillType.ELECTRICITY ? { billsElectricity: true } : { billsWater: true }),
        unit: { propertyId },
      },
      orderBy: { unit: { unitNo: 'asc' } },
      select: {
        id: true,
        residentId: true,
        unit: { select: { unitNo: true, property: { select: { duesDueDay: true } } } },
        resident: { select: { firstName: true, lastName: true } },
      },
    });
  }

  private async billedPropertyAccounts(propertyId: string, type: BillType): Promise<UtilityBillingAccount[]> {
    const [leases, ownerships] = await Promise.all([
      this.billedPropertyLeases(propertyId, type),
      this.billedPropertyOwnerships(propertyId, type),
    ]);
    return [
      ...leases.map((lease) => ({ ...lease, kind: 'lease' as const })),
      ...ownerships.map((ownership) => ({
        id: ownership.id,
        residentId: ownership.residentId,
        dueDay: ownership.unit.property.duesDueDay,
        unit: { unitNo: ownership.unit.unitNo },
        resident: ownership.resident,
        kind: 'ownership' as const,
      })),
    ];
  }
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BillType, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter, billsUtilityFilter } from '../leases/lease-filters.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { BILL_TYPE_LABELS } from './bill-type-labels.const';
import { leaseBillSource } from './bill-source';
import { rentDueDate } from './billing-period.util';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import { UtilityDetailDTO } from './dto/utility-detail.dto';
import {
  assertUtilityBillType,
  computeUtilityBreakdown,
  toUtilityDetailJson,
} from './utility-detail.util';

export interface UtilityRunPreviewRow {
  leaseId: string;
  unitNo: string;
  residentName: string;
  dueDay: number;
  previousReading: string | null;
  lastPeriodTo: string | null;
}

export interface UtilityRunSkippedRow {
  leaseId: string;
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

    const leases = await this.billedPropertyLeases(query.propertyId, query.type);
    if (leases.length === 0) return [];

    const lastBills = await this.tenantPrisma.client.bill.findMany({
      where: {
        type: query.type,
        leaseId: { in: leases.map((lease) => lease.id) },
        utilityDetail: { not: Prisma.DbNull },
      },
      orderBy: [{ leaseId: 'asc' }, { dueDate: 'desc' }],
      distinct: ['leaseId'],
      select: { leaseId: true, utilityDetail: true },
    });
    const readings = new Map(lastBills.map((bill) => [bill.leaseId, bill.utilityDetail as StoredReading]));

    return leases.map((lease) => {
      const reading = readings.get(lease.id);
      return {
        leaseId: lease.id,
        unitNo: lease.unit.unitNo,
        residentName: `${lease.resident.firstName} ${lease.resident.lastName}`,
        dueDay: lease.dueDay,
        previousReading: reading?.presentReading ?? null,
        lastPeriodTo: reading?.periodTo ?? null,
      };
    });
  }

  async createRun(body: CreateUtilityRunDTO): Promise<UtilityRunResult> {
    assertUtilityBillType(body.type);
    await this.propertyScope.assertProperty(body.propertyId);
    const rate = this.resolveRate(body);

    const leases = await this.billedPropertyLeases(body.propertyId, body.type);
    const leaseById = new Map(leases.map((lease) => [lease.id, lease]));
    for (const row of body.rows) {
      if (!leaseById.has(row.leaseId)) {
        throw new BadRequestException(
          `Every row must be an active lease of the selected property where Leaseting bills ${BILL_TYPE_LABELS[body.type].toLowerCase()}`,
        );
      }
    }
    const duplicate = body.rows.find(
      (row, index) => body.rows.findIndex((other) => other.leaseId === row.leaseId) !== index,
    );
    if (duplicate) throw new BadRequestException('Duplicate lease in the run');

    const billingPeriod = new Date(`${body.billingMonth}-01`);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const existing = await tx.bill.findMany({
        where: { type: body.type, billingPeriod, leaseId: { in: body.rows.map((row) => row.leaseId) } },
        select: { leaseId: true },
      });
      const alreadyBilled = new Set(existing.map((bill) => bill.leaseId));

      const skipped: UtilityRunSkippedRow[] = [];
      let created = 0;
      let totalAmount = new Prisma.Decimal(0);

      for (const row of body.rows) {
        const lease = leaseById.get(row.leaseId)!;
        if (alreadyBilled.has(row.leaseId)) {
          skipped.push({
            leaseId: row.leaseId,
            unitNo: lease.unit.unitNo,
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
          whtRate: body.whtRate,
          totalBillAmount: rate.derived ? body.totalBillAmount : undefined,
          totalConsumption: rate.derived ? body.totalConsumption : undefined,
        });
        const breakdown = computeUtilityBreakdown(detail);
        if (breakdown.netDue.lessThanOrEqualTo(0)) {
          skipped.push({ leaseId: row.leaseId, unitNo: lease.unit.unitNo, reason: 'Computed amount is zero' });
          continue;
        }

        await tx.bill.create({
          data: {
            organizationId,
            ...leaseBillSource(lease),
            type: body.type,
            amount: breakdown.netDue,
            dueDate: rentDueDate(billingPeriod, lease.dueDay),
            billingPeriod,
            utilityDetail: toUtilityDetailJson(detail),
          },
        });
        created += 1;
        totalAmount = totalAmount.plus(breakdown.netDue);
      }

      return { created, skipped, totalAmount: totalAmount.toFixed(2) };
    });
  }

  private resolveRate(body: CreateUtilityRunDTO): { perUnit: number; derived: boolean } {
    const hasDirect = body.ratePerUnit != null;
    const hasDerived = body.totalBillAmount != null && body.totalConsumption != null;
    if (hasDirect === hasDerived) {
      throw new BadRequestException(
        'Provide either ratePerUnit or totalBillAmount + totalConsumption, not both',
      );
    }
    if (hasDirect) return { perUnit: body.ratePerUnit!, derived: false };
    const rate = new Prisma.Decimal(body.totalBillAmount!).div(body.totalConsumption!).toDecimalPlaces(4);
    if (rate.lessThanOrEqualTo(0)) throw new BadRequestException('Derived rate must be above zero');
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
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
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
  tenantName: string;
  /** The lease's monthly due day — each bill falls due on it, like rent. */
  dueDay: number;
  /** The last utility bill's present reading — this run's starting point. */
  previousReading: string | null;
  /** End of the period that reading covered, for staff sanity checks. */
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

/**
 * Batch monthly utility billing for one property: staff enter this month's
 * meter readings against auto-carried previous readings, and every bill is
 * computed and created in one transaction.
 */
@Injectable()
export class UtilityRunsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
  ) {}

  async previewRun(query: PreviewUtilityRunDTO): Promise<UtilityRunPreviewRow[]> {
    assertUtilityBillType(query.type);
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: query.propertyId, isArchived: false },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');

    const leases = await this.activePropertyLeases(query.propertyId);
    if (leases.length === 0) return [];

    // Latest reading-carrying bill per lease in one query.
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
        tenantName: `${lease.tenant.firstName} ${lease.tenant.lastName}`,
        dueDay: lease.dueDay,
        previousReading: reading?.presentReading ?? null,
        lastPeriodTo: reading?.periodTo ?? null,
      };
    });
  }

  async createRun(body: CreateUtilityRunDTO): Promise<UtilityRunResult> {
    assertUtilityBillType(body.type);
    const rate = this.resolveRate(body);

    const leases = await this.activePropertyLeases(body.propertyId);
    const leaseById = new Map(leases.map((lease) => [lease.id, lease]));
    for (const row of body.rows) {
      if (!leaseById.has(row.leaseId)) {
        throw new BadRequestException('Every row must be an active lease of the selected property');
      }
    }
    const duplicate = body.rows.find(
      (row, index) => body.rows.findIndex((other) => other.leaseId === row.leaseId) !== index,
    );
    if (duplicate) throw new BadRequestException('Duplicate lease in the run');

    const billingPeriod = new Date(`${body.billingMonth}-01`);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      // Rerunning a month must not double-bill: rows already billed for this
      // period are reported back as skipped, everything else is created. The
      // (leaseId, type, billingPeriod) unique backstops concurrent runs.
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
            leaseId: row.leaseId,
            type: body.type,
            amount: breakdown.netDue,
            // Utilities fall due on the tenant's own lease due day, in the
            // billed month — exactly like rent (dueDay clamped to month length).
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

  /** Exactly one rate source: direct ₱/unit, or provider total ÷ consumption. */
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

  private activePropertyLeases(propertyId: string) {
    return this.tenantPrisma.client.lease.findMany({
      where: { ...activeLeaseFilter(dateOnlyToday()), unit: { propertyId } },
      orderBy: { unit: { unitNo: 'asc' } },
      select: {
        id: true,
        dueDay: true,
        unit: { select: { unitNo: true } },
        tenant: { select: { firstName: true, lastName: true } },
      },
    });
  }
}

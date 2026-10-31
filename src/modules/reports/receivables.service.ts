import { BadRequestException, Injectable } from '@nestjs/common';

import { dateOnlyToday, daysBetweenUtc } from '../../common/utils/date.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ArAgingQueryDTO } from './dto/ar-aging-query.dto';
import { fetchOutstandingBills } from './receivables.query';
import {
  ArAgingDetail,
  ArAgingSummary,
  OutstandingBill,
  bucketFor,
  buildAgingDetail,
  buildAgingSummary,
} from './receivables.util';

@Injectable()
export class ReceivablesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getDetail(query: ArAgingQueryDTO): Promise<ArAgingDetail> {
    const asOf = resolveAsOf(query.asOf);
    return buildAgingDetail(await this.rowsFor(query, asOf), asOf);
  }

  async getSummary(query: ArAgingQueryDTO): Promise<ArAgingSummary> {
    const asOf = resolveAsOf(query.asOf);
    return buildAgingSummary(await this.rowsFor(query, asOf), asOf);
  }

  private async rowsFor(query: ArAgingQueryDTO, asOf: Date): Promise<OutstandingBill[]> {
    const propertyScope = await this.propertyScope.resolve();
    if (query.propertyId) propertyScope.assertIncludes(query.propertyId);
    const bills = await fetchOutstandingBills(this.tenantPrisma.client, {
      asOf,
      propertyId: query.propertyId,
      propertyScope,
    });
    if (!query.bucket) return bills;
    return bills.filter((bill) => bucketFor(daysBetweenUtc(bill.dueDate, asOf)) === query.bucket);
  }
}

export function resolveAsOf(value?: string): Date {
  const today = dateOnlyToday();
  if (!value) return today;

  const asOf = new Date(value);
  if (asOf > today) {
    throw new BadRequestException('That date has not arrived yet. Pick today or an earlier date.');
  }
  return asOf;
}

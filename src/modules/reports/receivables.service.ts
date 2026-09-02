import { BadRequestException, Injectable } from '@nestjs/common';

import { dateOnlyToday, daysBetweenUtc } from '../../common/utils/date.util';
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

/**
 * Accounts-receivable aging, detail and summary.
 *
 * Both reports read the same rows through {@link outstandingBills} and differ
 * only in how much of the result they render, so the summary can never quote a
 * total the detail cannot account for.
 */
@Injectable()
export class ReceivablesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getDetail(query: ArAgingQueryDTO): Promise<ArAgingDetail> {
    const asOf = resolveAsOf(query.asOf);
    return buildAgingDetail(await this.rowsFor(query, asOf), asOf);
  }

  async getSummary(query: ArAgingQueryDTO): Promise<ArAgingSummary> {
    const asOf = resolveAsOf(query.asOf);
    return buildAgingSummary(await this.rowsFor(query, asOf), asOf);
  }

  /**
   * Bucket narrowing is applied to the input rather than the finished report,
   * so every subtotal, column total and count downstream is computed from the
   * same rows the reader is looking at.
   */
  private async rowsFor(query: ArAgingQueryDTO, asOf: Date): Promise<OutstandingBill[]> {
    const bills = await fetchOutstandingBills(this.tenantPrisma.client, {
      asOf,
      propertyId: query.propertyId,
    });
    if (!query.bucket) return bills;
    return bills.filter((bill) => bucketFor(daysBetweenUtc(bill.dueDate, asOf)) === query.bucket);
  }
}

/**
 * Defaults to today on the Manila clock, which is the clock the reader is on.
 *
 * Sending no date at all is how the app asks for a report dated now, and it is
 * what every "Today" run does: the server owns the current date, so a browser
 * whose clock disagrees can never ask for a report dated tomorrow.
 *
 * A date that has not happened is refused rather than quietly aged forward. A
 * report headed with a future date reads as fact and is not one.
 */
export function resolveAsOf(value?: string): Date {
  const today = dateOnlyToday();
  if (!value) return today;

  const asOf = new Date(value);
  if (asOf > today) {
    throw new BadRequestException('That date has not arrived yet. Pick today or an earlier date.');
  }
  return asOf;
}

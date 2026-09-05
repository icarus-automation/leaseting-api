import { BadRequestException, Injectable } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';

import { BILL_TYPE_LABELS } from '../../common/constants/bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../common/constants/confirmed-payment.const';
import { dateOnlyToday } from '../../common/utils/date.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CalendarQueryDTO } from './dto/calendar-query.dto';
import { CalendarEvent, CalendarEventStatus, CalendarFeed } from './calendar.types';

const DAY_MS = 86_400_000;
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_SOURCE_ROWS = 5000;
const relations = {
  tenant: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const;

type Context = {
  tenant: { id: string; firstName: string; lastName: string } | null;
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
};

function context(row: Context) {
  return {
    property: row.unit.property,
    unit: { id: row.unit.id, unitNo: row.unit.unitNo },
    tenant: row.tenant
      ? { id: row.tenant.id, name: `${row.tenant.firstName} ${row.tenant.lastName}` }
      : null,
  };
}

function dateOnly(date: Date): string { return date.toISOString().slice(0, 10); }
function manilaDay(instant: Date): string {
  return dateOnly(new Date(instant.getTime() + MANILA_OFFSET_MS));
}

function jsonObject(value: Prisma.JsonValue | undefined): Prisma.JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** Older saved walks kept the same planned date in lease-terms. Never write on read. */
export function plannedMoveIn(steps: Prisma.JsonValue): string | null {
  const state = jsonObject(steps);
  const overview = jsonObject(jsonObject(state?.['overview'])?.['data']);
  const legacy = jsonObject(jsonObject(state?.['lease-terms'])?.['data']);
  const value = overview?.['startDate'] ?? legacy?.['startDate'];
  if (typeof value !== 'string') return null;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(day);
  return Number.isFinite(parsed.getTime()) && dateOnly(parsed) === day ? day : null;
}

@Injectable()
export class CalendarService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  getProperties() {
    // Include archived properties so retained financial history is still filterable.
    return this.tenantPrisma.client.property.findMany({
      where: { organizationId: this.tenantPrisma.organizationId },
      select: { id: true, name: true, isArchived: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async getEvents(query: CalendarQueryDTO): Promise<CalendarFeed> {
    const start = new Date(query.start);
    const end = new Date(query.end);
    const days = (end.getTime() - start.getTime()) / DAY_MS;
    if (!Number.isFinite(days) || days <= 0 || days > 93
      || dateOnly(start) !== query.start || dateOnly(end) !== query.end) {
      throw new BadRequestException('Choose a valid calendar range of 1 to 93 days.');
    }

    const db = this.tenantPrisma.client;
    const organizationId = this.tenantPrisma.organizationId;
    const unitFilter = query.propertyId ? { propertyId: query.propertyId } : {};
    const inRange = (day: string) => day >= query.start && day < query.end;
    const range = { gte: start, lt: end };
    const today = dateOnly(dateOnlyToday());

    // The database bounds each source, including dates nested in saved onboarding JSON.
    // No paginated list APIs, per-entry requests, recurrence guesses, or calendar table.
    const [leases, bills, onboardings] = await Promise.all([
      db.lease.findMany({
        where: {
          organizationId, unit: unitFilter,
          OR: [
            { startDate: range }, { endDate: range },
            { terminatedAt: {
              gte: new Date(start.getTime() - MANILA_OFFSET_MS),
              lt: new Date(end.getTime() - MANILA_OFFSET_MS),
            } },
          ],
        },
        select: { id: true, startDate: true, endDate: true, terminatedAt: true, ...relations },
        take: MAX_SOURCE_ROWS + 1,
      }),
      db.bill.findMany({
        where: { organizationId, dueDate: range, lease: { unit: unitFilter } },
        select: {
          id: true, type: true, dueDate: true, status: true, amount: true, leaseId: true,
          payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
          lease: { select: relations },
        },
        take: MAX_SOURCE_ROWS + 1,
      }),
      db.tenantOnboarding.findMany({
        where: {
          organizationId, status: 'IN_PROGRESS', leaseId: null,
          unit: { ...unitFilter, isArchived: false, property: { isArchived: false } },
          OR: ['overview', 'lease-terms'].map((step) => ({
            stepsState: { path: [step, 'data', 'startDate'], gte: query.start, lt: query.end },
          })),
        },
        select: { id: true, stepsState: true, ...relations },
        take: MAX_SOURCE_ROWS + 1,
      }),
    ]);

    if ([leases, bills, onboardings].some((rows) => rows.length > MAX_SOURCE_ROWS)) {
      throw new BadRequestException('This calendar range has too many entries. Select a property or a shorter date range.');
    }

    const events: CalendarEvent[] = [];
    for (const lease of leases) {
      const startDay = dateOnly(lease.startDate);
      const scheduledEnd = dateOnly(lease.endDate);
      const terminationDay = lease.terminatedAt ? manilaDay(lease.terminatedAt) : null;
      const terminatedEarly = terminationDay !== null && terminationDay <= scheduledEnd;
      const endDay = terminatedEarly ? terminationDay : scheduledEnd;
      const base = { ...context(lease), sourceId: lease.id, leaseId: lease.id, amount: null, balance: null };
      if (inRange(startDay) && startDay <= endDay) {
        events.push({
          ...base, id: `lease-start:${lease.id}`, type: 'LEASE_START', title: 'Lease starts', date: startDay,
          status: startDay < today ? 'COMPLETED' : startDay === today ? 'TODAY' : 'UPCOMING',
          statusLabel: startDay < today ? 'Started' : 'Scheduled',
        });
      }
      if (inRange(endDay)) {
        events.push({
          ...base, id: `lease-end:${lease.id}`, type: 'LEASE_END',
          title: terminatedEarly ? 'Lease terminated' : 'Lease ends', date: endDay,
          status: terminatedEarly ? 'TERMINATED' : endDay < today ? 'COMPLETED'
            : endDay === today ? 'TODAY' : 'UPCOMING',
          statusLabel: terminatedEarly ? 'Terminated' : endDay < today ? 'Ended'
            : 'Scheduled',
        });
      }
    }

    for (const bill of bills) {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      // PAID is authoritative for legacy bills that predate the payments ledger.
      const balance = bill.status === BillStatus.PAID ? new Prisma.Decimal(0)
        : Prisma.Decimal.max(0, bill.amount.minus(paid));
      const day = dateOnly(bill.dueDate);
      const status: CalendarEventStatus = balance.isZero() ? 'PAID' : day < today ? 'OVERDUE'
        : day === today ? 'TODAY' : 'DUE';
      // One payment label; partial payments remain visible in the outstanding balance.
      const statusLabel = status === 'PAID' ? 'Paid' : status === 'OVERDUE' ? 'Overdue'
        : status === 'TODAY' ? 'Due today' : 'Due';
      events.push({
        ...context(bill.lease), id: `bill-due:${bill.id}`, type: 'BILL_DUE',
        title: `${BILL_TYPE_LABELS[bill.type]} due`, date: day, status, statusLabel,
        sourceId: bill.id, leaseId: bill.leaseId,
        amount: bill.amount.toFixed(2), balance: balance.toFixed(2),
      });
    }

    for (const onboarding of onboardings) {
      const day = plannedMoveIn(onboarding.stepsState);
      if (!onboarding.unit || !day || !inRange(day)) continue;
      events.push({
        ...context({ ...onboarding, unit: onboarding.unit }),
        id: `move-in:${onboarding.id}`, type: 'MOVE_IN', title: 'Planned move-in', date: day,
        status: day < today ? 'OVERDUE' : day === today ? 'TODAY' : 'IN_PROGRESS',
        statusLabel: day < today ? 'Past planned date' : 'Planned',
        sourceId: onboarding.id, leaseId: null, amount: null, balance: null,
      });
    }

    events.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    return { events, today, timeZone: 'Asia/Manila' };
  }
}

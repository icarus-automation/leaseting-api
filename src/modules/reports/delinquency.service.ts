import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { SmsService } from '../../core/sms/sms.service';
import { fetchReminders, fetchResidentStandings } from './delinquency.query';
import { DelinquencyReport, REMINDER_ATTRIBUTION_DAYS, buildEffectiveness, buildProfiles } from './delinquency.util';
import { DelinquencyQueryDTO } from './dto/delinquency-query.dto';
import { resolveAsOf } from './receivables.service';
import { toDateOnly } from './report-format.util';

@Injectable()
export class DelinquencyService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly sms: SmsService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getReport(query: DelinquencyQueryDTO): Promise<DelinquencyReport> {
    const asOf = resolveAsOf(query.asOf);
    const windowFrom = monthsBefore(asOf, query.months);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);

    const filter = {
      windowFrom,
      asOf,
      propertyId: query.propertyId,
      scopePropertyIds: scope.propertyIds,
      residentId: query.residentId,
    };
    const [standings, reminders] = await Promise.all([
      fetchResidentStandings(this.tenantPrisma, filter),
      fetchReminders(this.tenantPrisma, filter),
    ]);
    const residents = buildProfiles(standings, reminders.logs);

    return {
      asOf: toDateOnly(asOf),
      windowFrom: toDateOnly(windowFrom),
      months: query.months,
      residents: query.summary ? residents.map((resident) => ({ ...resident, reminders: [] })) : residents,
      effectiveness: buildEffectiveness(reminders.bills, reminders.logs),
      effectivenessWindowDays: REMINDER_ATTRIBUTION_DAYS,
      totals: {
        residentCount: residents.length,
        chronicCount: residents.filter((resident) => resident.tier === 'chronic').length,
        criticalCount: residents.filter((resident) => resident.tier === 'critical').length,
        openOverdue: residents
          .reduce((sum, resident) => sum.plus(resident.openOverdueAmount), new Prisma.Decimal(0))
          .toFixed(2),
        remindersSent: residents.reduce((count, resident) => count + resident.remindersSent, 0),
      },
      smsEnabled: this.sms.isConfigured,
    };
  }
}

function monthsBefore(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, date.getUTCDate()));
}

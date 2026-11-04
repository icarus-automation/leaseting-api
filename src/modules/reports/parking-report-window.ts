import { BadRequestException } from '@nestjs/common';

import { dateOnlyToday } from '../../common/utils/date.util';
import { toDateOnly } from './report-format.util';

/** The report's Manila date range, defaulting to the first of this month through today. */
export function resolveParkingReportWindow(query: { from?: string; to?: string }): { from: string; to: string } {
  const today = dateOnlyToday();
  const from =
    query.from ?? toDateOnly(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)));
  const to = query.to ?? toDateOnly(today);

  if (from > to) {
    throw new BadRequestException('The start of the range must fall on or before its end');
  }
  return { from, to };
}

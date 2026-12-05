import { FilterParkingRevenueTrendsDTO } from './filter-parking-revenue-trends.dto';

/**
 * The same query as revenue trends, so the same query string gives the same
 * window. `granularity` only picks the default lookback (30 days, 12 weeks, or
 * 12 months) and the longest range allowed; the hours are never split by it.
 */
export class FilterParkingPeakHoursDTO extends FilterParkingRevenueTrendsDTO {}

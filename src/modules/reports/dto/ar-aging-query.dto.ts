import { IsDateString, IsIn, IsOptional, IsUUID } from 'class-validator';

import { AGING_BUCKETS } from '../receivables.util';
import type { AgingBucketKey } from '../receivables.util';

const BUCKET_KEYS: AgingBucketKey[] = AGING_BUCKETS.map((bucket) => bucket.key);

export class ArAgingQueryDTO {
  /**
   * The date the figures are stated as of, yyyy-MM-dd. Defaults to today.
   *
   * Aging is a snapshot, not a window: back-date this to a month-end and the
   * report ignores every payment recorded since, which is what makes it tie to
   * the books instead of to the present moment.
   */
  @IsOptional()
  @IsDateString()
  asOf?: string;

  /** Narrows to leases on units in one property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /**
   * Narrows to a single aging column — how the summary drills into the detail.
   * Applied server-side so the totals can never disagree with the rows shown.
   */
  @IsOptional()
  @IsIn(BUCKET_KEYS)
  bucket?: AgingBucketKey;
}

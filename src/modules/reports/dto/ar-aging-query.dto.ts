import { IsDateString, IsIn, IsOptional, IsUUID } from 'class-validator';

import { AGING_BUCKETS } from '../receivables.util';
import type { AgingBucketKey } from '../receivables.util';

const BUCKET_KEYS: AgingBucketKey[] = AGING_BUCKETS.map((bucket) => bucket.key);

export class ArAgingQueryDTO {
  @IsOptional()
  @IsDateString()
  asOf?: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsIn(BUCKET_KEYS)
  bucket?: AgingBucketKey;
}

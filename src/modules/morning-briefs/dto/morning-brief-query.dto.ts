import { IsOptional, IsUUID } from 'class-validator';

export class MorningBriefQueryDTO {
  /** One property's brief. Left out: every property the caller works with. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

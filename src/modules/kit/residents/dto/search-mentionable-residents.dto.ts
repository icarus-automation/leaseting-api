import { IsOptional, IsString, MaxLength } from 'class-validator';

export class SearchMentionableResidentsDTO {
  /** Part of a name or the start of a unit number. Empty lists the first few tenants. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;
}

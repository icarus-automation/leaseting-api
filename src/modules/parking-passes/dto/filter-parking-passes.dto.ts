import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

const MAX_PASSES_PER_PAGE = 50;

export class FilterParkingPassesDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  plate?: string;

  /** Asks for one page of list rows. Left out, the answer is every pass with its payments, as before paging. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  /** Passes on a page. Only read with `page`. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PASSES_PER_PAGE)
  limit: number = MAX_PASSES_PER_PAGE;
}

export class CheckParkingPassDTO {
  @IsUUID()
  propertyId!: string;

  @IsString()
  @MaxLength(20)
  plate!: string;
}

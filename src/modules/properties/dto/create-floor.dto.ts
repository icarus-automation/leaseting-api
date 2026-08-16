import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

// Sent as multipart/form-data (optional `planImage` file field rides alongside).
export class CreateFloorDTO {
  // 1 = 1st floor; negatives allowed for basements. Display label is derived
  // client-side ("1st Floor"), overridable via name ("Mezzanine").
  @Type(() => Number)
  @IsInt()
  @Min(-5)
  @Max(200)
  level!: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;
}

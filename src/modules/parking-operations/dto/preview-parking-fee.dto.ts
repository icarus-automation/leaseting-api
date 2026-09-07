import { IsOptional, IsUUID } from 'class-validator';

/** Same plan override the exit accepts, so the quote matches what is collected. */
export class PreviewParkingFeeDTO {
  @IsOptional()
  @IsUUID()
  ratePlanId?: string;
}

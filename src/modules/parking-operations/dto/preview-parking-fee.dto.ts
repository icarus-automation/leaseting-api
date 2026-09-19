import { IsOptional, IsUUID } from 'class-validator';

export class PreviewParkingFeeDTO {
  @IsOptional()
  @IsUUID()
  ratePlanId?: string;
}

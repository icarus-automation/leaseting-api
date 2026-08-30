import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

import { CreatePaymentDestinationDTO } from './create-payment-destination.dto';

export class UpdatePaymentDestinationDTO extends PartialType(CreatePaymentDestinationDTO) {
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  isEnabled?: boolean;
}

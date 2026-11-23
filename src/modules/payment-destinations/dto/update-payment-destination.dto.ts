import { PartialType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

import { toBoolean } from '../../../common/dto/query-transforms';
import { CreatePaymentDestinationDTO } from './create-payment-destination.dto';

export class UpdatePaymentDestinationDTO extends PartialType(CreatePaymentDestinationDTO) {
  // Multipart sends "true"/"false"; Boolean("false") would be true.
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isEnabled?: boolean;
}

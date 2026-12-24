import { IsDateString, IsOptional } from 'class-validator';

import { IsDateOnly } from '../../../common/dto/date-only.decorator';
import { PassPaymentFieldsDTO } from './pass-payment-fields.dto';

export class RenewParkingPassDTO extends PassPaymentFieldsDTO {
  /** The Manila day the renewal was paid. Left out, today. */
  @IsOptional()
  @IsDateOnly()
  @IsDateString({ strict: true })
  paymentDate?: string;
}

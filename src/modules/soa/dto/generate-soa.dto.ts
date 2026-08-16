import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class GenerateSoaDTO {
  /** Unpaid bills of the lease to include — the dialog checks them off. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  billIds!: string[];

  /** Text the tenant a one-line summary (auto-on when the gateway is set up). */
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  sendSms?: boolean;
}

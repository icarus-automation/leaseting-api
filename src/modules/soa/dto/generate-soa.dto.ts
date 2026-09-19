import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class GenerateSoaDTO {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  billIds!: string[];

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  sendSms?: boolean;
}

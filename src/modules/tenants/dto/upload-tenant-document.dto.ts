import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UploadTenantDocumentDTO {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;
}

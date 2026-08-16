import { IsOptional, IsString, MaxLength } from 'class-validator';

// Sent as multipart/form-data with the required `file` field.
export class UploadTenantDocumentDTO {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;
}

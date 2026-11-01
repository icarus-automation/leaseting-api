import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UploadResidentDocumentDTO {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;
}

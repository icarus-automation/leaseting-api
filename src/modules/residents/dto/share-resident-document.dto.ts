import { IsBoolean } from 'class-validator';

export class ShareResidentDocumentDTO {
  /** `true` lets the tenant open the file in Residence Care. `false` takes it back. */
  @IsBoolean()
  shared!: boolean;
}

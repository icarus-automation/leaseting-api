import { IsUUID } from 'class-validator';

/** The version the resident read. Agreeing to a version that is no longer current is refused. */
export class RecordPortalConsentDTO {
  @IsUUID()
  noticeVersionId!: string;
}

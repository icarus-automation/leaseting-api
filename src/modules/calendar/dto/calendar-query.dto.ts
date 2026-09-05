import { IsDateString, IsOptional, IsUUID, Matches } from 'class-validator';

export class CalendarQueryDTO {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  start!: string;

  /** Exclusive: an entry dated end belongs to the following range. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  end!: string;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

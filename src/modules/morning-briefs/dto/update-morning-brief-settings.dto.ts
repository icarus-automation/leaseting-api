import { IsBoolean, IsOptional, IsString, Matches, Validate, ValidatorConstraint } from 'class-validator';
import type { ValidatorConstraintInterface } from 'class-validator';

import { SEND_TIME_PATTERN, isValidTimeZone } from '../schedule/brief-schedule';

@ValidatorConstraint({ name: 'ianaTimeZone' })
class IanaTimeZone implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isValidTimeZone(value);
  }

  defaultMessage(): string {
    return 'timeZone must be a time zone such as Asia/Manila';
  }
}

export class UpdateMorningBriefSettingsDTO {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @Matches(SEND_TIME_PATTERN, { message: 'sendTime must be a time on a 24-hour clock, such as 06:00' })
  sendTime?: string;

  @IsOptional()
  @IsString()
  @Validate(IanaTimeZone)
  timeZone?: string;
}

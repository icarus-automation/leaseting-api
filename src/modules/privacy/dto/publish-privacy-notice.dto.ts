import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

export const PRIVACY_NOTICE_MAX_LENGTH = 20000;

/** One body for every platform: Windows line endings and trailing spaces are dropped. */
export function normalizeNoticeBody(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

export class PublishPrivacyNoticeDTO {
  @Transform(({ value }): unknown => (typeof value === 'string' ? normalizeNoticeBody(value) : value))
  @IsString()
  @MinLength(40, { message: 'Write the full notice. It is too short to publish.' })
  @MaxLength(PRIVACY_NOTICE_MAX_LENGTH, {
    message: `Keep the notice under ${PRIVACY_NOTICE_MAX_LENGTH.toLocaleString('en-US')} characters.`,
  })
  body!: string;
}

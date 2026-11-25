import { ArrayMaxSize, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, Length } from 'class-validator';

/** Mentions add their tokens to `content`; the readable text is held to 2,000 characters on its own. */
const CONTENT_MAX = 4_000;

export const MENTIONS_MAX = 10;

export class KitMessageDTO {
  @IsString()
  @Length(1, CONTENT_MAX)
  content!: string;

  /**
   * The tenants picked with @, by id. They must be exactly the ids of the
   * `@[Name](resident:<id>)` tokens in `content`.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MENTIONS_MAX)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  mentions?: string[];
}

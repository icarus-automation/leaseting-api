import { IsString, Length } from 'class-validator';

/** One question for Kit. Capped so a single turn can't become a runaway prompt. */
export class KitMessageDTO {
  @IsString()
  @Length(1, 2000)
  content!: string;
}

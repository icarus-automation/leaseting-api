import { IsString, Length } from 'class-validator';

export class KitMessageDTO {
  @IsString()
  @Length(1, 2000)
  content!: string;
}

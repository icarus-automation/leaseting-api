import { IsEmail } from 'class-validator';

export class ActivateResidentAccessDTO {
  @IsEmail()
  email!: string;
}

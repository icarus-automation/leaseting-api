import { IsEmail } from 'class-validator';

export class ActivateTenantAccessDTO {
  @IsEmail()
  email!: string;
}

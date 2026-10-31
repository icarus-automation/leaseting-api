import { IsBoolean } from 'class-validator';

export class SetRoleActiveDTO {
  @IsBoolean()
  isActive!: boolean;
}

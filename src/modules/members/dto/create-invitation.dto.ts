import { IsEmail, IsIn, MaxLength } from 'class-validator';

import { ASSIGNABLE_ROLES } from '../member-policy';
import type { AssignableRole } from '../member-policy';

export class CreateInvitationDTO {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsIn(ASSIGNABLE_ROLES)
  role!: AssignableRole;
}

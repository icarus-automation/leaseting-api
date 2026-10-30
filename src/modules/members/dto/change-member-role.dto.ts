import { IsIn } from 'class-validator';

import { ASSIGNABLE_ROLES } from '../member-policy';
import type { AssignableRole } from '../member-policy';

export class ChangeMemberRoleDTO {
  @IsIn(ASSIGNABLE_ROLES)
  role!: AssignableRole;
}

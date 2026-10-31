import { IsAssignableRoleId } from '../../roles/role-id';

export class ChangeMemberRoleDTO {
  /** `admin`, `member`, or the id of an active custom role. */
  @IsAssignableRoleId()
  role!: string;
}

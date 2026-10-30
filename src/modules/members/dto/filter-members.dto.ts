import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toTrimmed } from '../../../common/dto/query-transforms';
import { ORGANIZATION_MEMBER_ROLES } from '../../../core/auth/organization-roles';
import type { OrganizationMemberRole } from '../../../core/auth/organization-roles';
import type { MemberAccessStatus } from '../member-records';

export const MEMBER_AUDIENCES = ['staff', 'tenants', 'attendants'] as const;

export type MemberAudience = (typeof MEMBER_AUDIENCES)[number];

const MEMBER_ACCESS_STATUSES: readonly MemberAccessStatus[] = ['ACTIVE', 'DEACTIVATED'];

export class FilterMembersDTO extends PaginationQueryDTO {
  /** Matches name or email, case-insensitively. */
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(ORGANIZATION_MEMBER_ROLES)
  role?: OrganizationMemberRole;

  @IsOptional()
  @IsIn(MEMBER_ACCESS_STATUSES)
  status?: MemberAccessStatus;

  @IsOptional()
  @IsIn(MEMBER_AUDIENCES)
  audience?: MemberAudience;
}

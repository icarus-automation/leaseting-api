import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toTrimmed } from '../../../common/dto/query-transforms';
import { IsRoleId } from '../../roles/role-id';
import type { MemberAccessStatus } from '../member-records';

export const MEMBER_AUDIENCES = ['staff', 'residents', 'attendants'] as const;

export type MemberAudience = (typeof MEMBER_AUDIENCES)[number];

const MEMBER_ACCESS_STATUSES: readonly MemberAccessStatus[] = ['ACTIVE', 'DEACTIVATED', 'INVITED'];

export class FilterMembersDTO extends PaginationQueryDTO {
  /** Matches name or email, case-insensitively. */
  @IsOptional()
  @Transform(toTrimmed)
  @IsString()
  @MaxLength(120)
  q?: string;

  /** A system role's name or a custom role's id. */
  @IsOptional()
  @IsRoleId()
  role?: string;

  @IsOptional()
  @IsIn(MEMBER_ACCESS_STATUSES)
  status?: MemberAccessStatus;

  @IsOptional()
  @IsIn(MEMBER_AUDIENCES)
  audience?: MemberAudience;
}

import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';

import { toBoolean } from '../../../common/dto/query-transforms';

export const ROLE_KINDS = ['system', 'custom'] as const;

export type RoleKind = (typeof ROLE_KINDS)[number];

export class FilterRolesDTO {
  @IsOptional()
  @IsIn(ROLE_KINDS)
  kind?: RoleKind;

  /** System roles are always active, so `false` lists inactive custom roles only. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isActive?: boolean;
}

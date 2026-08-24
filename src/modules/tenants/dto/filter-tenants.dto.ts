import { BillType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { toBoolean, toNumber } from '../../../common/dto/query-transforms';

/** Which side of the archive line to read. Mirrors Kit's dataset scopes. */
export type TenantScope = 'active' | 'archived' | 'all';

export class FilterTenantsDTO extends PaginationQueryDTO {
  // Case-insensitive match against first or last name.
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(['active', 'archived', 'all'])
  scope?: TenantScope;

  /** Tenants currently holding a lease on a unit in this property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /** Only tenants who currently owe something. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  hasBalance?: boolean;

  /**
   * Only tenants owing at least this much. Implies hasBalance — a floor on a
   * balance is meaningless against tenants who have none.
   */
  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0)
  balanceMin?: number;

  /** Narrows the balance filters to one kind of bill — "unpaid water bills". */
  @IsOptional()
  @IsEnum(BillType)
  billType?: BillType;

  /** Count only balances already past their due date, not merely unpaid. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  overdueOnly?: boolean;
}

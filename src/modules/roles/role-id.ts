import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { ValidateBy, ValidationOptions, buildMessage, isUUID } from 'class-validator';

import { isSystemRole } from '../../core/auth/organization-roles';
import { ASSIGNABLE_ROLES } from '../members/member-policy';

/**
 * Role ids as the API takes them: a system role by name (`member`), a custom
 * role by the UUID it was created with. `Member.role` holds the same values.
 */

export const isCustomRoleId = (value: unknown): value is string => typeof value === 'string' && isUUID(value);

export const isRoleId = (value: unknown): value is string =>
  (typeof value === 'string' && isSystemRole(value)) || isCustomRoleId(value);

/** What a member role change may name: `admin`, `member`, or a custom role id. */
export const isAssignableRoleId = (value: unknown): value is string =>
  (ASSIGNABLE_ROLES as readonly unknown[]).includes(value) || isCustomRoleId(value);

export const IsRoleId = (options?: ValidationOptions): PropertyDecorator =>
  ValidateBy(
    {
      name: 'isRoleId',
      validator: {
        validate: isRoleId,
        defaultMessage: buildMessage((each) => `${each}$property must be a system role or a custom role id`, options),
      },
    },
    options,
  );

export const IsAssignableRoleId = (options?: ValidationOptions): PropertyDecorator =>
  ValidateBy(
    {
      name: 'isAssignableRoleId',
      validator: {
        validate: isAssignableRoleId,
        defaultMessage: buildMessage(
          (each) => `${each}$property must be one of ${ASSIGNABLE_ROLES.join(', ')}, or a custom role id`,
          options,
        ),
      },
    },
    options,
  );

/** Validates a `:roleId` route parameter. */
@Injectable()
export class ParseRoleIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!isRoleId(value)) throw new BadRequestException('roleId must be a system role or a custom role id');
    return value;
  }
}

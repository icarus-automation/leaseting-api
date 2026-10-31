import { PartialType, PickType } from '@nestjs/mapped-types';

import { CreateRoleDTO } from './create-role.dto';

/**
 * Both optional. Without a name the copy is called "Name (copy)", numbered
 * when that is taken. Without a description it keeps a custom role's own.
 */
export class DuplicateRoleDTO extends PartialType(PickType(CreateRoleDTO, ['name', 'description'] as const)) {}

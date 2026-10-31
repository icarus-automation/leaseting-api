import { PartialType } from '@nestjs/mapped-types';

import { CreateRoleDTO } from './create-role.dto';

/** Any of name, description and permissions; at least one. `description: null` clears it. */
export class UpdateRoleDTO extends PartialType(CreateRoleDTO) {}

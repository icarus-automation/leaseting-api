import { OmitType, PartialType } from '@nestjs/mapped-types';

import { CreateLeaseDTO } from './create-lease.dto';

// Unit and tenant are immutable on an existing lease - a different pairing is
// a new lease, not an edit.
export class UpdateLeaseDTO extends PartialType(OmitType(CreateLeaseDTO, ['unitId', 'tenantId'] as const)) {}

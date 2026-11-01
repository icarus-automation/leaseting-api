import { OmitType, PartialType } from '@nestjs/mapped-types';

import { CreateLeaseDTO } from './create-lease.dto';

export class UpdateLeaseDTO extends PartialType(OmitType(CreateLeaseDTO, ['unitId', 'residentId'] as const)) {}

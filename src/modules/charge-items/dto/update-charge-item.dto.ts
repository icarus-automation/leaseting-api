import { PartialType } from '@nestjs/mapped-types';

import { CreateChargeItemDTO } from './create-charge-item.dto';

export class UpdateChargeItemDTO extends PartialType(CreateChargeItemDTO) {}

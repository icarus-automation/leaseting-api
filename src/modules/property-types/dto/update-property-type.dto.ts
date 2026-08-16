import { PartialType } from '@nestjs/mapped-types';

import { CreatePropertyTypeDTO } from './create-property-type.dto';

export class UpdatePropertyTypeDTO extends PartialType(CreatePropertyTypeDTO) {}

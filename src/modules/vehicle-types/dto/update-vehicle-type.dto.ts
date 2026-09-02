import { PartialType } from '@nestjs/mapped-types';

import { CreateVehicleTypeDTO } from './create-vehicle-type.dto';

export class UpdateVehicleTypeDTO extends PartialType(CreateVehicleTypeDTO) {}

import { PartialType } from '@nestjs/mapped-types';

import { CreateParkingTerminalDTO } from './create-parking-terminal.dto';

export class UpdateParkingTerminalDTO extends PartialType(CreateParkingTerminalDTO) {}

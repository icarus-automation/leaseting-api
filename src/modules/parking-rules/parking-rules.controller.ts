import { Body, Controller, Get, Patch } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { UpdateParkingRulesDTO } from './dto/update-parking-rules.dto';
import { ParkingRulesResponse, ParkingRulesService } from './parking-rules.service';

@Controller('parking-rules')
@OrgRoles(['owner', 'admin', 'member'])
export class ParkingRulesController {
  constructor(private readonly parkingRulesService: ParkingRulesService) {}

  @Get()
  async getParkingRules(): Promise<ParkingRulesResponse> {
    return this.parkingRulesService.getParkingRules();
  }

  @Patch()
  async updateParkingRules(@Body() body: UpdateParkingRulesDTO): Promise<ParkingRulesResponse> {
    return this.parkingRulesService.updateParkingRules(body);
  }
}

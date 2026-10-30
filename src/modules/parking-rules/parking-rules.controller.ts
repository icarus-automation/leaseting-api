import { Body, Controller, Get, Patch } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { UpdateParkingRulesDTO } from './dto/update-parking-rules.dto';
import { ParkingRulesResponse, ParkingRulesService } from './parking-rules.service';

@Controller('parking-rules')
export class ParkingRulesController {
  constructor(private readonly parkingRulesService: ParkingRulesService) {}

  @Get()
  @RequirePermission('parking:view')
  async getParkingRules(): Promise<ParkingRulesResponse> {
    return this.parkingRulesService.getParkingRules();
  }

  @Patch()
  @RequirePermission('parking_setup:manage')
  async updateParkingRules(@Body() body: UpdateParkingRulesDTO): Promise<ParkingRulesResponse> {
    return this.parkingRulesService.updateParkingRules(body);
  }
}

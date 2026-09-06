import { Controller, Get } from '@nestjs/common';

import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { ParkingCatalogResponse, ParkingCatalogService } from './parking-catalog.service';

/**
 * Read-only parking config for the future attendant terminal. Staff Settings
 * keep using the per-resource controllers; this is the bootstrap bag after
 * attendant login. AudienceGuard default-denies parking sessions on staff
 * routes — this controller opts the parking audience in instead of granting
 * `parking_attendant` OrgRoles.
 */
@Controller('parking')
export class ParkingCatalogController {
  constructor(private readonly parkingCatalogService: ParkingCatalogService) {}

  @Get('catalog')
  @AllowAudience('parking')
  async getParkingCatalog(): Promise<ParkingCatalogResponse> {
    return this.parkingCatalogService.getParkingCatalog();
  }
}

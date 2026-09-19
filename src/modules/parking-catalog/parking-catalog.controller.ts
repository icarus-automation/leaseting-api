import { Controller, Get } from '@nestjs/common';

import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { ParkingCatalogResponse, ParkingCatalogService } from './parking-catalog.service';

@Controller('parking')
export class ParkingCatalogController {
  constructor(private readonly parkingCatalogService: ParkingCatalogService) {}

  @Get('catalog')
  @AllowAudience('parking')
  async getParkingCatalog(): Promise<ParkingCatalogResponse> {
    return this.parkingCatalogService.getParkingCatalog();
  }
}

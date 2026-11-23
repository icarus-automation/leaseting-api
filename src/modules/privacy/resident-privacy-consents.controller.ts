import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { PrivacyConsentsService, ResidentPrivacyConsents } from './privacy-consents.service';

@Controller('residents')
export class ResidentPrivacyConsentsController {
  constructor(private readonly consents: PrivacyConsentsService) {}

  @Get(':residentId/privacy-consents')
  @RequirePermission('residents:view')
  async getResidentConsents(
    @Param('residentId', ParseUUIDPipe) residentId: string,
  ): Promise<ResidentPrivacyConsents> {
    return this.consents.getResidentConsents(residentId);
  }
}

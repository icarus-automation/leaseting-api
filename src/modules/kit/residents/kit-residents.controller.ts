import { Controller, Get, Query } from '@nestjs/common';

import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { SearchMentionableResidentsDTO } from './dto/search-mentionable-residents.dto';
import { KitResidentsService } from './kit-residents.service';
import type { KitResident } from './resident-lookup';

@Controller()
export class KitResidentsController {
  constructor(private readonly kitResidents: KitResidentsService) {}

  /** The @ picker in Kit chat: active tenants within the caller's properties. */
  @Get('kit/residents')
  @RequirePermission('kit:use')
  async searchMentionableResidents(@Query() query: SearchMentionableResidentsDTO): Promise<KitResident[]> {
    return this.kitResidents.searchMentionableResidents(query.search);
  }
}

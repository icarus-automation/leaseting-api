import { Controller, Get, Query } from '@nestjs/common';

import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { SearchMentionableResidentsDTO } from './dto/search-mentionable-residents.dto';
import { KitResidentsService } from './kit-residents.service';
import type { MentionableResident } from './resident-lookup';

@Controller()
export class KitResidentsController {
  constructor(private readonly kitResidents: KitResidentsService) {}

  /**
   * The @ picker in Kit chat, within the caller's properties: active and upcoming
   * tenants, then, for a search, former ones after them, each with its `status`.
   */
  @Get('kit/residents')
  @RequirePermission('kit:use')
  async searchMentionableResidents(@Query() query: SearchMentionableResidentsDTO): Promise<MentionableResident[]> {
    return this.kitResidents.searchMentionableResidents(query.search);
  }
}

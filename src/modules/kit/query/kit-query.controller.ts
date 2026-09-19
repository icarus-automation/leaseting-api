import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { GridQueryDTO } from './grid-query.dto';
import { GridQueryResult, KitQueryService } from './kit-query.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitQueryController {
  constructor(private readonly kitQuery: KitQueryService) {}

  @Post('kit/grid-query')
  @HttpCode(200)
  async parseGridQuery(@Body() body: GridQueryDTO): Promise<GridQueryResult> {
    return this.kitQuery.parseGridQuery(body.grid, body.text);
  }
}

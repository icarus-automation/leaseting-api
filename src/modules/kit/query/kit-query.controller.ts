import { Body, Controller, HttpCode, Post } from '@nestjs/common';

import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { GridQueryDTO } from './grid-query.dto';
import { GridQueryResult, KitQueryService } from './kit-query.service';

@Controller()
export class KitQueryController {
  constructor(private readonly kitQuery: KitQueryService) {}

  @Post('kit/grid-query')
  @RequirePermission('kit:use')
  @HttpCode(200)
  async parseGridQuery(@Body() body: GridQueryDTO): Promise<GridQueryResult> {
    return this.kitQuery.parseGridQuery(body.grid, body.text);
  }
}

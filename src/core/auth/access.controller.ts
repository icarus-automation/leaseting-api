import { Controller, Get } from '@nestjs/common';

import { ACCESS_CATALOG } from './access-catalog';
import type { AccessCatalog } from './access-catalog';
import { RequirePermission } from './require-permission.decorator';

@Controller('access')
export class AccessController {
  @Get('catalog')
  @RequirePermission('roles:view')
  getAccessCatalog(): AccessCatalog {
    return ACCESS_CATALOG;
  }
}

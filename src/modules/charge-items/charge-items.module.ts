import { Module } from '@nestjs/common';

import { ChargeItemsController } from './charge-items.controller';
import { ChargeItemsService } from './charge-items.service';

@Module({
  controllers: [ChargeItemsController],
  providers: [ChargeItemsService],
})
export class ChargeItemsModule {}

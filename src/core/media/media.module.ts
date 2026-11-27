import { Module } from '@nestjs/common';

import { StorageModule } from '../storage/storage.module';
import { MediaController } from './media.controller';
import { MediaDeliveryService } from './media-delivery.service';
import { MediaVariantService } from './media-variant.service';

@Module({
  imports: [StorageModule],
  controllers: [MediaController],
  providers: [MediaDeliveryService, MediaVariantService],
  exports: [MediaVariantService],
})
export class MediaModule {}

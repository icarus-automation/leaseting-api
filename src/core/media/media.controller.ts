import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { ServeMediaQueryDTO } from './dto/serve-media-query.dto';
import { MediaDeliveryService } from './media-delivery.service';

@Controller()
export class MediaController {
  constructor(private readonly delivery: MediaDeliveryService) {}

  @Get('media/*key')
  @AllowAnonymous()
  async serveMedia(
    @Param('key') key: string | string[],
    @Query() query: ServeMediaQueryDTO,
    @Res() res: Response,
  ): Promise<void> {
    const objectKey = Array.isArray(key) ? key.join('/') : key;
    const media = await this.delivery.loadMedia(objectKey, query.v);

    res.set({
      'Content-Type': media.contentType,
      'Content-Length': media.contentLength.toString(),
      'Cache-Control': media.cacheControl,
    });

    if (Buffer.isBuffer(media.body)) {
      res.end(media.body);
      return;
    }

    media.body.pipe(res);
  }
}

import { Controller, Get, Param, NotFoundException, Res, Logger } from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { isPrivateMediaKey } from '../../common/utils/private-object.util';
import { R2StorageService } from '../storage/r2-storage.service';

@Controller()
export class MediaController {
  private readonly logger = new Logger(MediaController.name);

  constructor(private readonly storage: R2StorageService) {}

  // Public: object keys are unguessable UUIDs, and <img>/canvas loads can't
  // carry the session cookie reliably cross-origin.
  @Get('media/*key')
  @AllowAnonymous()
  async serveMedia(@Param('key') key: string | string[], @Res() res: Response): Promise<void> {
    // Express 5 binds wildcard params as an array of path segments.
    const objectKey = Array.isArray(key) ? key.join('/') : key;
    if (isPrivateMediaKey(objectKey)) throw new NotFoundException('File not found');
    const obj = await this.storage.getObject(objectKey);
    if (!obj) throw new NotFoundException('File not found');

    res.set({
      'Content-Type': obj.contentType,
      'Content-Length': obj.contentLength.toString(),
      'Cache-Control': 'public, max-age=31536000, immutable',
    });

    obj.stream.pipe(res);
  }
}

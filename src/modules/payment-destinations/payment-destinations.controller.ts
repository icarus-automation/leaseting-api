import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { toAuditActor } from '../members/member-records';

import {
  buildOptionalProofImageUploadPipe,
  buildProofImageUploadPipe,
} from '../../common/pipes/proof-image-upload.pipe';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreatePaymentDestinationDTO } from './dto/create-payment-destination.dto';
import { ReorderPaymentDestinationsDTO } from './dto/reorder-payment-destinations.dto';
import { UpdatePaymentDestinationDTO } from './dto/update-payment-destination.dto';
import {
  PaymentDestinationResponse,
  PaymentDestinationsService,
} from './payment-destinations.service';

@Controller('payment-destinations')
export class PaymentDestinationsController {
  constructor(
    private readonly destinations: PaymentDestinationsService,
    private readonly storage: R2StorageService,
  ) {}

  @Get()
  @RequirePermission('payments:view')
  async getAllDestinations(): Promise<PaymentDestinationResponse[]> {
    return this.destinations.getAllDestinations();
  }

  @Post('reorder')
  @RequirePermission('payment_destinations:manage')
  async reorderDestinations(
    @Body() body: ReorderPaymentDestinationsDTO,
  ): Promise<PaymentDestinationResponse[]> {
    return this.destinations.reorderDestinations(body);
  }

  @Post()
  @RequirePermission('payment_destinations:manage')
  @UseInterceptors(FileInterceptor('qrImage'))
  async createDestination(
    @Body() body: CreatePaymentDestinationDTO,
    @Session() session: UserSession,
    @UploadedFile(buildProofImageUploadPipe()) qrImage: Express.Multer.File,
  ): Promise<PaymentDestinationResponse> {
    return this.destinations.createDestination(body, qrImage, toAuditActor(session));
  }

  @Get(':id/qr')
  @RequirePermission('payments:view')
  async getDestinationQr(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const destination = await this.destinations.getDestination(id);
    await streamPrivateObject(this.storage, destination.qrImageKey, res);
  }

  @Patch(':id')
  @RequirePermission('payment_destinations:manage')
  @UseInterceptors(FileInterceptor('qrImage'))
  async updateDestination(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePaymentDestinationDTO,
    @Session() session: UserSession,
    @UploadedFile(buildOptionalProofImageUploadPipe()) qrImage?: Express.Multer.File,
  ): Promise<PaymentDestinationResponse> {
    return this.destinations.updateDestination(id, body, qrImage, toAuditActor(session));
  }
}

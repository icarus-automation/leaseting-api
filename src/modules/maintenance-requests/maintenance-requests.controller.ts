import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { toAuditActor } from '../members/member-records';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CancelMaintenanceRequestDTO } from './dto/cancel-maintenance-request.dto';
import { FilterMaintenanceRequestsDTO } from './dto/filter-maintenance-requests.dto';
import { ReopenMaintenanceRequestDTO } from './dto/reopen-maintenance-request.dto';
import { ResolveMaintenanceRequestDTO } from './dto/resolve-maintenance-request.dto';
import { MaintenanceRequestPhotosInterceptor } from './maintenance-request-photos.interceptor';
import { buildMaintenanceRequestPhotosPipe } from './maintenance-request-photos.pipe';
import type { StaffMaintenanceRequestResponse } from './maintenance-request.response';
import { MaintenanceRequestsService } from './maintenance-requests.service';

@Controller('maintenance-requests')
@ChangesBriefRecords()
export class MaintenanceRequestsController {
  constructor(
    private readonly maintenanceRequestsService: MaintenanceRequestsService,
    private readonly storage: R2StorageService,
  ) {}

  @Get()
  @RequirePermission('maintenance_requests:view')
  async getAllMaintenanceRequests(
    @Query() query: FilterMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<StaffMaintenanceRequestResponse>> {
    return this.maintenanceRequestsService.getAllMaintenanceRequests(query);
  }

  @Get(':id/photos/:index')
  @RequirePermission('maintenance_requests:view')
  async getMaintenanceRequestPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
    @Res() res: Response,
  ): Promise<void> {
    const key = await this.maintenanceRequestsService.getMaintenanceRequestPhotoKey(id, index);
    await streamPrivateObject(this.storage, key, res);
  }

  /** Completion proof and reopening photos, by the name in their URL. */
  @Get(':id/attachments/:name')
  @RequirePermission('maintenance_requests:view')
  async getMaintenanceRequestAttachment(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Res() res: Response,
  ): Promise<void> {
    const key = await this.maintenanceRequestsService.getMaintenanceRequestAttachmentKey(id, name);
    await streamPrivateObject(this.storage, key, res);
  }

  @Get(':id')
  @RequirePermission('maintenance_requests:view')
  async getMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.getMaintenanceRequest(id);
  }

  @Post(':id/start')
  @RequirePermission('maintenance_requests:manage')
  @HttpCode(200)
  async startMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.startMaintenanceRequest(id, toAuditActor(session));
  }

  /** JSON, or multipart with up to three completion proof `photos`. */
  @Post(':id/resolve')
  @RequirePermission('maintenance_requests:manage')
  @HttpCode(200)
  @UseInterceptors(MaintenanceRequestPhotosInterceptor())
  async resolveMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveMaintenanceRequestDTO,
    @UploadedFiles(buildMaintenanceRequestPhotosPipe()) photos: Express.Multer.File[] | undefined,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.resolveMaintenanceRequest(
      id,
      body.resolveNote,
      photos ?? [],
      toAuditActor(session),
    );
  }

  @Post(':id/cancel')
  @RequirePermission('maintenance_requests:manage')
  @HttpCode(200)
  async cancelMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelMaintenanceRequestDTO,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.cancelMaintenanceRequest(id, body.cancelReason, toAuditActor(session));
  }

  /** JSON, or multipart with up to three `photos`. */
  @Post(':id/reopen')
  @RequirePermission('maintenance_requests:manage')
  @HttpCode(200)
  @UseInterceptors(MaintenanceRequestPhotosInterceptor())
  async reopenMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReopenMaintenanceRequestDTO,
    @UploadedFiles(buildMaintenanceRequestPhotosPipe()) photos: Express.Multer.File[] | undefined,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.reopenMaintenanceRequest(id, {
      reopenNote: body.reopenNote,
      photos: photos ?? [],
      actor: toAuditActor(session),
    });
  }
}

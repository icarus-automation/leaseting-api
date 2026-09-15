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
} from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { FilterMaintenanceRequestsDTO } from './dto/filter-maintenance-requests.dto';
import { ResolveMaintenanceRequestDTO } from './dto/resolve-maintenance-request.dto';
import {
  MaintenanceRequestsService,
  StaffMaintenanceRequestResponse,
} from './maintenance-requests.service';

/**
 * Staff side of maintenance requests. There is deliberately no create here:
 * requests are filed by tenants from Residence Care (see PortalController).
 */
@Controller('maintenance-requests')
@OrgRoles(['owner', 'admin', 'member'])
export class MaintenanceRequestsController {
  constructor(
    private readonly maintenanceRequestsService: MaintenanceRequestsService,
    private readonly storage: R2StorageService,
  ) {}

  @Get()
  async getAllMaintenanceRequests(
    @Query() query: FilterMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<StaffMaintenanceRequestResponse>> {
    return this.maintenanceRequestsService.getAllMaintenanceRequests(query);
  }

  @Get(':id/photos/:index')
  async getMaintenanceRequestPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
    @Res() res: Response,
  ): Promise<void> {
    const key = await this.maintenanceRequestsService.getMaintenanceRequestPhotoKey(id, index);
    await streamPrivateObject(this.storage, key, res);
  }

  @Get(':id')
  async getMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.getMaintenanceRequest(id);
  }

  @Post(':id/start')
  @HttpCode(200)
  async startMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.startMaintenanceRequest(id, session.user.id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  async resolveMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveMaintenanceRequestDTO,
    @Session() session: UserSession,
  ): Promise<StaffMaintenanceRequestResponse> {
    return this.maintenanceRequestsService.resolveMaintenanceRequest(id, body.resolveNote, session.user.id);
  }
}

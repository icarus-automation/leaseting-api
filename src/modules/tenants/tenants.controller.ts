import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildImageUploadPipe } from '../../common/pipes/image-upload.pipe';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { LeaseRiskService, TenantRiskProfile } from '../leases/risk/lease-risk.service';
import { CreateTenantDTO } from './dto/create-tenant.dto';
import { FilterTenantsDTO } from './dto/filter-tenants.dto';
import { UpdateTenantDTO } from './dto/update-tenant.dto';
import { TenantDetail, TenantListItem, TenantResponse, TenantsService } from './tenants.service';

@Controller('tenants')
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly leaseRisk: LeaseRiskService,
  ) {}

  @Post()
  @RequirePermission('tenants:manage')
  @UseInterceptors(FileInterceptor('photo'))
  async createTenant(
    @Body() body: CreateTenantDTO,
    @UploadedFile(buildImageUploadPipe()) photo?: Express.Multer.File,
  ): Promise<TenantResponse> {
    return this.tenantsService.createTenant(body, photo);
  }

  @Get()
  @RequirePermission('tenants:view')
  async getAllTenants(@Query() query: FilterTenantsDTO): Promise<PaginatedResponse<TenantListItem>> {
    return this.tenantsService.getAllTenants(query);
  }

  @Get(':id/risk')
  @RequirePermission('tenants:view')
  async getTenantRisk(@Param('id', ParseUUIDPipe) id: string): Promise<TenantRiskProfile> {
    return this.leaseRisk.getTenantRisk(id);
  }

  @Get(':id')
  @RequirePermission('tenants:view')
  async getTenant(@Param('id', ParseUUIDPipe) id: string): Promise<TenantDetail> {
    return this.tenantsService.getTenant(id);
  }

  @Patch(':id')
  @RequirePermission('tenants:manage')
  @UseInterceptors(FileInterceptor('photo'))
  async updateTenant(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateTenantDTO,
    @UploadedFile(buildImageUploadPipe()) photo?: Express.Multer.File,
  ): Promise<TenantResponse> {
    return this.tenantsService.updateTenant(id, body, photo);
  }

  @Delete(':id')
  @RequirePermission('tenants:manage')
  async archiveTenant(@Param('id', ParseUUIDPipe) id: string): Promise<TenantResponse> {
    return this.tenantsService.archiveTenant(id);
  }
}

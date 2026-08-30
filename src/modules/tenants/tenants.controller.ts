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
import { OrgRoles } from '@thallesp/nestjs-better-auth';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildImageUploadPipe } from '../../common/pipes/image-upload.pipe';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { LeaseRiskService, TenantRiskProfile } from '../leases/risk/lease-risk.service';
import { CreateTenantDTO } from './dto/create-tenant.dto';
import { FilterTenantsDTO } from './dto/filter-tenants.dto';
import { UpdateTenantDTO } from './dto/update-tenant.dto';
import { TenantDetail, TenantListItem, TenantResponse, TenantsService } from './tenants.service';

@Controller('tenants')
@OrgRoles(['owner', 'admin', 'member'])
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly leaseRisk: LeaseRiskService,
  ) {}

  // multipart/form-data; optional `photo` file (tenant portrait).
  @Post()
  @UseInterceptors(FileInterceptor('photo'))
  async createTenant(
    @Body() body: CreateTenantDTO,
    @UploadedFile(buildImageUploadPipe()) photo?: Express.Multer.File,
  ): Promise<TenantResponse> {
    return this.tenantsService.createTenant(body, photo);
  }

  @Get()
  async getAllTenants(@Query() query: FilterTenantsDTO): Promise<PaginatedResponse<TenantListItem>> {
    return this.tenantsService.getAllTenants(query);
  }

  /**
   * How this tenant is paying, and whether the lease looks like it will renew.
   *
   * A separate call from the profile on purpose: the bands need a year of
   * bills and their payments, which is a heavier read than the profile itself,
   * and the page is useful before the badge arrives.
   */
  @Get(':id/risk')
  async getTenantRisk(@Param('id', ParseUUIDPipe) id: string): Promise<TenantRiskProfile> {
    return this.leaseRisk.getTenantRisk(id);
  }

  @Get(':id')
  async getTenant(@Param('id', ParseUUIDPipe) id: string): Promise<TenantDetail> {
    return this.tenantsService.getTenant(id);
  }

  @Patch(':id')
  @UseInterceptors(FileInterceptor('photo'))
  async updateTenant(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateTenantDTO,
    @UploadedFile(buildImageUploadPipe()) photo?: Express.Multer.File,
  ): Promise<TenantResponse> {
    return this.tenantsService.updateTenant(id, body, photo);
  }

  @Delete(':id')
  async archiveTenant(@Param('id', ParseUUIDPipe) id: string): Promise<TenantResponse> {
    return this.tenantsService.archiveTenant(id);
  }
}

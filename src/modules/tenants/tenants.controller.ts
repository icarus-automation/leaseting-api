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
import { CreateTenantDTO } from './dto/create-tenant.dto';
import { FilterTenantsDTO } from './dto/filter-tenants.dto';
import { UpdateTenantDTO } from './dto/update-tenant.dto';
import { TenantDetail, TenantResponse, TenantsService } from './tenants.service';

@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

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
  async getAllTenants(@Query() query: FilterTenantsDTO): Promise<PaginatedResponse<TenantResponse>> {
    return this.tenantsService.getAllTenants(query);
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

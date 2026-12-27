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
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { toAuditActor } from '../members/member-records';
import { buildImageUploadPipe, MAX_IMAGE_SIZE_BYTES } from '../../common/pipes/image-upload.pipe';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { CreatePropertyDTO } from './dto/create-property.dto';
import { FilterPropertiesDTO } from './dto/filter-properties.dto';
import { UpdatePropertyDTO } from './dto/update-property.dto';
import { PropertiesService, PropertyDetail, PropertyListItem, PropertyResponse } from './properties.service';

@Controller('properties')
@ChangesBriefRecords()
export class PropertiesController {
  constructor(private readonly propertiesService: PropertiesService) {}

  @Post()
  @RequirePermission('properties:manage')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_SIZE_BYTES } }))
  async createProperty(
    @Body() body: CreatePropertyDTO,
    @Session() session: UserSession,
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<PropertyResponse> {
    return this.propertiesService.createProperty(body, image, toAuditActor(session));
  }

  @Get()
  @RequirePermission('properties:view')
  async getAllProperties(@Query() query: FilterPropertiesDTO): Promise<PaginatedResponse<PropertyListItem>> {
    return this.propertiesService.getAllProperties(query);
  }

  @Get(':id')
  @RequirePermission('properties:view')
  async getProperty(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyDetail> {
    return this.propertiesService.getProperty(id);
  }

  @Patch(':id')
  @RequirePermission('properties:manage')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_SIZE_BYTES } }))
  async updateProperty(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePropertyDTO,
    @Session() session: UserSession,
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<PropertyResponse> {
    return this.propertiesService.updateProperty(id, body, image, toAuditActor(session));
  }

  @Delete(':id')
  @RequirePermission('properties:manage')
  async archiveProperty(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<PropertyResponse> {
    return this.propertiesService.archiveProperty(id, toAuditActor(session));
  }

  @Post(':id/restore')
  @RequirePermission('properties:manage')
  async restoreProperty(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<PropertyResponse> {
    return this.propertiesService.restoreProperty(id, toAuditActor(session));
  }
}

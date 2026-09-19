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

import { PaginationQueryDTO } from '../../common/dto/pagination-query.dto';
import { buildImageUploadPipe, MAX_IMAGE_SIZE_BYTES } from '../../common/pipes/image-upload.pipe';
import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { CreatePropertyDTO } from './dto/create-property.dto';
import { UpdatePropertyDTO } from './dto/update-property.dto';
import { PropertiesService, PropertyDetail, PropertyListItem, PropertyResponse } from './properties.service';

@Controller('properties')
@OrgRoles(['owner', 'admin', 'member'])
export class PropertiesController {
  constructor(private readonly propertiesService: PropertiesService) {}

  @Post()
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_SIZE_BYTES } }))
  async createProperty(
    @Body() body: CreatePropertyDTO,
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<PropertyResponse> {
    return this.propertiesService.createProperty(body, image);
  }

  @Get()
  async getAllProperties(@Query() query: PaginationQueryDTO): Promise<PaginatedResponse<PropertyListItem>> {
    return this.propertiesService.getAllProperties(query);
  }

  @Get(':id')
  async getProperty(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyDetail> {
    return this.propertiesService.getProperty(id);
  }

  @Patch(':id')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_IMAGE_SIZE_BYTES } }))
  async updateProperty(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePropertyDTO,
    @UploadedFile(buildImageUploadPipe()) image?: Express.Multer.File,
  ): Promise<PropertyResponse> {
    return this.propertiesService.updateProperty(id, body, image);
  }

  @Delete(':id')
  async archiveProperty(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyResponse> {
    return this.propertiesService.archiveProperty(id);
  }
}

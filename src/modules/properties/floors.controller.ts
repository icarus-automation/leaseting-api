import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildImageUploadPipe, MAX_IMAGE_SIZE_BYTES } from '../../common/pipes/image-upload.pipe';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CreateFloorDTO } from './dto/create-floor.dto';
import { UpdateFloorDTO } from './dto/update-floor.dto';
import { FloorDetail, FloorResponse, FloorsService } from './floors.service';

@Controller()
export class FloorsController {
  constructor(private readonly floorsService: FloorsService) {}

  @Post('properties/:propertyId/floors')
  @RequirePermission('properties:manage')
  @UseInterceptors(FileInterceptor('planImage', { limits: { fileSize: MAX_IMAGE_SIZE_BYTES } }))
  async createFloor(
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: CreateFloorDTO,
    @UploadedFile(buildImageUploadPipe()) planImage?: Express.Multer.File,
  ): Promise<FloorResponse> {
    return this.floorsService.createFloor(propertyId, body, planImage);
  }

  @Get('floors/:id')
  @RequirePermission('properties:view')
  async getFloor(@Param('id', ParseUUIDPipe) id: string): Promise<FloorDetail> {
    return this.floorsService.getFloor(id);
  }

  @Patch('floors/:id')
  @RequirePermission('properties:manage')
  @UseInterceptors(FileInterceptor('planImage', { limits: { fileSize: MAX_IMAGE_SIZE_BYTES } }))
  async updateFloor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateFloorDTO,
    @UploadedFile(buildImageUploadPipe()) planImage?: Express.Multer.File,
  ): Promise<FloorResponse> {
    return this.floorsService.updateFloor(id, body, planImage);
  }

  @Delete('floors/:id')
  @RequirePermission('properties:manage')
  async deleteFloor(@Param('id', ParseUUIDPipe) id: string): Promise<FloorResponse> {
    return this.floorsService.deleteFloor(id);
  }
}

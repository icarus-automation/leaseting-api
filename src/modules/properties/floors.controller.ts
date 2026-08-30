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
import { OrgRoles } from '@thallesp/nestjs-better-auth';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildImageUploadPipe } from '../../common/pipes/image-upload.pipe';
import { CreateFloorDTO } from './dto/create-floor.dto';
import { UpdateFloorDTO } from './dto/update-floor.dto';
import { FloorDetail, FloorResponse, FloorsService } from './floors.service';

// Creation nests under the owning property; single-floor operations are flat
// (org scoping + RLS already bound the rows to the caller's tenant).
@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class FloorsController {
  constructor(private readonly floorsService: FloorsService) {}

  // multipart/form-data; optional `planImage` file (the floor plan).
  @Post('properties/:propertyId/floors')
  @UseInterceptors(FileInterceptor('planImage'))
  async createFloor(
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: CreateFloorDTO,
    @UploadedFile(buildImageUploadPipe()) planImage?: Express.Multer.File,
  ): Promise<FloorResponse> {
    return this.floorsService.createFloor(propertyId, body, planImage);
  }

  @Get('floors/:id')
  async getFloor(@Param('id', ParseUUIDPipe) id: string): Promise<FloorDetail> {
    return this.floorsService.getFloor(id);
  }

  @Patch('floors/:id')
  @UseInterceptors(FileInterceptor('planImage'))
  async updateFloor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateFloorDTO,
    @UploadedFile(buildImageUploadPipe()) planImage?: Express.Multer.File,
  ): Promise<FloorResponse> {
    return this.floorsService.updateFloor(id, body, planImage);
  }

  @Delete('floors/:id')
  async deleteFloor(@Param('id', ParseUUIDPipe) id: string): Promise<FloorResponse> {
    return this.floorsService.deleteFloor(id);
  }
}

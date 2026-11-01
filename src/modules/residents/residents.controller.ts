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
import { LeaseRiskService, ResidentRiskProfile } from '../leases/risk/lease-risk.service';
import { CreateResidentDTO } from './dto/create-resident.dto';
import { FilterResidentsDTO } from './dto/filter-residents.dto';
import { UpdateResidentDTO } from './dto/update-resident.dto';
import { ResidentDetail, ResidentListItem, ResidentResponse, ResidentsService } from './residents.service';

@Controller('residents')
export class ResidentsController {
  constructor(
    private readonly residentsService: ResidentsService,
    private readonly leaseRisk: LeaseRiskService,
  ) {}

  @Post()
  @RequirePermission('residents:manage')
  @UseInterceptors(FileInterceptor('photo'))
  async createResident(
    @Body() body: CreateResidentDTO,
    @UploadedFile(buildImageUploadPipe()) photo?: Express.Multer.File,
  ): Promise<ResidentResponse> {
    return this.residentsService.createResident(body, photo);
  }

  @Get()
  @RequirePermission('residents:view')
  async getAllResidents(@Query() query: FilterResidentsDTO): Promise<PaginatedResponse<ResidentListItem>> {
    return this.residentsService.getAllResidents(query);
  }

  @Get(':id/risk')
  @RequirePermission('residents:view')
  async getResidentRisk(@Param('id', ParseUUIDPipe) id: string): Promise<ResidentRiskProfile> {
    return this.leaseRisk.getResidentRisk(id);
  }

  @Get(':id')
  @RequirePermission('residents:view')
  async getResident(@Param('id', ParseUUIDPipe) id: string): Promise<ResidentDetail> {
    return this.residentsService.getResident(id);
  }

  @Patch(':id')
  @RequirePermission('residents:manage')
  @UseInterceptors(FileInterceptor('photo'))
  async updateResident(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateResidentDTO,
    @UploadedFile(buildImageUploadPipe()) photo?: Express.Multer.File,
  ): Promise<ResidentResponse> {
    return this.residentsService.updateResident(id, body, photo);
  }

  @Delete(':id')
  @RequirePermission('residents:manage')
  async archiveResident(@Param('id', ParseUUIDPipe) id: string): Promise<ResidentResponse> {
    return this.residentsService.archiveResident(id);
  }
}

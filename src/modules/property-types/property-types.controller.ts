import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { CreatePropertyTypeDTO } from './dto/create-property-type.dto';
import { UpdatePropertyTypeDTO } from './dto/update-property-type.dto';
import { PropertyTypeResponse, PropertyTypesService } from './property-types.service';

@Controller('property-types')
export class PropertyTypesController {
  constructor(private readonly propertyTypesService: PropertyTypesService) {}

  @Post()
  @RequirePermission('property_types:manage')
  async createPropertyType(
    @Body() body: CreatePropertyTypeDTO,
    @Session() session: UserSession,
  ): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.createPropertyType(body, toAuditActor(session));
  }

  @Get()
  @RequirePermission('properties:view')
  async getAllPropertyTypes(): Promise<PropertyTypeResponse[]> {
    return this.propertyTypesService.getAllPropertyTypes();
  }

  @Patch(':id')
  @RequirePermission('property_types:manage')
  async updatePropertyType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePropertyTypeDTO,
    @Session() session: UserSession,
  ): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.updatePropertyType(id, body, toAuditActor(session));
  }

  @Delete(':id')
  @RequirePermission('property_types:manage')
  async archivePropertyType(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.archivePropertyType(id, toAuditActor(session));
  }

  @Post(':id/restore')
  @RequirePermission('property_types:manage')
  async restorePropertyType(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.restorePropertyType(id);
  }
}

import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CreatePropertyTypeDTO } from './dto/create-property-type.dto';
import { UpdatePropertyTypeDTO } from './dto/update-property-type.dto';
import { PropertyTypeResponse, PropertyTypesService } from './property-types.service';

@Controller('property-types')
@OrgRoles(['owner', 'admin', 'member'])
export class PropertyTypesController {
  constructor(private readonly propertyTypesService: PropertyTypesService) {}

  @Post()
  async createPropertyType(@Body() body: CreatePropertyTypeDTO): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.createPropertyType(body);
  }

  @Get()
  async getAllPropertyTypes(): Promise<PropertyTypeResponse[]> {
    return this.propertyTypesService.getAllPropertyTypes();
  }

  @Patch(':id')
  async updatePropertyType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePropertyTypeDTO,
  ): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.updatePropertyType(id, body);
  }

  @Delete(':id')
  async archivePropertyType(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.archivePropertyType(id);
  }

  @Post(':id/restore')
  async restorePropertyType(@Param('id', ParseUUIDPipe) id: string): Promise<PropertyTypeResponse> {
    return this.propertyTypesService.restorePropertyType(id);
  }
}

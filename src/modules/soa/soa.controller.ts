import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { FilterSoaDTO } from './dto/filter-soa.dto';
import { GenerateSoaDTO } from './dto/generate-soa.dto';
import { SoaResponse, SoaService } from './soa.service';

@Controller()
export class SoaController {
  constructor(private readonly soaService: SoaService) {}

  @Post('leases/:leaseId/soa')
  @RequirePermission('soa:manage')
  async generateSoa(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: GenerateSoaDTO,
    @Session() session: UserSession,
  ): Promise<SoaResponse> {
    return this.soaService.generateSoa(leaseId, body, session.user.name);
  }

  @Post('ownerships/:ownershipId/soa')
  @RequirePermission('soa:manage')
  async generateOwnershipSoa(
    @Param('ownershipId', ParseUUIDPipe) ownershipId: string,
    @Body() body: GenerateSoaDTO,
    @Session() session: UserSession,
  ): Promise<SoaResponse> {
    return this.soaService.generateOwnershipSoa(ownershipId, body, session.user.name);
  }

  @Get('soa')
  @RequirePermission('soa:view')
  async getAllSoaStatements(@Query() query: FilterSoaDTO): Promise<PaginatedResponse<SoaResponse>> {
    return this.soaService.getAllSoaStatements(query);
  }

  @Get('soa/:id/download')
  @RequirePermission('soa:view')
  async downloadSoa(@Param('id', ParseUUIDPipe) id: string, @Res() response: Response): Promise<void> {
    const file = await this.soaService.openSoaFile(id);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    file.stream.pipe(response);
  }

  @Post('soa/:id/resend-sms')
  @RequirePermission('soa:manage')
  async resendSoaSms(@Param('id', ParseUUIDPipe) id: string): Promise<SoaResponse> {
    return this.soaService.resendSoaSms(id);
  }
}

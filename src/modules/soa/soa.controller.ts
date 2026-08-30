import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { FilterSoaDTO } from './dto/filter-soa.dto';
import { GenerateSoaDTO } from './dto/generate-soa.dto';
import { SoaResponse, SoaService } from './soa.service';

// Generation nests under the owning lease; statement operations are flat
// (org scoping + RLS already bound the rows to the caller's tenant).
@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class SoaController {
  constructor(private readonly soaService: SoaService) {}

  @Post('leases/:leaseId/soa')
  async generateSoa(
    @Param('leaseId', ParseUUIDPipe) leaseId: string,
    @Body() body: GenerateSoaDTO,
    @Session() session: UserSession,
  ): Promise<SoaResponse> {
    return this.soaService.generateSoa(leaseId, body, session.user.name);
  }

  @Get('soa')
  async getAllSoaStatements(@Query() query: FilterSoaDTO): Promise<PaginatedResponse<SoaResponse>> {
    return this.soaService.getAllSoaStatements(query);
  }

  // Streams the xlsx with attachment headers — authenticated, unlike the
  // anonymous media proxy: statements are financial documents.
  @Get('soa/:id/download')
  async downloadSoa(@Param('id', ParseUUIDPipe) id: string, @Res() response: Response): Promise<void> {
    const file = await this.soaService.openSoaFile(id);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    file.stream.pipe(response);
  }

  @Post('soa/:id/resend-sms')
  async resendSoaSms(@Param('id', ParseUUIDPipe) id: string): Promise<SoaResponse> {
    return this.soaService.resendSoaSms(id);
  }
}

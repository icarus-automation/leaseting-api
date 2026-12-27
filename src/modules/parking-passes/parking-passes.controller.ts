import { Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import type { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { AccessContextService } from '../../core/auth/access-context.service';
import type { RequestWithSession } from '../../core/auth/access-context.service';
import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { RequireAnyPermission, RequirePermission } from '../../core/auth/require-permission.decorator';
import type { PaymentDestinationChoice } from '../payment-destinations/payment-destinations.service';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { ChangeParkingPassPlateDTO } from './dto/change-parking-pass-plate.dto';
import { CheckParkingPassDTO, FilterParkingPassesDTO } from './dto/filter-parking-passes.dto';
import { EndParkingPassDTO } from './dto/end-parking-pass.dto';
import { CheckParkingPassCardDTO, LinkParkingPassCardDTO } from './dto/parking-pass-card.dto';
import { RefundParkingPassPaymentDTO } from './dto/refund-parking-pass-payment.dto';
import { RenewParkingPassDTO } from './dto/renew-parking-pass.dto';
import { ReplaceParkingPassPricesDTO } from './dto/replace-parking-pass-prices.dto';
import { SellParkingPassDTO } from './dto/sell-parking-pass.dto';
import { SetParkingPassAutoRenewDTO } from './dto/set-parking-pass-auto-renew.dto';
import {
  CardCheckResponse,
  ParkingPassCardResponse,
  ParkingPassPricesResponse,
  ParkingPassRefundResponse,
  ParkingPassListItemResponse,
  ParkingPassResponse,
  ParkingPassesService,
  PassActor,
  PlateCheckResponse,
  SellPropertyResponse,
} from './parking-passes.service';

@Controller('parking-passes')
@ChangesBriefRecords()
export class ParkingPassesController {
  constructor(
    @Inject(REQUEST) private readonly request: RequestWithSession,
    private readonly access: AccessContextService,
    private readonly passes: ParkingPassesService,
  ) {}

  @Post()
  @AllowAudience('parking')
  async sellParkingPass(
    @Session() session: UserSession,
    @Body() body: SellParkingPassDTO,
  ): Promise<ParkingPassResponse> {
    return this.passes.sellParkingPass(await this.actor(session), body);
  }

  @Post(':id/renewals')
  @AllowAudience('parking')
  async renewParkingPass(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RenewParkingPassDTO,
  ): Promise<ParkingPassResponse> {
    return this.passes.renewParkingPass(await this.actor(session), id, body);
  }

  @Get('plate-check')
  @AllowAudience('parking')
  async checkParkingPass(
    @Session() session: UserSession,
    @Query() query: CheckParkingPassDTO,
  ): Promise<PlateCheckResponse> {
    return this.passes.checkParkingPass(await this.actor(session), query.propertyId, query.plate);
  }

  @Get('card-check')
  @AllowAudience('parking')
  async checkParkingPassCard(
    @Session() session: UserSession,
    @Query() query: CheckParkingPassCardDTO,
  ): Promise<CardCheckResponse> {
    return this.passes.checkParkingPassCard(await this.actor(session), query.propertyId, query.cardUid);
  }

  /**
   * The sell and renew dialogs' pickers. Selling is enough to load them, so a role
   * that sells passes needs neither properties:view nor payments:view.
   */
  @Get('sell-properties')
  @RequirePermission('parking_passes:sell')
  async getSellProperties(): Promise<SellPropertyResponse[]> {
    return this.passes.getSellProperties();
  }

  @Get('sell-destinations')
  @RequirePermission('parking_passes:sell')
  async getSellDestinations(): Promise<PaymentDestinationChoice[]> {
    return this.passes.getSellDestinations();
  }

  @Get()
  @RequirePermission('parking:view')
  async getParkingPasses(
    @Query() query: FilterParkingPassesDTO,
  ): Promise<ParkingPassResponse[] | PaginatedResponse<ParkingPassListItemResponse>> {
    return query.page ? this.passes.getParkingPassPage(query, query.page) : this.passes.getParkingPasses(query);
  }

  @Get(':id')
  @RequirePermission('parking:view')
  async getParkingPass(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingPassResponse> {
    return this.passes.getParkingPass(id);
  }

  @Patch(':id/plate')
  @RequirePermission('parking_passes:administer')
  async changeParkingPassPlate(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChangeParkingPassPlateDTO,
  ): Promise<ParkingPassResponse> {
    return this.passes.changeParkingPassPlate(await this.actor(session), id, body);
  }

  /** The terminal links cards, so the parking audience is let in. The permission still decides. */
  @Put(':id/card')
  @AllowAudience('parking')
  @RequirePermission('parking_passes:administer')
  async linkParkingPassCard(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: LinkParkingPassCardDTO,
  ): Promise<ParkingPassCardResponse> {
    return this.passes.linkParkingPassCard(await this.actor(session), id, body);
  }

  @Delete(':id/card')
  @RequirePermission('parking_passes:administer')
  async unlinkParkingPassCard(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ParkingPassResponse> {
    return this.passes.unlinkParkingPassCard(await this.actor(session), id);
  }

  @Post(':id/end')
  @RequirePermission('parking_passes:administer')
  async endParkingPass(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EndParkingPassDTO,
  ): Promise<ParkingPassResponse> {
    return this.passes.endParkingPass(await this.actor(session), id, body);
  }

  @Patch(':id/auto-renew')
  @RequirePermission('parking_passes:administer')
  async setParkingPassAutoRenew(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetParkingPassAutoRenewDTO,
  ): Promise<ParkingPassResponse> {
    return this.passes.setParkingPassAutoRenew(id, body);
  }

  @Post(':id/bills')
  @RequirePermission('parking_passes:administer')
  async createParkingPassBill(@Param('id', ParseUUIDPipe) id: string): Promise<ParkingPassResponse> {
    return this.passes.createParkingPassBill(id);
  }

  private async actor(session: UserSession): Promise<PassActor> {
    const access = await this.access.resolve(this.request);
    const user = session.user as { id: string; name: string; email: string };
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      audience: access.audience,
      permissions: access.permissions,
    };
  }
}

@Controller('parking-pass-payments')
export class ParkingPassPaymentsController {
  constructor(
    @Inject(REQUEST) private readonly request: RequestWithSession,
    private readonly access: AccessContextService,
    private readonly passes: ParkingPassesService,
  ) {}

  @Post(':id/refunds')
  @RequirePermission('parking_passes:administer')
  async refundParkingPassPayment(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RefundParkingPassPaymentDTO,
  ): Promise<ParkingPassRefundResponse> {
    const access = await this.access.resolve(this.request);
    const user = session.user as { id: string; name: string; email: string };
    return this.passes.refundParkingPassPayment(
      {
        id: user.id,
        name: user.name,
        email: user.email,
        audience: access.audience,
        permissions: access.permissions,
      },
      id,
      body,
    );
  }
}

@Controller('properties/:propertyId/parking-pass-prices')
export class ParkingPassPricesController {
  constructor(private readonly passes: ParkingPassesService) {}

  /** Read by the pass pages and by the sell dialog, so selling is enough. */
  @Get()
  @RequireAnyPermission('parking:view', 'parking_passes:sell')
  async getParkingPassPrices(
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
  ): Promise<ParkingPassPricesResponse> {
    return this.passes.getParkingPassPrices(propertyId);
  }

  @Put()
  @RequirePermission('parking_rates:manage')
  async replaceParkingPassPrices(
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: ReplaceParkingPassPricesDTO,
  ): Promise<ParkingPassPricesResponse> {
    return this.passes.replaceParkingPassPrices(propertyId, body);
  }
}

import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UnauthorizedException,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import {
  MAX_PROOF_IMAGE_SIZE_BYTES,
  buildProofImageUploadPipe,
} from '../../common/pipes/proof-image-upload.pipe';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { PaymentResponse } from '../bills/payments.service';
import { CreateMaintenanceRequestDTO } from '../maintenance-requests/dto/create-maintenance-request.dto';
import { FilterPortalMaintenanceRequestsDTO } from '../maintenance-requests/dto/filter-portal-maintenance-requests.dto';
import { MAX_MAINTENANCE_REQUEST_PHOTOS } from '../maintenance-requests/maintenance-request.constants';
import { buildMaintenanceRequestPhotosPipe } from '../maintenance-requests/maintenance-request-photos.pipe';
import {
  MaintenanceRequestResponse,
  MaintenanceRequestsService,
} from '../maintenance-requests/maintenance-requests.service';
import { ResidentDestinationResponse } from '../payment-destinations/payment-destinations.service';
import { CreatePaymentSubmissionDTO } from '../payment-submissions/dto/create-payment-submission.dto';
import { PaymentSubmissionResponse } from '../payment-submissions/payment-submissions.service';
import { RecordPortalConsentDTO } from '../privacy/dto/record-portal-consent.dto';
import { PortalPrivacyNotice, PrivacyConsentsService } from '../privacy/privacy-consents.service';
import { ChangePortalPasswordDTO } from './dto/change-portal-password.dto';
import { FilterPortalBillsDTO } from './dto/filter-portal-bills.dto';
import { PortalAccountPasswordDTO } from './dto/portal-account-password.dto';
import { PortalAccountService } from './portal-account.service';
import {
  PortalDashboardResponse,
  PortalMeResponse,
  PortalParkingPassResponse,
  PortalService,
} from './portal.service';
import { PortalSessionService } from './portal-session.service';

/** Password guesses on the account deletion routes, per client: a few typos, not a search. */
const PASSWORD_ATTEMPT_LIMIT = { limit: 10, ttl: 60_000 };

@Controller('portal')
@AllowAudience('resident')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly portalAccount: PortalAccountService,
    private readonly portalSession: PortalSessionService,
    private readonly storage: R2StorageService,
    private readonly maintenanceRequests: MaintenanceRequestsService,
    private readonly privacyConsents: PrivacyConsentsService,
  ) {}

  @Get('me')
  async getMe(): Promise<PortalMeResponse> {
    const ctx = await this.portalSession.requireAccount({ allowPasswordPending: true });
    return this.portal.getMe(ctx);
  }

  @Post('password')
  async changePassword(
    @Body() body: ChangePortalPasswordDTO,
    @Session() session: UserSession,
  ): Promise<{ ok: true }> {
    const ctx = await this.portalSession.requireAccount({ allowPasswordPending: true });
    const sessionId = session.session?.id;
    if (!sessionId) throw new UnauthorizedException();
    return this.portal.changePassword(ctx, body.currentPassword, body.newPassword, sessionId);
  }

  /** Account deletion, step one: the re-entered password, checked before the confirm screen. 400 when wrong. */
  @Post('account/check-password')
  @Throttle({ default: PASSWORD_ATTEMPT_LIMIT })
  async checkAccountPassword(@Body() body: PortalAccountPasswordDTO): Promise<{ ok: true }> {
    // Deleting is never blocked, not even by a temporary password still to change.
    const ctx = await this.portalSession.requireAccount({ allowPasswordPending: true });
    return this.portalAccount.checkPassword(ctx, body.password);
  }

  /**
   * Deletes the resident's login: password, every session, and the membership.
   * Their records stay with the organization. 400 for a wrong password, which deletes nothing.
   */
  @Post('account/delete')
  @Throttle({ default: PASSWORD_ATTEMPT_LIMIT })
  async deleteAccount(@Body() body: PortalAccountPasswordDTO): Promise<{ deleted: true }> {
    const ctx = await this.portalSession.requireAccount({ allowPasswordPending: true });
    return this.portalAccount.deleteAccount(ctx, body.password);
  }

  /** The current privacy notice in full, and when this resident agreed to it. */
  @Get('privacy-notice')
  async getPrivacyNotice(): Promise<PortalPrivacyNotice> {
    const ctx = await this.portalSession.requireAccount();
    return this.privacyConsents.getPortalNotice(ctx);
  }

  /** The resident agrees to the version they read. A newer version answers 409. */
  @Post('privacy-notice/consent')
  async agreeToPrivacyNotice(@Body() body: RecordPortalConsentDTO): Promise<PortalPrivacyNotice> {
    const ctx = await this.portalSession.requireAccount();
    return this.privacyConsents.agreeInPortal(ctx, body.noticeVersionId);
  }

  @Get('dashboard')
  async getDashboard(): Promise<PortalDashboardResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getDashboard(ctx);
  }

  @Get('parking-passes')
  async getParkingPasses(): Promise<PortalParkingPassResponse[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getParkingPasses(ctx);
  }

  @Get('bills')
  async getBills(@Query() query: FilterPortalBillsDTO): Promise<PaginatedResponse<unknown>> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getBills(ctx, query);
  }

  @Get('bills/:billId/destinations')
  async getBillDestinations(
    @Param('billId', ParseUUIDPipe) billId: string,
  ): Promise<ResidentDestinationResponse[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getDestinationsForBill(ctx, billId);
  }

  @Get('bills/:id')
  async getBill(@Param('id', ParseUUIDPipe) id: string) {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getBill(ctx, id);
  }

  @Post('submissions')
  @UseInterceptors(FileInterceptor('proof'))
  async createSubmission(
    @Body() body: CreatePaymentSubmissionDTO,
    @UploadedFile(buildProofImageUploadPipe()) proof: Express.Multer.File,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<PaymentSubmissionResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.createSubmission(ctx.residentId, body, proof, idempotencyKey);
  }

  @Get('submissions')
  async getSubmissions(): Promise<PaymentSubmissionResponse[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getSubmissions(ctx);
  }

  @Get('submissions/:id/proof')
  async getSubmissionProof(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const key = await this.portal.streamSubmissionProof(ctx, id);
    await streamPrivateObject(this.storage, key, res);
  }

  @Get('submissions/:id')
  async getSubmission(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentSubmissionResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getSubmission(ctx, id);
  }

  @Post('submissions/:id/cancel')
  async cancelSubmission(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentSubmissionResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.cancelSubmission(ctx.residentId, id);
  }

  @Get('payments')
  async getPayments(): Promise<(PaymentResponse & { bill: { id: string; type: string } })[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getPayments(ctx);
  }

  @Get('payments/:id/proof')
  async getPaymentProof(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const key = await this.portal.streamPaymentProof(ctx, id);
    await streamPrivateObject(this.storage, key, res);
  }

  @Get('payments/:id')
  async getPayment(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getPayment(ctx, id);
  }

  @Get('destinations/:id/qr')
  async getDestinationQr(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const key = await this.portal.streamDestinationQr(ctx, id);
    await streamPrivateObject(this.storage, key, res);
  }

  @Post('maintenance-requests')
  @UseInterceptors(
    FilesInterceptor('photos', MAX_MAINTENANCE_REQUEST_PHOTOS, {
      limits: { files: MAX_MAINTENANCE_REQUEST_PHOTOS, fileSize: MAX_PROOF_IMAGE_SIZE_BYTES },
    }),
  )
  async createMaintenanceRequest(
    @Body() body: CreateMaintenanceRequestDTO,
    @UploadedFiles(buildMaintenanceRequestPhotosPipe()) photos: Express.Multer.File[] | undefined,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<MaintenanceRequestResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceRequests.createResidentMaintenanceRequest(ctx.residentId, body, photos ?? [], idempotencyKey);
  }

  @Get('maintenance-requests')
  async getMaintenanceRequests(
    @Query() query: FilterPortalMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<MaintenanceRequestResponse>> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceRequests.getResidentMaintenanceRequests(ctx.residentId, query);
  }

  @Get('maintenance-requests/:id/photos/:index')
  async getMaintenanceRequestPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
    @Res() res: Response,
  ): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const key = await this.maintenanceRequests.getResidentMaintenanceRequestPhotoKey(ctx.residentId, id, index);
    await streamPrivateObject(this.storage, key, res);
  }

  @Get('maintenance-requests/:id')
  async getMaintenanceRequest(@Param('id', ParseUUIDPipe) id: string): Promise<MaintenanceRequestResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceRequests.getResidentMaintenanceRequest(ctx.residentId, id);
  }
}

import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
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
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { PaginatedResponse } from '../../common/responses/paginated-api.response';
import { buildProofImageUploadPipe } from '../../common/pipes/proof-image-upload.pipe';
import { PRIVATE_OBJECT_CACHE, streamPrivateObject } from '../../common/utils/private-object.util';
import { AllowAudience } from '../../core/auth/allow-audience.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import type { AuditActor } from '../audit-events/audit-events.service';
import type { PortalDepositsResponse } from '../deposits/portal-deposits';
import { CreateMaintenanceCommentDTO } from '../maintenance-requests/dto/create-maintenance-comment.dto';
import { CreateMaintenanceRequestDTO } from '../maintenance-requests/dto/create-maintenance-request.dto';
import { FilterPortalMaintenanceRequestsDTO } from '../maintenance-requests/dto/filter-portal-maintenance-requests.dto';
import { ReopenMaintenanceRequestDTO } from '../maintenance-requests/dto/reopen-maintenance-request.dto';
import { MaintenanceRequestPhotosInterceptor } from '../maintenance-requests/maintenance-request-photos.interceptor';
import { buildMaintenanceRequestPhotosPipe } from '../maintenance-requests/maintenance-request-photos.pipe';
import { MaintenanceRequestCommentsService } from '../maintenance-requests/maintenance-request-comments.service';
import type {
  MaintenanceRequestDetailResponse,
  MaintenanceRequestResponse,
} from '../maintenance-requests/maintenance-request.response';
import { MaintenanceRequestsService } from '../maintenance-requests/maintenance-requests.service';
import { ResidentDestinationResponse } from '../payment-destinations/payment-destinations.service';
import { CreatePaymentSubmissionDTO } from '../payment-submissions/dto/create-payment-submission.dto';
import { PaymentSubmissionResponse } from '../payment-submissions/payment-submissions.service';
import { RecordPortalConsentDTO } from '../privacy/dto/record-portal-consent.dto';
import { PortalPrivacyNotice, PrivacyConsentsService } from '../privacy/privacy-consents.service';
import { ChangesBriefRecords } from '../morning-briefs/schedule/changes-brief-records.decorator';
import { documentContentDisposition } from '../residents/resident-documents.service';
import { ChangePortalPasswordDTO } from './dto/change-portal-password.dto';
import { FilterPortalBillsDTO } from './dto/filter-portal-bills.dto';
import { PortalAccountPasswordDTO } from './dto/portal-account-password.dto';
import { PortalAccountService } from './portal-account.service';
import {
  PortalDashboardResponse,
  PortalMeResponse,
  PortalParkingPassResponse,
  PortalPaymentDetailResponse,
  PortalPaymentResponse,
  PortalService,
} from './portal.service';
import { PortalAccountContext, PortalSessionService } from './portal-session.service';
import { renderPaymentReceipt } from './receipts/render-payment-receipt';

/** Password guesses on each route that checks one, per client: a few typos, not a search. */
const PASSWORD_ATTEMPT_LIMIT = { limit: 10, ttl: 60_000 };

function toResidentActor(ctx: PortalAccountContext): AuditActor {
  return { id: ctx.userId, name: `${ctx.firstName} ${ctx.lastName}`.trim(), email: ctx.email };
}

@Controller('portal')
@AllowAudience('resident')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly portalAccount: PortalAccountService,
    private readonly portalSession: PortalSessionService,
    private readonly storage: R2StorageService,
    private readonly maintenanceRequests: MaintenanceRequestsService,
    private readonly maintenanceComments: MaintenanceRequestCommentsService,
    private readonly privacyConsents: PrivacyConsentsService,
  ) {}

  @Get('me')
  async getMe(): Promise<PortalMeResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getMe(ctx);
  }

  @Post('password')
  @Throttle({ default: PASSWORD_ATTEMPT_LIMIT })
  async changePassword(
    @Body() body: ChangePortalPasswordDTO,
    @Session() session: UserSession,
  ): Promise<{ ok: true }> {
    const ctx = await this.portalSession.requireAccount();
    const sessionId = session.session?.id;
    if (!sessionId) throw new UnauthorizedException();
    return this.portal.changePassword(ctx, body.currentPassword, body.newPassword, sessionId);
  }

  /** Account deletion, step one: the re-entered password, checked before the confirm screen. 400 when wrong. */
  @Post('account/check-password')
  @Throttle({ default: PASSWORD_ATTEMPT_LIMIT })
  async checkAccountPassword(@Body() body: PortalAccountPasswordDTO): Promise<{ ok: true }> {
    const ctx = await this.portalSession.requireAccount();
    return this.portalAccount.checkPassword(ctx, body.password);
  }

  /**
   * Deletes the resident's login: password, every session, and the membership.
   * Their records stay with the organization. 400 for a wrong password, which deletes nothing.
   */
  @Post('account/delete')
  @Throttle({ default: PASSWORD_ATTEMPT_LIMIT })
  async deleteAccount(@Body() body: PortalAccountPasswordDTO): Promise<{ deleted: true }> {
    const ctx = await this.portalSession.requireAccount();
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
  @ChangesBriefRecords()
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
  @ChangesBriefRecords()
  async cancelSubmission(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentSubmissionResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.cancelSubmission(ctx.residentId, id);
  }

  @Get('deposits')
  async getDeposits(): Promise<PortalDepositsResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getDeposits(ctx);
  }

  @Get('payments')
  async getPayments(): Promise<PortalPaymentResponse[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.portal.getPayments(ctx);
  }

  @Get('payments/:id/proof')
  async getPaymentProof(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const key = await this.portal.streamPaymentProof(ctx, id);
    await streamPrivateObject(this.storage, key, res);
  }

  /** The acknowledgement receipt as a PDF the resident can save or send. */
  @Get('payments/:id/receipt')
  async getPaymentReceipt(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const payment = await this.portal.getPayment(ctx, id);
    const pdf = await renderPaymentReceipt(payment);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Length': pdf.byteLength.toString(),
      'Cache-Control': PRIVATE_OBJECT_CACHE,
      'Content-Disposition': documentContentDisposition(`${payment.acknowledgementNo}.pdf`, false),
    });
    res.end(pdf);
  }

  @Get('payments/:id')
  async getPayment(@Param('id', ParseUUIDPipe) id: string): Promise<PortalPaymentDetailResponse> {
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
  @ChangesBriefRecords()
  @UseInterceptors(MaintenanceRequestPhotosInterceptor())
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

  /** Completion proof and reopening photos, by the name in their URL. */
  @Get('maintenance-requests/:id/attachments/:name')
  async getMaintenanceRequestAttachment(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @Res() res: Response,
  ): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const key = await this.maintenanceRequests.getResidentMaintenanceRequestAttachmentKey(ctx.residentId, id, name);
    await streamPrivateObject(this.storage, key, res);
  }

  /** The resident calls off their own request while it is open. 409 once work has started. */
  @Post('maintenance-requests/:id/cancel')
  @ChangesBriefRecords()
  @HttpCode(200)
  async cancelMaintenanceRequest(@Param('id', ParseUUIDPipe) id: string): Promise<MaintenanceRequestDetailResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceRequests.cancelResidentMaintenanceRequest(ctx.residentId, id, toResidentActor(ctx));
  }

  /** "Still not fixed": reopens the resident's own resolved request. JSON, or multipart with up to three `photos`. */
  @Post('maintenance-requests/:id/reopen')
  @ChangesBriefRecords()
  @HttpCode(200)
  @UseInterceptors(MaintenanceRequestPhotosInterceptor())
  async reopenMaintenanceRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReopenMaintenanceRequestDTO,
    @UploadedFiles(buildMaintenanceRequestPhotosPipe()) photos: Express.Multer.File[] | undefined,
  ): Promise<MaintenanceRequestDetailResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceRequests.reopenResidentMaintenanceRequest(ctx.residentId, id, {
      reopenNote: body.reopenNote,
      photos: photos ?? [],
      actor: toResidentActor(ctx),
    });
  }

  /** The resident's reply on their own request's thread. Staff see it on the work order. */
  @Post('maintenance-requests/:id/comments')
  async addMaintenanceRequestComment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateMaintenanceCommentDTO,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<MaintenanceRequestDetailResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceComments.addResidentComment(ctx, id, body, idempotencyKey);
  }

  /** The request with its replies. Internal staff notes are never part of it. */
  @Get('maintenance-requests/:id')
  async getMaintenanceRequest(@Param('id', ParseUUIDPipe) id: string): Promise<MaintenanceRequestDetailResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.maintenanceRequests.getResidentMaintenanceRequest(ctx.residentId, id);
  }
}

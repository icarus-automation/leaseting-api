import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, PaymentDestination, PaymentDestinationType, PaymentMethod } from '@prisma/client';

import { changedFields } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { optimizeQrImage } from '../../core/media/optimize-qr-image';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreatePaymentDestinationDTO } from './dto/create-payment-destination.dto';
import { ReorderPaymentDestinationsDTO } from './dto/reorder-payment-destinations.dto';
import { UpdatePaymentDestinationDTO } from './dto/update-payment-destination.dto';
import {
  assertPaymentMethodShape,
  checkDetailsOf,
  destinationFieldsFor,
  PAYMENT_METHOD_ERRORS,
  type CheckDetails,
  type PaymentMethodInput,
  type StoredDestinationFields,
} from './payment-method.rules';

const PROVIDER_REQUIRED = 'Name the provider, such as GCash, Maya, BDO, or USDT.';
const DISPLAY_NAME_REQUIRED = 'Give the destination a display name.';

export interface PaymentDestinationResponse {
  id: string;
  displayName: string;
  type: PaymentDestinationType;
  providerName: string;
  /** Bank and e-wallet only; null for crypto. */
  accountName: string | null;
  /** Bank and e-wallet only; null for crypto. */
  accountNumber: string | null;
  /** Crypto only, such as TRC20. */
  network: string | null;
  /** Crypto only. */
  walletAddress: string | null;
  instructions: string | null;
  isEnabled: boolean;
  displayOrder: number;
  propertyId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * What residents get. Residence Care builds released before destination types parse
 * `method`, `accountName`, and `accountNumber` as required strings, so they stay
 * filled for every type: crypto shows its provider and network as the account name
 * and its wallet address as the number to copy.
 */
export interface ResidentDestinationResponse extends PaymentDestinationResponse {
  accountName: string;
  accountNumber: string;
  /** @deprecated Same value as `type`. Kept for Residence Care builds that still require it. */
  method: PaymentDestinationType;
}

/** The destination an ONLINE payment went to, as payment history shows it. */
export interface PaymentDestinationSummary {
  id: string;
  displayName: string;
  type: PaymentDestinationType;
  providerName: string;
}

export const PAYMENT_DESTINATION_SUMMARY_SELECT = {
  id: true,
  displayName: true,
  type: true,
  providerName: true,
} as const;

/**
 * A destination as a payment picker shows it, for staff who record a payment
 * without `payments:view`: the account number stays masked.
 */
export interface PaymentDestinationChoice extends PaymentDestinationSummary {
  /** "•••• 7907", or "TQ5n8L…ZoKt" for a crypto wallet. */
  maskedNumber: string;
  /** Null for an organization-wide destination. */
  propertyId: string | null;
}

const NUMBER_MASK = '••••';
const VISIBLE_TAIL = 4;
const WALLET_HEAD = 6;

/** Enough of an account number or wallet address to recognise it, and no more. */
export function maskedDestinationNumber(destination: Pick<DestinationAccount, 'type' | 'accountNumber' | 'walletAddress'>): string {
  if (destination.type === PaymentDestinationType.CRYPTO) {
    const address = (destination.walletAddress ?? '').trim();
    if (address.length <= WALLET_HEAD + VISIBLE_TAIL) return address;
    return `${address.slice(0, WALLET_HEAD)}…${address.slice(-VISIBLE_TAIL)}`;
  }
  const compact = (destination.accountNumber ?? '').replace(/\s+/g, '');
  if (compact.length <= VISIBLE_TAIL) return compact;
  return `${NUMBER_MASK} ${compact.slice(-VISIBLE_TAIL)}`;
}

export interface ResolvedPaymentMethod extends CheckDetails {
  method: PaymentMethod;
  /** Set for ONLINE only. */
  destination: PaymentDestinationResponse | null;
}

type DestinationAccount = Pick<
  PaymentDestination,
  'type' | 'providerName' | 'accountName' | 'accountNumber' | 'network' | 'walletAddress'
>;

/**
 * The two lines a resident pays to: account name and number for a bank or e-wallet,
 * provider and network plus the wallet address for crypto. Submissions keep a copy.
 */
export function destinationPayee(destination: DestinationAccount): { accountName: string; accountNumber: string } {
  if (destination.type === PaymentDestinationType.CRYPTO) {
    return {
      accountName: `${destination.providerName} · ${destination.network ?? ''}`.trim(),
      accountNumber: destination.walletAddress ?? '',
    };
  }
  return { accountName: destination.accountName ?? '', accountNumber: destination.accountNumber ?? '' };
}

export function toDestinationResponse(destination: PaymentDestination): PaymentDestinationResponse {
  return {
    id: destination.id,
    displayName: destination.displayName,
    type: destination.type,
    providerName: destination.providerName,
    accountName: destination.accountName,
    accountNumber: destination.accountNumber,
    network: destination.network,
    walletAddress: destination.walletAddress,
    instructions: destination.instructions,
    isEnabled: destination.isEnabled,
    displayOrder: destination.displayOrder,
    propertyId: destination.propertyId,
    createdAt: destination.createdAt,
    updatedAt: destination.updatedAt,
  };
}

export function toResidentDestinationResponse(destination: PaymentDestinationResponse): ResidentDestinationResponse {
  return { ...destination, ...destinationPayee(destination), method: destination.type };
}

function requiredText(value: string, message: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new BadRequestException(message);
  return trimmed;
}

@Injectable()
export class PaymentDestinationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  /** The caller's properties' destinations, and the organization-wide ones every property falls back to. */
  async getAllDestinations(): Promise<PaymentDestinationResponse[]> {
    const scope = await this.propertyScope.resolve();
    const destinations = await this.tenantPrisma.client.paymentDestination.findMany({
      where: scope.paymentDestinationWhere({ organizationId: this.tenantPrisma.organizationId }),
      orderBy: [{ propertyId: 'asc' }, { displayOrder: 'asc' }, { displayName: 'asc' }],
    });
    return destinations.map(toDestinationResponse);
  }

  /**
   * The enabled destinations a payment can name, at the caller's properties or
   * organization-wide, in picker order. The caller applies the property fallback.
   */
  async getDestinationChoices(): Promise<PaymentDestinationChoice[]> {
    const scope = await this.propertyScope.resolve();
    const destinations = await this.tenantPrisma.client.paymentDestination.findMany({
      where: scope.paymentDestinationWhere({ organizationId: this.tenantPrisma.organizationId, isEnabled: true }),
      orderBy: [{ propertyId: 'asc' }, { displayOrder: 'asc' }, { displayName: 'asc' }],
      select: {
        ...PAYMENT_DESTINATION_SUMMARY_SELECT,
        accountNumber: true,
        walletAddress: true,
        propertyId: true,
      },
    });
    return destinations.map(({ accountNumber, walletAddress, ...destination }) => ({
      ...destination,
      maskedNumber: maskedDestinationNumber({ type: destination.type, accountNumber, walletAddress }),
    }));
  }

  async getDestination(id: string): Promise<PaymentDestination> {
    const destination = await this.tenantPrisma.client.paymentDestination.findFirst({
      where: { id, organizationId: this.tenantPrisma.organizationId },
    });
    if (!destination) throw new NotFoundException('Payment destination not found');
    if (destination.propertyId) await this.propertyScope.assertProperty(destination.propertyId);
    return destination;
  }

  async getEffectiveDestinations(propertyId: string): Promise<PaymentDestinationResponse[]> {
    const organizationId = this.tenantPrisma.organizationId;
    const propertyRows = await this.tenantPrisma.client.paymentDestination.findMany({
      where: { organizationId, propertyId, isEnabled: true },
      orderBy: [{ displayOrder: 'asc' }, { displayName: 'asc' }],
    });
    if (propertyRows.length > 0) return propertyRows.map(toDestinationResponse);

    const orgRows = await this.tenantPrisma.client.paymentDestination.findMany({
      where: { organizationId, propertyId: null, isEnabled: true },
      orderBy: [{ displayOrder: 'asc' }, { displayName: 'asc' }],
    });
    return orgRows.map(toDestinationResponse);
  }

  /**
   * Checks how staff say money was received at a property. ONLINE must name an enabled
   * destination that property offers (its own, or the organization's when it has none);
   * CASH and CHECK name none, and only CHECK keeps check details.
   */
  async resolvePaymentMethod(propertyId: string, input: PaymentMethodInput): Promise<ResolvedPaymentMethod> {
    assertPaymentMethodShape(input);
    const check = checkDetailsOf(input);
    if (input.method !== PaymentMethod.ONLINE) return { method: input.method, destination: null, ...check };

    const available = await this.getEffectiveDestinations(propertyId);
    const destination = available.find((row) => row.id === input.destinationId);
    if (!destination) throw new BadRequestException(PAYMENT_METHOD_ERRORS.destinationUnavailable);
    return { method: PaymentMethod.ONLINE, destination, ...check };
  }

  async createDestination(
    body: CreatePaymentDestinationDTO,
    qrImage: Express.Multer.File,
    actor: AuditActor | null = null,
  ): Promise<PaymentDestinationResponse> {
    await this.assertCanPlaceAt(body.propertyId ?? null);
    const displayName = requiredText(body.displayName, DISPLAY_NAME_REQUIRED);
    const providerName = requiredText(body.providerName, PROVIDER_REQUIRED);
    const account = destinationFieldsFor(body);
    if (body.propertyId) await this.requireProperty(body.propertyId);
    const qrImageKey = await this.uploadQrImage(qrImage);
    try {
      const destination = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.paymentDestination.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            displayName,
            type: body.type,
            providerName,
            ...account,
            instructions: body.instructions?.trim() || null,
            propertyId: body.propertyId ?? null,
            displayOrder: body.displayOrder ?? 0,
            qrImageKey,
          },
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PAYMENT_DESTINATION_CREATED,
          actor,
          target: { type: AuditTargetType.PAYMENT_DESTINATION, id: created.id, label: created.displayName },
          propertyId: created.propertyId,
          after: {
            name: created.displayName,
            type: destinationTypeWord(created.type),
            provider: created.providerName,
            enabled: created.isEnabled ? 'Enabled' : 'Disabled',
          },
        });
        return created;
      });
      return toDestinationResponse(destination);
    } catch (error) {
      await this.storage.deleteObject(qrImageKey);
      throw error;
    }
  }

  async updateDestination(
    id: string,
    body: UpdatePaymentDestinationDTO,
    qrImage?: Express.Multer.File,
    actor: AuditActor | null = null,
  ): Promise<PaymentDestinationResponse> {
    const existing = await this.getDestination(id);
    await this.assertCanPlaceAt(existing.propertyId);
    if (body.propertyId !== undefined) await this.assertCanPlaceAt(body.propertyId);
    if (body.propertyId) await this.requireProperty(body.propertyId);
    const account = this.updatedAccountFields(existing, body);
    const displayName =
      body.displayName === undefined ? undefined : requiredText(body.displayName, DISPLAY_NAME_REQUIRED);
    const providerName =
      body.providerName === undefined ? undefined : requiredText(body.providerName, PROVIDER_REQUIRED);

    let qrImageKey: string | undefined;
    if (qrImage) {
      qrImageKey = await this.uploadQrImage(qrImage);
    }

    try {
      const destination = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.paymentDestination.update({
          where: { id },
          data: {
            displayName,
            type: body.type,
            providerName,
            ...account,
            instructions: body.instructions === undefined ? undefined : body.instructions.trim() || null,
            propertyId: body.propertyId === undefined ? undefined : body.propertyId,
            displayOrder: body.displayOrder,
            isEnabled: body.isEnabled,
            qrImageKey,
          },
        });
        const diff = changedFields({
          name: [existing.displayName, updated.displayName],
          type: [destinationTypeWord(existing.type), destinationTypeWord(updated.type)],
          provider: [existing.providerName, updated.providerName],
          enabled: [existing.isEnabled ? 'Enabled' : 'Disabled', updated.isEnabled ? 'Enabled' : 'Disabled'],
        });
        if (diff) {
          await this.audit.record(tx, {
            organizationId: this.tenantPrisma.organizationId,
            action: AuditAction.PAYMENT_DESTINATION_EDITED,
            actor,
            target: { type: AuditTargetType.PAYMENT_DESTINATION, id: updated.id, label: updated.displayName },
            propertyId: updated.propertyId,
            before: diff.before,
            after: diff.after,
          });
        }
        return updated;
      });
      if (qrImageKey && existing.qrImageKey) await this.storage.deleteObject(existing.qrImageKey);
      return toDestinationResponse(destination);
    } catch (error) {
      if (qrImageKey) await this.storage.deleteObject(qrImageKey);
      throw error;
    }
  }

  async reorderDestinations(body: ReorderPaymentDestinationsDTO): Promise<PaymentDestinationResponse[]> {
    if ((await this.propertyScope.resolve()).isLimited) {
      const placed = await this.tenantPrisma.client.paymentDestination.findMany({
        where: { id: { in: body.items.map((item) => item.id) } },
        select: { propertyId: true },
      });
      for (const destination of placed) await this.assertCanPlaceAt(destination.propertyId);
    }

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      for (const item of body.items) {
        const updated = await tx.paymentDestination.updateMany({
          where: { id: item.id, organizationId: this.tenantPrisma.organizationId },
          data: { displayOrder: item.displayOrder },
        });
        if (updated.count !== 1) throw new NotFoundException('Payment destination not found');
      }
    });
    return this.getAllDestinations();
  }

  /**
   * An edit that touches the type or any account field is checked against the type the
   * destination ends up with; fields it leaves out keep their stored values. Untouched,
   * the stored fields stand.
   */
  private updatedAccountFields(
    existing: PaymentDestination,
    body: UpdatePaymentDestinationDTO,
  ): Partial<StoredDestinationFields> {
    const touched = [body.type, body.accountName, body.accountNumber, body.network, body.walletAddress].some(
      (value) => value !== undefined,
    );
    if (!touched) return {};
    return destinationFieldsFor({
      type: body.type ?? existing.type,
      accountName: body.accountName ?? existing.accountName,
      accountNumber: body.accountNumber ?? existing.accountNumber,
      network: body.network ?? existing.network,
      walletAddress: body.walletAddress ?? existing.walletAddress,
    });
  }

  /**
   * Changing a destination takes its property; an organization-wide one
   * (`propertyId` null) reaches every property's residents, so it takes all of them.
   */
  private async assertCanPlaceAt(propertyId: string | null): Promise<void> {
    if (propertyId) await this.propertyScope.assertProperty(propertyId);
    else await this.propertyScope.assertAllProperties();
  }

  /** Residents load this image each time they pay, so it is stored small. */
  private async uploadQrImage(file: Express.Multer.File): Promise<string> {
    return this.storage.uploadObject(await optimizeQrImage(file), 'payment-destination-qr');
  }

  private async requireProperty(propertyId: string): Promise<void> {
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: propertyId },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
  }
}

function destinationTypeWord(type: PaymentDestinationType): string {
  if (type === PaymentDestinationType.BANK_TRANSFER) return 'Bank transfer';
  if (type === PaymentDestinationType.E_WALLET) return 'E-wallet';
  return 'Crypto';
}

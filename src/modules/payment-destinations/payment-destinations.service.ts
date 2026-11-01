import { Injectable, NotFoundException } from '@nestjs/common';
import { PaymentDestination } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreatePaymentDestinationDTO } from './dto/create-payment-destination.dto';
import { ReorderPaymentDestinationsDTO } from './dto/reorder-payment-destinations.dto';
import { UpdatePaymentDestinationDTO } from './dto/update-payment-destination.dto';

export interface PaymentDestinationResponse {
  id: string;
  displayName: string;
  method: PaymentDestination['method'];
  accountName: string;
  accountNumber: string;
  instructions: string | null;
  isEnabled: boolean;
  displayOrder: number;
  propertyId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toDestinationResponse(destination: PaymentDestination): PaymentDestinationResponse {
  return {
    id: destination.id,
    displayName: destination.displayName,
    method: destination.method,
    accountName: destination.accountName,
    accountNumber: destination.accountNumber,
    instructions: destination.instructions,
    isEnabled: destination.isEnabled,
    displayOrder: destination.displayOrder,
    propertyId: destination.propertyId,
    createdAt: destination.createdAt,
    updatedAt: destination.updatedAt,
  };
}

@Injectable()
export class PaymentDestinationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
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

  async createDestination(
    body: CreatePaymentDestinationDTO,
    qrImage: Express.Multer.File,
  ): Promise<PaymentDestinationResponse> {
    await this.assertCanPlaceAt(body.propertyId ?? null);
    if (body.propertyId) await this.requireProperty(body.propertyId);
    const qrImageKey = await this.storage.uploadObject(qrImage, 'payment-destination-qr');
    try {
      const destination = await this.tenantPrisma.client.paymentDestination.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          displayName: body.displayName.trim(),
          method: body.method,
          accountName: body.accountName.trim(),
          accountNumber: body.accountNumber.trim(),
          instructions: body.instructions?.trim() || null,
          propertyId: body.propertyId ?? null,
          displayOrder: body.displayOrder ?? 0,
          qrImageKey,
        },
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
  ): Promise<PaymentDestinationResponse> {
    const existing = await this.getDestination(id);
    await this.assertCanPlaceAt(existing.propertyId);
    if (body.propertyId !== undefined) await this.assertCanPlaceAt(body.propertyId);
    if (body.propertyId) await this.requireProperty(body.propertyId);

    let qrImageKey: string | undefined;
    if (qrImage) {
      qrImageKey = await this.storage.uploadObject(qrImage, 'payment-destination-qr');
    }

    try {
      const destination = await this.tenantPrisma.client.paymentDestination.update({
        where: { id },
        data: {
          displayName: body.displayName?.trim(),
          method: body.method,
          accountName: body.accountName?.trim(),
          accountNumber: body.accountNumber?.trim(),
          instructions: body.instructions === undefined ? undefined : body.instructions.trim() || null,
          propertyId: body.propertyId === undefined ? undefined : body.propertyId,
          displayOrder: body.displayOrder,
          isEnabled: body.isEnabled,
          qrImageKey,
        },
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
   * Changing a destination takes its property; an organization-wide one
   * (`propertyId` null) reaches every property's residents, so it takes all of them.
   */
  private async assertCanPlaceAt(propertyId: string | null): Promise<void> {
    if (propertyId) await this.propertyScope.assertProperty(propertyId);
    else await this.propertyScope.assertAllProperties();
  }

  private async requireProperty(propertyId: string): Promise<void> {
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: propertyId },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
  }
}

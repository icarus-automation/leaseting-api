import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingTerminal, Prisma } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateParkingTerminalDTO } from './dto/create-parking-terminal.dto';
import { FilterParkingTerminalsDTO } from './dto/filter-parking-terminals.dto';
import { UpdateParkingTerminalDTO } from './dto/update-parking-terminal.dto';

export interface ParkingTerminalResponse {
  id: string;
  name: string;
  isActive: boolean;
  propertyId: string;
  propertyName: string;
  propertyIsArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const propertyInclude = {
  property: { select: { id: true, name: true, isArchived: true } },
} as const;

type TerminalWithProperty = ParkingTerminal & {
  property: { id: string; name: string; isArchived: boolean };
};

@Injectable()
export class ParkingTerminalsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async createParkingTerminal(body: CreateParkingTerminalDTO): Promise<ParkingTerminalResponse> {
    await this.propertyScope.assertProperty(body.propertyId);
    await this.assertActiveProperty(body.propertyId);

    try {
      const terminal = await this.tenantPrisma.client.parkingTerminal.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
          propertyId: body.propertyId,
          isActive: body.isActive ?? true,
        },
        include: propertyInclude,
      });
      return this.toParkingTerminalResponse(terminal);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Terminal name already in use at this property');
    }
  }

  /** The caller's properties' terminals: the staff list, and the terminal picker on the parking app. */
  async getAllParkingTerminals(query: FilterParkingTerminalsDTO): Promise<ParkingTerminalResponse[]> {
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const where: Prisma.ParkingTerminalWhereInput = query.propertyId
      ? { propertyId: query.propertyId }
      : {};
    const terminals = await this.tenantPrisma.client.parkingTerminal.findMany({
      where: scope.parkingTerminalWhere(where),
      include: propertyInclude,
    });
    return this.sortTerminals(terminals).map((terminal) => this.toParkingTerminalResponse(terminal));
  }

  async updateParkingTerminal(
    id: string,
    body: UpdateParkingTerminalDTO,
  ): Promise<ParkingTerminalResponse> {
    await this.assertTerminalExists(id);
    if (body.propertyId) {
      await this.propertyScope.assertProperty(body.propertyId);
      await this.assertActiveProperty(body.propertyId);
    }

    try {
      const terminal = await this.tenantPrisma.client.parkingTerminal.update({
        where: { id },
        data: {
          ...(body.name !== undefined && { name: body.name.trim() }),
          ...(body.propertyId !== undefined && { propertyId: body.propertyId }),
          ...(body.isActive !== undefined && { isActive: body.isActive }),
        },
        include: propertyInclude,
      });
      return this.toParkingTerminalResponse(terminal);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Terminal name already in use at this property');
    }
  }

  /** Deletes a terminal nothing was recorded on. One with shifts or sessions keeps them, and is disabled instead. */
  async deleteParkingTerminal(id: string): Promise<ParkingTerminalResponse> {
    await this.assertTerminalExists(id);
    await this.assertNoShiftsOrSessions(id);
    const terminal = await this.tenantPrisma.client.parkingTerminal.delete({
      where: { id },
      include: propertyInclude,
    });
    return this.toParkingTerminalResponse(terminal);
  }

  /** 404 for an unknown terminal, 403 for one at a property outside the caller's limits. */
  private async assertTerminalExists(id: string): Promise<void> {
    const existing = await this.tenantPrisma.client.parkingTerminal.findFirst({
      where: { id },
      select: { id: true, propertyId: true },
    });
    if (!existing) throw new NotFoundException('Terminal not found');
    await this.propertyScope.assertProperty(existing.propertyId);
  }

  private async assertNoShiftsOrSessions(id: string): Promise<void> {
    const used = await this.tenantPrisma.client.parkingTerminal.findFirst({
      where: { id, OR: [{ shifts: { some: {} } }, { sessions: { some: {} } }] },
      select: { id: true },
    });
    if (used) {
      throw new ConflictException('This terminal has recorded shifts or sessions. Disable it instead.');
    }
  }

  private async assertActiveProperty(propertyId: string): Promise<void> {
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: propertyId, isArchived: false },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
  }

  private sortTerminals(rows: TerminalWithProperty[]): TerminalWithProperty[] {
    return [...rows].sort(
      (a, b) =>
        Number(b.isActive) - Number(a.isActive) ||
        a.property.name.localeCompare(b.property.name) ||
        a.name.localeCompare(b.name),
    );
  }

  private toParkingTerminalResponse(terminal: TerminalWithProperty): ParkingTerminalResponse {
    return {
      id: terminal.id,
      name: terminal.name,
      isActive: terminal.isActive,
      propertyId: terminal.property.id,
      propertyName: terminal.property.name,
      propertyIsArchived: terminal.property.isArchived,
      createdAt: terminal.createdAt,
      updatedAt: terminal.updatedAt,
    };
  }
}

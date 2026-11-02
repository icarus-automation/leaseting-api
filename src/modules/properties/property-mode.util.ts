import { ConflictException } from '@nestjs/common';
import { PropertyMode } from '@prisma/client';

export function assertLeaseAllowed(mode: PropertyMode): void {
  if (mode !== PropertyMode.RENTAL) {
    throw new ConflictException('A condo unit cannot have a lease');
  }
}

export function assertOwnershipAllowed(mode: PropertyMode): void {
  if (mode !== PropertyMode.CONDO) {
    throw new ConflictException('A rental unit cannot be sold');
  }
}

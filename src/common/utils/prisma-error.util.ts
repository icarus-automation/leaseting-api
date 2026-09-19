import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export function mapPrismaWriteError(error: unknown, conflictMessage: string): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return new ConflictException(conflictMessage);
  }
  return error;
}

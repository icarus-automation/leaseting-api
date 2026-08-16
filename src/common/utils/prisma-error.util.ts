import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

// Shared write-error mapper: unique-constraint violations (P2002) become a
// 409 with a domain-specific message; everything else is rethrown untouched
// so the global HttpExceptionFilter can classify it.
export function mapPrismaWriteError(error: unknown, conflictMessage: string): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return new ConflictException(conflictMessage);
  }
  return error;
}

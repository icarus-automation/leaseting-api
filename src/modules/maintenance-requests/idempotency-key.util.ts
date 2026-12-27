import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { MAX_IDEMPOTENCY_KEY_LENGTH } from './maintenance-request.constants';

/** The Idempotency-Key header as it is stored: null when there is none, 400 when it is too long. */
export function toIdempotencyKey(header: string | undefined): string | null {
  if (header && header.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new BadRequestException(`Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`);
  }
  return header || null;
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

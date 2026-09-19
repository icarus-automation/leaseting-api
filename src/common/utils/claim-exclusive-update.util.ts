import { ConflictException } from '@nestjs/common';

export async function claimExclusiveUpdate(
  update: Promise<{ count: number }>,
  conflict: string,
): Promise<void> {
  const { count } = await update;
  if (count === 0) throw new ConflictException(conflict);
}

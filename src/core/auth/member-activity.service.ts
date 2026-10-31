import { Injectable } from '@nestjs/common';

import { PrismaService } from '../database/prisma.service';

/** How stale `Member.lastActiveAt` may get: one write per person, organization and interval. */
export const MEMBER_ACTIVITY_INTERVAL_MS = 5 * 60 * 1000;

// Enough for every member signed in at once; past it the oldest entries go,
// which only costs one extra (conditional) write each.
const MAX_REMEMBERED = 10_000;

/**
 * Keeps `Member.lastActiveAt`: when someone last made a request in an
 * organization. Each process remembers its own last write per membership, and
 * the update itself skips a row written within the interval, so a busy session
 * writes at most once every few minutes.
 */
@Injectable()
export class MemberActivityService {
  private readonly lastWritten = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  async recordActivity(userId: string, organizationId: string, now: Date = new Date()): Promise<void> {
    const key = `${organizationId}:${userId}`;
    const previous = this.lastWritten.get(key);
    if (previous !== undefined && now.getTime() - previous < MEMBER_ACTIVITY_INTERVAL_MS) return;
    this.remember(key, now.getTime());

    const staleBefore = new Date(now.getTime() - MEMBER_ACTIVITY_INTERVAL_MS);
    await this.prisma.member.updateMany({
      where: {
        userId,
        organizationId,
        OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: staleBefore } }],
      },
      data: { lastActiveAt: now },
    });
  }

  private remember(key: string, at: number): void {
    this.lastWritten.delete(key);
    this.lastWritten.set(key, at);
    while (this.lastWritten.size > MAX_REMEMBERED) {
      const oldest = this.lastWritten.keys().next();
      if (oldest.done) return;
      this.lastWritten.delete(oldest.value);
    }
  }
}

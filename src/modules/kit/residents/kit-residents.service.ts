import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';

import { PropertyScopeService } from '../../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import {
  type KitResident,
  type MentionableResident,
  type ResidentLookup,
  findMentionableResidents,
  searchMentionableResidents,
} from './resident-lookup';
import { mentionedResidentIds, mentionsAsText, rewriteMentions } from './resident-mention.util';

export const KIT_MENTION_ERROR_CODES = {
  mismatch: 'KIT_MENTIONS_MISMATCH',
  outOfScope: 'KIT_MENTION_OUT_OF_SCOPE',
} as const;

/** A message checked and ready for Kit. */
export interface KitAsk {
  /** As stored: each mention carries the name on record. */
  content: string;
  /** As read: mentions become plain names. */
  text: string;
  /** The tenants the user picked, in the order they first appear. */
  residents: KitResident[];
}

@Injectable()
export class KitResidentsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async searchMentionableResidents(search: string | undefined): Promise<MentionableResident[]> {
    return searchMentionableResidents(await this.lookup(), search?.trim());
  }

  /**
   * Checks a message before Kit reads it. The mention ids sent with it must be
   * exactly the ones in its text, and every one must be a tenant the asker can
   * see who isn't archived. Former tenants pass: a search offers them too. Any miss rejects the whole message, with one answer for
   * archived, foreign and out-of-scope ids alike.
   */
  async prepareAsk(content: string, mentionIds: readonly string[] = []): Promise<KitAsk> {
    const inText = mentionedResidentIds(content);
    const declared = [...new Set(mentionIds.map((id) => id.toLowerCase()))];
    if (!sameIds(inText, declared)) throw mentionsMismatch();

    if (inText.length === 0) return { content, text: content, residents: [] };

    const found = await findMentionableResidents(await this.lookup(), inText);
    const byId = new Map(found.map((resident) => [resident.id, resident]));
    const residents = inText.map((id) => byId.get(id));
    if (residents.some((resident) => resident === undefined)) throw mentionOutOfScope();

    const canonical = rewriteMentions(content, (id) => byId.get(id)?.name);
    return { content: canonical, text: mentionsAsText(canonical), residents: residents as KitResident[] };
  }

  private async lookup(): Promise<ResidentLookup> {
    return {
      client: this.tenantPrisma.client,
      organizationId: this.tenantPrisma.organizationId,
      propertyScope: await this.propertyScope.resolve(),
    };
  }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}

function mentionsMismatch(): BadRequestException {
  return new BadRequestException({
    error: 'Bad Request',
    code: KIT_MENTION_ERROR_CODES.mismatch,
    message: "The tenants you picked don't match your message. Pick them again with @ and resend.",
  });
}

function mentionOutOfScope(): ForbiddenException {
  return new ForbiddenException({
    error: 'Forbidden',
    code: KIT_MENTION_ERROR_CODES.outOfScope,
    message:
      "One of the tenants you mentioned isn't available to you. They may be archived or in a property you don't manage. Remove them and pick again with @.",
  });
}

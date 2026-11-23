import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma, PrivacyNoticeVersion } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { ensurePrivacyNotice } from './privacy-notice.starter';
import {
  CurrentPrivacyNotice,
  PrivacyNoticeVersionDetail,
  PrivacyNoticeVersionSummary,
  privacyNoticeLabel,
  privacyNoticePublicUrl,
  toCurrentNotice,
  toVersionDetail,
  toVersionSummary,
} from './privacy-notice.records';

export interface PrivacyNoticeResponse {
  current: PrivacyNoticeVersionDetail;
  /** Newest first, without their text. Open one with GET /privacy-notice/versions/:version. */
  versions: PrivacyNoticeVersionSummary[];
  publicUrl: string;
  /** The current notice is still Leaseting's starter: the owner should review it. */
  needsReview: boolean;
}

export interface PublicPrivacyNoticeResponse {
  organization: { name: string; logo: string | null };
  version: number;
  publishedAt: Date;
  body: string;
}

const ORGANIZATION_SELECT = { id: true, name: true, slug: true, logo: true, addressLine: true, city: true } as const;

type NoticeOrganization = Prisma.OrganizationGetPayload<{ select: typeof ORGANIZATION_SELECT }>;

/**
 * The organization and its current notice, publishing the starter first if it
 * has none. `tx` must carry the organization's RLS context.
 */
export async function loadCurrentNotice(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<{ organization: NoticeOrganization; current: PrivacyNoticeVersion }> {
  const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: ORGANIZATION_SELECT });
  if (!organization) throw new NotFoundException('Organization not found');
  return { organization, current: await ensurePrivacyNotice(tx, organization) };
}

/**
 * The organization's privacy notice. It is only ever versions: publishing adds
 * the next one, and the database refuses edits to a published version.
 */
@Injectable()
export class PrivacyNoticesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async getNotice(): Promise<PrivacyNoticeResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, organizationId);
      const versions = await tx.privacyNoticeVersion.findMany({
        where: { organizationId },
        orderBy: { version: 'desc' },
        omit: { body: true },
      });
      return {
        current: toVersionDetail(current),
        versions: versions.map(toVersionSummary),
        publicUrl: privacyNoticePublicUrl(organization.slug),
        needsReview: current.isStarter,
      };
    });
  }

  async getVersion(version: number): Promise<PrivacyNoticeVersionDetail> {
    const row = await this.tenantPrisma.client.privacyNoticeVersion.findFirst({
      where: { organizationId: this.tenantPrisma.organizationId, version },
    });
    if (!row) throw new NotFoundException(`Privacy notice version ${version} not found`);
    return toVersionDetail(row);
  }

  /** The current version, for a screen that links the notice. */
  async getCurrent(): Promise<CurrentPrivacyNotice> {
    const organizationId = this.tenantPrisma.organizationId;
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, organizationId);
      return toCurrentNotice(current, organization.slug);
    });
  }

  /**
   * Publishes `body` as the next version. The same text again is refused,
   * since every version asks residents to agree again, except to adopt the
   * starter as it stands.
   */
  async publish(body: string, actor: AuditActor | null): Promise<PrivacyNoticeResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    try {
      await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
        const { current } = await loadCurrentNotice(tx, organizationId);
        if (!current.isStarter && current.body === body) {
          throw new BadRequestException('Nothing changed. Edit the notice before you publish a new version.');
        }
        const published = await tx.privacyNoticeVersion.create({
          data: {
            organizationId,
            version: current.version + 1,
            body,
            publishedById: actor?.id ?? null,
            publishedByName: actor?.name ?? null,
            publishedByEmail: actor?.email ?? null,
          },
        });
        await this.audit.record(tx, {
          organizationId,
          action: AuditAction.PRIVACY_NOTICE_PUBLISHED,
          actor,
          target: { type: AuditTargetType.PRIVACY_NOTICE, id: published.id, label: privacyNoticeLabel(published.version) },
          propertyId: null,
          before: { version: current.version },
          after: { version: published.version },
        });
      });
    } catch (error) {
      // Someone else published the same version number first.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Someone published the notice just now. Reload to see their version first.');
      }
      throw error;
    }
    return this.getNotice();
  }

  /** The public page: the current notice of the organization with this slug. No session. */
  async getPublicNotice(slug: string): Promise<PublicPrivacyNoticeResponse> {
    const organization = await this.prisma.organization.findUnique({ where: { slug }, select: { id: true } });
    if (!organization) throw new NotFoundException('Privacy notice not found');

    return runInTenantTransaction(this.prisma, organization.id, async (tx) => {
      const { organization: owner, current } = await loadCurrentNotice(tx, organization.id);
      return {
        organization: { name: owner.name, logo: owner.logo },
        version: current.version,
        publishedAt: current.publishedAt,
        body: current.body,
      };
    });
  }
}

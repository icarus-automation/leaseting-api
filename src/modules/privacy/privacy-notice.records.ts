import { PrivacyNoticeVersion } from '@prisma/client';

import { env } from '../../core/config/env.config';

export interface PrivacyNoticePublisher {
  id: string | null;
  name: string | null;
  email: string | null;
}

export interface PrivacyNoticeVersionSummary {
  id: string;
  version: number;
  /** Leaseting's starter text, not yet replaced by the organization's own. */
  isStarter: boolean;
  publishedAt: Date;
  /** Null for the starter, which nobody signed in published. */
  publishedBy: PrivacyNoticePublisher | null;
}

export interface PrivacyNoticeVersionDetail extends PrivacyNoticeVersionSummary {
  body: string;
}

/** What the wizard and Residence Care need to name and link the current notice. */
export interface CurrentPrivacyNotice {
  id: string;
  version: number;
  publishedAt: Date;
  publicUrl: string;
}

/**
 * The notice's stable public page in the staff web app. It always shows the
 * current version, so the link never changes.
 */
export function privacyNoticePublicUrl(organizationSlug: string): string {
  return `${env.STAFF_APP_URL.replace(/\/+$/, '')}/privacy/${encodeURIComponent(organizationSlug)}`;
}

export function privacyNoticeLabel(version: number): string {
  return `Privacy notice v${version}`;
}

export function toVersionSummary(row: Omit<PrivacyNoticeVersion, 'body'>): PrivacyNoticeVersionSummary {
  return {
    id: row.id,
    version: row.version,
    isStarter: row.isStarter,
    publishedAt: row.publishedAt,
    publishedBy:
      row.publishedById || row.publishedByName || row.publishedByEmail
        ? { id: row.publishedById, name: row.publishedByName, email: row.publishedByEmail }
        : null,
  };
}

export function toVersionDetail(row: PrivacyNoticeVersion): PrivacyNoticeVersionDetail {
  return { ...toVersionSummary(row), body: row.body };
}

export function toCurrentNotice(row: PrivacyNoticeVersion, organizationSlug: string): CurrentPrivacyNotice {
  return {
    id: row.id,
    version: row.version,
    publishedAt: row.publishedAt,
    publicUrl: privacyNoticePublicUrl(organizationSlug),
  };
}

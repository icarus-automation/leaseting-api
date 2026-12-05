import type { MorningBrief, MorningBriefWriter } from '@prisma/client';

import type { AttentionCounts, AttentionKind, AttentionLink } from './attention/attention.types';
import type { BriefOverflow, ResolvedItem } from './brief/brief-content';
import { readContent } from './brief/brief-content';
import type { BriefSettings } from './schedule/brief-schedule';

export interface MorningBriefItemResponse {
  key: string;
  kind: AttentionKind;
  title: string;
  why: string;
  link: AttentionLink;
}

export interface MorningBriefResponse {
  id: string;
  propertyId: string;
  propertyName: string;
  /** The organization's local date, yyyy-mm-dd. */
  date: string;
  headline: string;
  counts: AttentionCounts;
  items: MorningBriefItemResponse[];
  overflow: BriefOverflow[];
  resolved: ResolvedItem[];
  writer: MorningBriefWriter;
  generatedAt: Date;
  /** When the caller opened it in full. Null shows it as new. */
  readAt: Date | null;
}

export interface MorningBriefsResponse extends BriefSettings {
  /** The organization's local date, yyyy-mm-dd. */
  date: string;
  /** True once today's send time has passed: every property then has a brief. */
  due: boolean;
  briefs: MorningBriefResponse[];
}

export function toBriefResponse(brief: MorningBrief, readAt: Date | null): MorningBriefResponse {
  const content = readContent(brief.content);
  return {
    id: brief.id,
    propertyId: brief.propertyId,
    propertyName: content.propertyName,
    date: brief.briefDate.toISOString().slice(0, 10),
    headline: brief.headline,
    counts: content.counts,
    items: content.items.map(({ key, kind, title, why, link }) => ({ key, kind, title, why, link })),
    overflow: content.overflow,
    resolved: content.resolved,
    writer: brief.writer,
    generatedAt: brief.generatedAt,
    readAt,
  };
}

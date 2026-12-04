import { KitDocumentFormat } from '@prisma/client';

import { mentionsAsText } from '../residents/resident-mention.util';

const COMMAND_PATTERN = /^\/document\b:?\s*/i;

const PDF_PATTERN = /\bpdf\b/i;

const XLSX_PATTERN =
  /\b(?:excel|xlsx?|spread\s?sheets?|workbooks?|worksheets?|(?<!\b(?:balance|fact|spec|cover|term|tear|cheat)\s)sheets?)\b/i;

const FILE_KIND = String.raw`(?:pdf|excel|xlsx?|spread\s?sheets?|workbooks?|worksheets?|files?)`;
const ARTICLE = String.raw`(?:(?:an?|the)\s+)?`;
const EXPLICIT_FILE_REQUEST = new RegExp(
  [
    String.raw`^\s*(?:please\s+)?(?:${ARTICLE}${FILE_KIND}|export|download)\b`,
    String.raw`\b(?:as|into|in|to)\s+${ARTICLE}${FILE_KIND}\b`,
    String.raw`\b(?:make|create|generate|build|attach|send|give|save|want|need)\s+(?:(?:me|it|that|this)\s+)?${ARTICLE}${FILE_KIND}\b`,
    String.raw`\b(?:(?:can|for|to)\s+download|downloadable)\b`,
  ].join('|'),
  'i',
);

export interface DocumentCommand {
  instruction: string;
  explicitFormat: KitDocumentFormat | null;
}

export function parseDocumentCommand(content: string): DocumentCommand | null {
  const trimmed = content.trim();
  if (!COMMAND_PATTERN.test(trimmed)) return null;

  const instruction = trimmed.replace(COMMAND_PATTERN, '').trim();
  return { instruction, explicitFormat: detectExplicitFormat(mentionsAsText(instruction)) };
}

export function requestsFile(instruction: string): boolean {
  return EXPLICIT_FILE_REQUEST.test(instruction);
}

export function detectExplicitFormat(instruction: string): KitDocumentFormat | null {
  const wantsPdf = PDF_PATTERN.test(instruction);
  const wantsXlsx = XLSX_PATTERN.test(instruction);
  if (wantsPdf === wantsXlsx) return null;
  return wantsPdf ? KitDocumentFormat.PDF : KitDocumentFormat.XLSX;
}

export function toFileStem(value: string): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 60)
    .replace(/-$/, '');
  return slug || 'kit-document';
}

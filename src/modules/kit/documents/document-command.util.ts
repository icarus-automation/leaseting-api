import { KitDocumentFormat } from '@prisma/client';

/** The trigger, at the start of a turn. Case-insensitive, optional colon. */
const COMMAND_PATTERN = /^\/document\b:?\s*/i;

/**
 * Only the format itself counts as "explicit".
 *
 * A document *kind* ("notice", "memo", "tracker") is a strong hint but not an
 * instruction, and the model reads the whole sentence better than a regex
 * does. Keeping this list to literal format words is what makes the override
 * safe to apply unconditionally: when it fires, the user really did name a
 * format, so obeying it can't be wrong.
 */
const PDF_PATTERN = /\bpdf\b/i;

/**
 * "sheet" is the loose one — "balance sheet" and "fact sheet" are printed
 * documents, not spreadsheets, so they stay out and the model decides.
 */
const XLSX_PATTERN =
  /\b(?:excel|xlsx?|spread\s?sheets?|workbooks?|worksheets?|(?<!\b(?:balance|fact|spec|cover|term|tear|cheat)\s)sheets?)\b/i;

export interface DocumentCommand {
  /** What to build, with the trigger stripped. Empty when none was given. */
  instruction: string;
  /** Set only when the request named a format; otherwise the model picks. */
  explicitFormat: KitDocumentFormat | null;
}

/** Null when this turn is ordinary chat rather than a document request. */
export function parseDocumentCommand(content: string): DocumentCommand | null {
  const trimmed = content.trim();
  if (!COMMAND_PATTERN.test(trimmed)) return null;

  const instruction = trimmed.replace(COMMAND_PATTERN, '').trim();
  return { instruction, explicitFormat: detectExplicitFormat(instruction) };
}

/**
 * Null when the text names both formats or neither — in both cases the model
 * is better placed to choose than a coin flip is.
 */
export function detectExplicitFormat(instruction: string): KitDocumentFormat | null {
  const wantsPdf = PDF_PATTERN.test(instruction);
  const wantsXlsx = XLSX_PATTERN.test(instruction);
  if (wantsPdf === wantsXlsx) return null;
  return wantsPdf ? KitDocumentFormat.PDF : KitDocumentFormat.XLSX;
}

/**
 * A filesystem-safe stem. Falls back to a generic name rather than an empty
 * one, since a download with no name is worse than a vague one.
 */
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

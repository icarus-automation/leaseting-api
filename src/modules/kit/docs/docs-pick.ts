import { z } from 'zod';

import { type DocsArticle, type DocsSection, pagePath } from './docs-library.util';

/** The most sections one answer is given, before a picked `##` brings its `###` sections along. */
export const MAX_PICKED_SECTIONS = 4;

/** What Kit reads from the guides for one answer, about 3,000 tokens. */
export const GUIDE_CONTEXT_MAX_CHARS = 12_000;

export const docsPickSchema = z.object({
  sections: z.array(z.string()).catch([]),
});

export type DocsPick = z.infer<typeof docsPickSchema>;

export function describePick(pick: DocsPick): string {
  return pick.sections.length > 0 ? `docs ${pick.sections.join(', ')}` : 'docs none';
}

/** The router's prompt for choosing guide sections: every written article, with its sections. */
export function docsPickPrompt(articles: readonly DocsArticle[]): string {
  return [
    'You pick the sections of the Leaseting help guides that answer a question about using',
    'Leaseting, a property management app used in the Philippines.',
    '',
    'Reply as JSON: {"sections": ["<ref>", ...]}',
    '',
    `- Choose up to ${MAX_PICKED_SECTIONS} refs, copied exactly from the list below, most useful first.`,
    '- Choose the sections whose text would answer the question. A "##" section brings the',
    '  sections indented under it, so choose it when the whole topic is asked about.',
    '- A bare article path is its opening paragraph.',
    '- When no guide covers the question, reply {"sections": []}. Never choose a section only',
    '  because it shares a word with the question. An empty list is a good answer.',
    '- The question may be in Filipino or Taglish. Match it by meaning.',
    '',
    '## Guides',
    '',
    ...articles.flatMap(articleLines),
  ].join('\n');
}

function articleLines(article: DocsArticle): string[] {
  const category = article.category ? ` (${article.category})` : '';
  return [
    `### ${article.title}${category}`,
    article.summary,
    ...article.sections.map((section) => sectionLine(section)),
    '',
  ];
}

function sectionLine(section: DocsSection): string {
  if (section.level === 1) return `- ${section.ref}: opening paragraph`;
  const indent = section.level === 3 ? '  ' : '';
  return `${indent}- ${section.ref}: ${section.heading}`;
}

/**
 * The sections a pick names, in its order. Refs that name nothing are dropped,
 * so the router cannot add a source, and the total stays within `maxChars`.
 */
export function pickedSections(
  articles: readonly DocsArticle[],
  refs: readonly string[],
  maxChars = GUIDE_CONTEXT_MAX_CHARS,
): DocsSection[] {
  const byRef = new Map(articles.flatMap((article) => article.sections.map((section) => [section.ref, section])));
  const picked: DocsSection[] = [];
  const seen = new Set<string>();
  let budget = maxChars;

  for (const ref of refs.slice(0, MAX_PICKED_SECTIONS)) {
    const section = byRef.get(normalizeRef(ref));
    if (!section) continue;

    const parts = [section, ...section.children.map((child) => byRef.get(child))];
    for (const part of parts) {
      if (!part || !part.text || seen.has(part.ref) || budget <= 0) continue;
      seen.add(part.ref);
      const text = part.text.length > budget ? `${part.text.slice(0, budget).trimEnd()}…` : part.text;
      picked.push({ ...part, text });
      budget -= text.length;
    }
  }

  return picked;
}

/** A ref as the router may write it back: with the docs host, a `.md` suffix or spaces. */
function normalizeRef(ref: string): string {
  const [page, anchor] = ref.trim().split('#', 2);
  const path = pagePath(page);
  if (!path) return '';
  return anchor ? `${path}#${anchor.trim()}` : path;
}

import { z } from 'zod';

import { env } from '../../../core/config/env.config';
import type { DocsSection } from '../docs/docs-library.util';
import { type KitAppPage, findAppPage } from './kit-app-pages';

/**
 * What a reply cites, drawn as a chip after the sentence it supports: a page
 * on the web, like a guide section, opened in a new tab, or a page of the
 * Leaseting app, opened in place by the client's router.
 */
export type KitSource =
  | {
      kind: 'docs';
      title: string;
      /** The part of the source, like a guide's section heading. */
      section: string | null;
      url: string;
    }
  | {
      kind: 'app';
      title: string;
      section: string | null;
      /** An allowlisted route, relative to the staff app. */
      route: string;
    };

/** A source Kit may cite this turn, with what it may say from it. */
export interface CitableSource {
  source: KitSource;
  /** A guide section's text, given to Kit as context. */
  text?: string;
  /** When to cite a source that carries no text. */
  use?: string;
}

/** A reply as saved: its `[n]` markers point into `sources`, 1-based. */
export interface KitReply {
  content: string;
  sources: KitSource[];
}

/** Kit's maker. Its address reaches the user as a source, never as text in a reply. */
export const ICARUS_WEBSITE: CitableSource = {
  source: { kind: 'docs', title: 'Icarus.Automation', section: 'Website', url: 'https://icarusautomation.tech' },
  use: 'when you point the user to Icarus.Automation, the company that built and runs Kit, or to its support',
};

/**
 * Where tenants get Residence Care, as configured for the invite and receipt
 * emails. A fixed source, so Kit can point there even when the help site is down.
 */
export const RESIDENCE_CARE_APP: CitableSource = {
  source: { kind: 'docs', title: 'Residence Care', section: 'Download', url: env.RESIDENCE_CARE_DOWNLOAD_URL },
  use: 'when you tell the user where tenants download Residence Care, the tenant app',
};

const MARKER_GROUP = /((?:[ \t]*\[\^?\d{1,2}(?:\s*,\s*\^?\d{1,2})*\])+)([.!?](?!\d))?/g;
const MARKER_NUMBER = /\d{1,2}/g;
/** Markers once settled: `[n]` in a row, nothing else. */
const SETTLED_GROUP = /(?:\[\d{1,2}\])+/g;
/** A blank line: the end of a paragraph or a list. Kept in the split so it can be joined back. */
const BLOCK_BREAK = /(\n[ \t]*\n)/;
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\(((?:https?:\/\/|www\.|\/|#)[^)\s]*)\)/gi;
const BARE_URL = /\b(?:https?:\/\/|www\.)[^\s<>()[\]]+/gi;
const URL_TRAILING_PUNCTUATION = /[.,;:!?'"’”]+$/;
const FOOTNOTE_LINE = /^[ \t]*\[\^?\d{1,2}\]:[^\n]*(?:\n|$)/gm;
const SOURCE_LIST =
  /\n\s*\n\s*(?:\*\*)?(?:sources?|references?|mga\s+source)(?:\*\*)?(?:\s*:[^\n]*|[ \t]*(?=\n|$))(?:\n(?!\s*\n)[^\n]*)*\s*$/i;
/** What may lead a line that only names a source: a list marker, a number, bold. */
const LABEL_LINE_LEAD = /^\s*(?:[-*•]\s+|\d{1,2}[.)]\s+|\[\^?\d{1,2}\]:?\s*)?(?:\*\*)?/;
const LABEL_SEPARATOR = /\s*[›>»|/]\s*/g;

export interface CitableOptions {
  /**
   * Whether Kit may point to Icarus.Automation support this turn: when asked
   * who made Kit or how to reach support, or after repeated failed lookups.
   * Otherwise its website is not offered, so no reply ends on a support chip.
   */
  support: boolean;
}

/**
 * The sources of one turn, numbered from 1: the guide sections, the Icarus
 * website when support is on offer, the Residence Care download page, then
 * the app pages the asker may open. Canned replies that point to support cite
 * the website as [1], so it comes before the rest.
 */
export function citableSources(
  guide: readonly DocsSection[] = [],
  pages: readonly KitAppPage[] = [],
  options: CitableOptions = { support: true },
): CitableSource[] {
  return [
    ...guide.map(
      (section): CitableSource => ({
        source: { kind: 'docs', title: section.articleTitle, section: section.heading, url: section.url },
        text: section.text,
      }),
    ),
    ...(options.support ? [ICARUS_WEBSITE] : []),
    RESIDENCE_CARE_APP,
    ...pages.map(
      (page): CitableSource => ({
        source: { kind: 'app', title: page.title, section: null, route: page.route },
        use: page.use,
      }),
    ),
  ];
}

/**
 * Settles what a reply cites. Markers that name a listed source become
 * `[n]` into the reply's own sources, numbered in reading order, after the
 * sentence's full stop. Markers for anything else are dropped, so a reply can
 * never cite a source it was not given. Links and web addresses leave the
 * text: one to a listed source becomes its marker, any other is removed.
 * Within a paragraph or a list, a run of sentences citing the same sources
 * keeps one chip, after the last of them.
 */
export function citeReply(text: string, citable: readonly CitableSource[]): KitReply {
  const linked = withoutSourceLines(text.replace(SOURCE_LIST, '').replace(FOOTNOTE_LINE, ''), citable)
    .replace(MARKDOWN_LINK, (_match, label: string, url: string) => `${label}${markerFor(url, citable)}`)
    .replace(BARE_URL, (match) => {
      const url = match.replace(URL_TRAILING_PUNCTUATION, '');
      return `${markerFor(url, citable)}${match.slice(url.length)}`;
    })
    .replace(appPathPattern(citable), (_match, route: string) => markerFor(route, citable));
  const withPages = withAppPageMarkers(linked, citable);

  const settled = withPages.replace(MARKER_GROUP, (_match, group: string, stop: string | undefined) => {
    const picked = [...new Set((group.match(MARKER_NUMBER) ?? []).map(Number))].filter(
      (number) => number >= 1 && number <= citable.length,
    );
    return `${stop ?? ''}${picked.map((number) => `[${number}]`).join('')}`;
  });

  const order: number[] = [];
  const cited = settled
    .split(BLOCK_BREAK)
    .map(withoutRepeatedCitations)
    .join('')
    .replace(SETTLED_GROUP, (group) =>
      (group.match(MARKER_NUMBER) ?? [])
        .map(Number)
        .map((number) => {
          if (!order.includes(number)) order.push(number);
          return `[${order.indexOf(number) + 1}]`;
        })
        .join(''),
    );

  return {
    content: tidy(cited),
    sources: order.map((number) => citable[number - 1].source),
  };
}

/** A saved reply as the model reads it in history: its markers numbered another turn's sources. */
export function withoutCitations(content: string): string {
  return tidy(content.replace(MARKER_GROUP, (_match, _group: string, stop: string | undefined) => stop ?? ''));
}

const sourceSchema = z.union([
  z.object({
    kind: z.literal('app'),
    title: z.string().min(1),
    section: z.string().nullable().catch(null),
    route: z.string().refine((route) => findAppPage(route) !== null),
  }),
  // Sources saved before app pages carry no kind: every one of them was a web page.
  z.object({
    kind: z.literal('docs').default('docs'),
    title: z.string().min(1),
    section: z.string().nullable().catch(null),
    url: z.string().regex(/^https?:\/\//),
  }),
]);

/**
 * The sources saved with a message. Anything malformed, or an app route no
 * longer on the allowlist, reads as none, never as a broken link. All or
 * nothing, because a reply's markers count positions in this list.
 */
export function readSources(value: unknown): KitSource[] {
  const parsed = z.array(sourceSchema).safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** In one paragraph or list, a citation followed next by the very same one is dropped. */
function withoutRepeatedCitations(block: string): string {
  const groups = [...block.matchAll(SETTLED_GROUP)];
  const repeated = new Set(
    groups.filter((group, index) => groups[index + 1]?.[0] === group[0]).map((group) => group.index),
  );
  return block.replace(SETTLED_GROUP, (group: string, offset: number) => (repeated.has(offset) ? '' : group));
}

/**
 * Drops lines that only repeat a source's label, like "1. Icarus.Automation ›
 * Website": a list of sources written out despite the prompt. The chips are that list.
 */
function withoutSourceLines(text: string, citable: readonly CitableSource[]): string {
  const labels = new Set(citable.map(({ source }) => source).flatMap(sourceLabels));
  return text
    .split('\n')
    .filter((line) => !labels.has(comparableLabel(line.replace(LABEL_LINE_LEAD, ''))))
    .join('\n');
}

/**
 * How a source appears in the SOURCES list Kit reads. An app page's bare
 * title is not one: a line that is just "Bills" can be part of an answer.
 */
export function sourceLabel(source: KitSource): string {
  if (source.kind === 'app') return `App page › ${source.title}`;
  return source.section ? `${source.title} › ${source.section}` : source.title;
}

function sourceLabels(source: KitSource): string[] {
  const labels = [comparableLabel(sourceLabel(source))];
  if (source.kind === 'docs') labels.push(comparableLabel(source.title));
  return labels;
}

function comparableLabel(label: string): string {
  return label
    .replace(/\*\*/g, '')
    .replace(/:\s*(?:a leaseting guide section above|cite it .*)$/i, '')
    .replace(LABEL_SEPARATOR, ' › ')
    .replace(/[.\s]+$/, '')
    .trim()
    .toLowerCase();
}

/**
 * The marker for a link to a listed source: the exact section, or else the
 * first one on that page. An app page matches by its route.
 */
function markerFor(url: string, citable: readonly CitableSource[]): string {
  const wanted = comparable(url);
  const addresses = citable.map(({ source }) => comparable(source.kind === 'app' ? source.route : source.url));
  const exact = addresses.indexOf(wanted);
  const page = wanted.split('#')[0];
  const index = exact >= 0 ? exact : addresses.findIndex((address) => address.split('#')[0] === page);
  return index >= 0 ? `[${index + 1}]` : '';
}

/**
 * An app page's route written into the text, like "`/properties`": it
 * becomes the page's marker. Matches only routes this turn may cite.
 */
function appPathPattern(citable: readonly CitableSource[]): RegExp {
  const routes = citable.flatMap(({ source }) => (source.kind === 'app' ? [source.route] : []));
  if (routes.length === 0) return /(?!)/g;
  const alternatives = routes.map(escapeRegExp).join('|');
  return new RegExp(`\`?(?<![\\w/.])(${alternatives})(?![\\w/-])\`?`, 'g');
}

/** The markers right after a sentence's full stop. */
const MARKERS_AFTER = /^(?:[ \t]*\[\^?\d{1,2}(?:\s*,\s*\^?\d{1,2})*\])*/;

/** Words that send someone to a page, before its name: "Go to Properties", "sa **Bills**". */
const TO_PAGE = String.raw`(?:[Gg]o to|[Oo]pen|[Hh]ead (?:over )?to|[Vv]isit|[Nn]avigate to|[Cc]heck|[Ii]n|[Oo]n|[Ff]rom|[Uu]nder|sa|[Bb]uksan(?: ang)?)`;

/**
 * Cites the app page a sentence sends the user to, when the model named it
 * but did not cite it: "Open **Bills** and choose Utility run." gains Bills'
 * marker at the end of the sentence. Only pages this turn may cite, and only
 * their exact name after a word that points somewhere, so "bills are due"
 * never becomes a link.
 */
function withAppPageMarkers(text: string, citable: readonly CitableSource[]): string {
  const ends: { at: number; marker: string }[] = [];
  citable.forEach(({ source }, index) => {
    if (source.kind !== 'app') return;
    const named = new RegExp(String.raw`\b${TO_PAGE}\s+(?:the\s+)?[*\x60]{0,2}${escapeRegExp(source.title)}[*\x60]{0,2}(?![\w-])`, 'g');
    for (const match of text.matchAll(named)) {
      const end = sentenceEnd(text, match.index + match[0].length);
      const after = MARKERS_AFTER.exec(text.slice(end))?.[0] ?? '';
      const cited: string[] = (text.slice(match.index, end) + after).match(MARKER_GROUP) ?? [];
      if (cited.some((group) => (group.match(MARKER_NUMBER) ?? []).map(Number).includes(index + 1))) continue;
      // After any markers the model already put there, so its own sources keep their order.
      ends.push({ at: end + after.length, marker: `[${index + 1}]` });
    }
  });

  // From the back, so earlier positions stay put.
  return ends
    .sort((left, right) => right.at - left.at)
    .reduce((result, { at, marker }) => `${result.slice(0, at)}${marker}${result.slice(at)}`, text);
}

/** Just past the full stop that ends the sentence running on from `from`, or the end of its line. */
function sentenceEnd(text: string, from: number): number {
  const rest = text.slice(from);
  const stop = /[.!?](?=[\s[]|$)|\n/.exec(rest);
  if (!stop) return text.length;
  return from + stop.index + (stop[0] === '\n' ? 0 : 1);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

function comparable(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+(?=#|$)/, '');
}

/** Spacing left behind where a link or a marker was taken out. Indentation is kept. */
function tidy(text: string): string {
  return text
    .replace(/[ \t]\(\s*\)/g, '')
    .replace(/(\S)[ \t]+([,.;:!?])(?=\s|$)/g, '$1$2')
    .replace(/(\S)[ \t]{2,}/g, '$1 ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

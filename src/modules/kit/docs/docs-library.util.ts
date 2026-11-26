/**
 * Reads the Leaseting help site's files for agents: `/llms.txt` (every article
 * by category, one line each) and `<article>.md` (one article as Markdown, its
 * section headings carrying their ids, like `## How meter readings carry over [#readings]`).
 */

/** One article as `/llms.txt` lists it. */
export interface DocsEntry {
  title: string;
  summary: string;
  category: string;
  /** The page path on the docs site, like `/billing/utility-bills`. */
  path: string;
}

/** A part of an article Kit can answer from and cite. */
export interface DocsSection {
  /** `/billing/utility-bills#monthly-run`, or the article path alone for the text above its first heading. */
  ref: string;
  articleTitle: string;
  /** The heading, without its id. Null for the article's introduction. */
  heading: string | null;
  /** 2 or 3 for a `##` or `###` section, 1 for the introduction. */
  level: 1 | 2 | 3;
  text: string;
  /** The page on the docs site, at this section. */
  url: string;
  /** For a `##` section, the refs of the `###` sections under it. */
  children: string[];
}

export interface DocsArticle extends DocsEntry {
  sections: DocsSection[];
}

const CATEGORY_LINE = /^-\s+([^[\]:]+?):\s*(.*)$/;
const ARTICLE_LINE = /^\s+-\s+\[([^\]]+)\]\(([^)\s]+)\)(?::\s*(.*))?$/;
const SAFE_PATH = /^(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)+$/;
const MARKDOWN_SUFFIX = /\.md$/i;
const HEADING = /^(#{2,3})\s+(.+?)\s*$/;
const HEADING_ID = /\s*\[#([A-Za-z0-9_-]+)\]$/;
const FENCE = /^\s*(?:```|~~~)/;
const COMING_SOON = /^>\s*\*\*coming soon\.?\*\*\s*$/im;
const INLINE_LINK = /!?\[([^\]\n]*)\]\([^)\s]*\)/g;
const PLACEHOLDER_ORIGIN = 'https://docs.invalid';

/** Every article in `/llms.txt`, under its category. Lines that are not articles are skipped. */
export function parseLlmsIndex(text: string): DocsEntry[] {
  const entries = new Map<string, DocsEntry>();
  let category = '';

  for (const line of text.split(/\r?\n/)) {
    const article = ARTICLE_LINE.exec(line);
    if (article) {
      const path = pagePath(article[2]);
      if (path && !entries.has(path)) {
        entries.set(path, {
          title: article[1].trim(),
          summary: (article[3] ?? '').trim(),
          category,
          path,
        });
      }
      continue;
    }

    const heading = CATEGORY_LINE.exec(line);
    if (heading) category = heading[1].trim();
  }

  return [...entries.values()];
}

/**
 * The page path of an article link, whatever host it names: Kit only ever
 * reads the docs site it is configured with. Null for anything that is not a
 * plain article path.
 */
export function pagePath(link: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(link, PLACEHOLDER_ORIGIN).pathname;
  } catch {
    return null;
  }
  const path = pathname.replace(MARKDOWN_SUFFIX, '').replace(/\/+$/, '');
  return SAFE_PATH.test(path) ? path : null;
}

/** An article's address on the docs site, optionally at one of its sections. */
export function docsUrl(baseUrl: string, path: string, anchor?: string | null): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${path}${anchor ? `#${anchor}` : ''}`;
}

/** A page that says it is not written yet, with the "Coming soon" callout the docs put on it. */
export function isComingSoon(markdown: string): boolean {
  return COMING_SOON.test(markdown);
}

/**
 * Splits an article's Markdown into the sections Kit can cite. Returns null
 * for a "Coming soon" page, which is not a source.
 */
export function parseArticle(entry: DocsEntry, markdown: string, baseUrl: string): DocsArticle | null {
  const body = stripHeader(markdown);
  if (isComingSoon(body)) return null;

  const sections: DocsSection[] = [];
  let current = introSection(entry, baseUrl);
  let lines: string[] = [];
  let parent: DocsSection | null = null;
  let fenced = false;

  const close = (): void => {
    current.text = cleanText(lines.join('\n'));
    lines = [];
    if (current.text || current.level > 1) sections.push(current);
  };

  for (const line of body.split(/\r?\n/)) {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (!heading) {
      lines.push(line);
      continue;
    }

    close();
    const level = heading[1].length === 2 ? 2 : 3;
    const { title, anchor } = splitHeading(heading[2]);
    current = {
      ref: `${entry.path}#${anchor}`,
      articleTitle: entry.title,
      heading: title,
      level,
      text: '',
      url: docsUrl(baseUrl, entry.path, anchor),
      children: [],
    };
    if (level === 2) parent = current;
    else parent?.children.push(current.ref);
  }
  close();

  return { ...entry, sections };
}

function introSection(entry: DocsEntry, baseUrl: string): DocsSection {
  return {
    ref: entry.path,
    articleTitle: entry.title,
    heading: null,
    level: 1,
    text: '',
    url: docsUrl(baseUrl, entry.path),
    children: [],
  };
}

/**
 * Drops what the site adds above every article: its `# Title`, the `URL:`
 * line and the description quote. The body starts after them.
 */
function stripHeader(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  let index = 0;
  const skipBlank = (): void => {
    while (index < lines.length && lines[index].trim() === '') index += 1;
  };

  skipBlank();
  if (lines[index]?.startsWith('# ')) index += 1;
  skipBlank();
  if (/^URL:\s/.test(lines[index] ?? '')) index += 1;
  skipBlank();
  if (lines[index]?.startsWith('>')) {
    while (index < lines.length && lines[index].startsWith('>')) index += 1;
  }
  return lines.slice(index).join('\n');
}

function splitHeading(raw: string): { title: string; anchor: string } {
  const id = HEADING_ID.exec(raw);
  const title = (id ? raw.slice(0, id.index) : raw).trim();
  return { title, anchor: id ? id[1] : slugify(title) };
}

/** The id the docs site gives a heading that has none of its own. */
function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/** Links inside a section point at the docs site, so Kit gets their words only. */
function cleanText(text: string): string {
  return text
    .replace(INLINE_LINK, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

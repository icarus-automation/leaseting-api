import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { AiService } from '../../../core/ai/ai.service';
import type { ChatMessage } from '../../../core/ai/ai.types';
import { env } from '../../../core/config/env.config';
import { type DocsArticle, type DocsSection, docsUrl, parseArticle, parseLlmsIndex } from './docs-library.util';
import { describePick, docsPickPrompt, docsPickSchema, pickedSections } from './docs-pick';

/** How often a loaded copy of the docs is read again. */
export const DOCS_REFRESH_MS = 10 * 60_000;
/** How often staleness is checked, and how soon docs that never loaded are tried again. */
const DOCS_CHECK_MS = 60_000;
const FETCH_TIMEOUT_MS = 5_000;
const FETCH_CONCURRENCY = 4;
const INDEX_PATH = '/llms.txt';

/** Picking guide sections may think first: no output cap, and time for it. */
const PICK_TIMEOUT_MS = 60_000;
/** Enough of the conversation to read a follow-up like "and for water?". */
const PICK_HISTORY = 4;

export interface DocsQuestion {
  organizationId: string;
  question: string;
  history: ChatMessage[];
}

/**
 * The Leaseting help site, held in memory. Kit reads `/llms.txt` and every
 * article's Markdown, drops "Coming soon" pages, and reads them again every
 * ten minutes. When the site cannot be reached, the last good copy stays; with
 * none, Kit answers without guides. Nothing here throws into a chat.
 */
@Injectable()
export class KitDocsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(KitDocsService.name);
  private readonly baseUrl = env.DOCS_BASE_URL;
  private articles: DocsArticle[] = [];
  private loadedAt = 0;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly ai: AiService) {}

  onApplicationBootstrap(): void {
    if (env.NODE_ENV !== 'test') void this.refresh();
  }

  @Interval(DOCS_CHECK_MS)
  refreshWhenStale(): void {
    if (this.loadedAt > 0 && Date.now() - this.loadedAt < DOCS_REFRESH_MS) return;
    void this.refresh();
  }

  /** The written guides Kit can answer from right now. */
  guides(): readonly DocsArticle[] {
    return this.articles;
  }

  /** Reads the docs site again. Concurrent calls share one read. */
  refresh(): Promise<void> {
    this.refreshing ??= this.load().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /**
   * The guide sections that answer a question about using Leaseting. Empty when
   * no guide covers it, the docs could not be read, or the router is down.
   */
  async sectionsFor(request: DocsQuestion): Promise<DocsSection[]> {
    const articles = this.articles;
    if (articles.length === 0) return [];

    const pick = await this.ai.optionalObject({
      role: 'router',
      organizationId: request.organizationId,
      system: docsPickPrompt(articles),
      messages: [...request.history.slice(-PICK_HISTORY), { role: 'user', content: request.question }],
      schema: docsPickSchema,
      timeoutMs: PICK_TIMEOUT_MS,
      temperature: 0,
      describe: describePick,
    });
    return pick ? pickedSections(articles, pick.sections) : [];
  }

  private async load(): Promise<void> {
    const index = await this.fetchText(INDEX_PATH);
    const entries = index === null ? [] : parseLlmsIndex(index);
    if (entries.length === 0) {
      this.logger.warn(
        `Docs index at ${docsUrl(this.baseUrl, INDEX_PATH)} could not be read; ` +
          `Kit keeps ${this.articles.length} cached guide(s).`,
      );
      return;
    }

    const previous = new Map(this.articles.map((article) => [article.path, article]));
    const loaded: (DocsArticle | null)[] = [];
    for (let start = 0; start < entries.length; start += FETCH_CONCURRENCY) {
      const batch = entries.slice(start, start + FETCH_CONCURRENCY);
      loaded.push(
        ...(await Promise.all(
          batch.map(async (entry) => {
            const markdown = await this.fetchText(`${entry.path}.md`);
            if (markdown === null) return previous.get(entry.path) ?? null;
            return parseArticle(entry, markdown, this.baseUrl);
          }),
        )),
      );
    }

    this.articles = loaded.filter((article) => article !== null);
    this.loadedAt = Date.now();
    this.logger.log(
      `Docs loaded: ${this.articles.length} guide(s) of ${entries.length} listed at ${this.baseUrl}.`,
    );
  }

  private async fetchText(path: string): Promise<string | null> {
    const url = docsUrl(this.baseUrl, path);
    try {
      const response = await fetch(url, {
        headers: { Accept: 'text/markdown, text/plain;q=0.9' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`Docs ${url} answered ${response.status}.`);
        return null;
      }
      return await response.text();
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      this.logger.warn(`Docs ${url} could not be fetched: ${reason}`);
      return null;
    }
  }
}

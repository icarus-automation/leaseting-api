import type { EvalClient, Page } from './kit-eval.http';
import type { CaseResult, ChatCase, KitReply, SearchCase, Truth } from './kit-eval.types';

/** A turn that looks things up over several thinking steps; the API's own limit is 180s. */
const CHAT_TIMEOUT_MS = 240_000;
const DOCUMENT_TIMEOUT_MS = 180_000;
const DOCUMENT_POLL_MS = 2_000;
const DETAIL_CHARS = 400;

interface Message {
  content: string;
  sources: KitReply['sources'];
  entities: KitReply['entities'];
  document?: { id: string; status: string } | null;
}

interface Conversation {
  id: string;
  messages: Message[];
}

/** The `done` event of a streamed turn: the new conversation when it started one, else the first reply. */
interface TurnDone {
  conversation?: Conversation;
  message?: Message;
}

/** Runs `work` over `items`, `concurrency` at a time, keeping their order. */
export async function inBatches<T, R>(items: readonly T[], concurrency: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += concurrency) {
    results.push(...(await Promise.all(items.slice(index, index + concurrency).map(work))));
  }
  return results;
}

/** One conversation: every turn in order, graded on the last reply. A file turn waits for its document. */
export async function runChatCase(client: EvalClient, testCase: ChatCase, truth: Truth): Promise<CaseResult> {
  const result = (problems: string[], ms: number, detail: string): CaseResult => ({
    id: testCase.id,
    group: testCase.group,
    pass: problems.length === 0,
    problems,
    ms,
    detail: detail.slice(0, DETAIL_CHARS),
  });

  try {
    const turns = testCase.turns(truth);
    let conversationId = '';
    let last: Message | undefined;
    let ms = 0;
    for (const [index, content] of turns.entries()) {
      const startedAt = Date.now();
      if (index === 0) {
        const { conversation } = await client.stream<TurnDone>('/kit/conversations/stream', { content }, CHAT_TIMEOUT_MS);
        if (!conversation) throw new Error('the started stream carried no conversation');
        conversationId = conversation.id;
        last = conversation.messages.at(-1);
      } else {
        const path = `/kit/conversations/${conversationId}/messages/stream`;
        ({ message: last } = await client.stream<TurnDone>(path, { content }, CHAT_TIMEOUT_MS));
      }
      ms = Date.now() - startedAt;
      if (last?.document) last.document = await settleDocument(client, last.document.id);
      ms = Date.now() - startedAt;
    }
    if (!last) return result(['no reply'], ms, '');

    const reply: KitReply = {
      content: last.content,
      sources: last.sources ?? [],
      entities: last.entities ?? [],
      document: last.document ?? null,
      ms,
    };
    const chips = reply.entities.length > 0 ? ` [chips: ${reply.entities.map((entity) => entity.label).join('; ')}]` : '';
    const sources = reply.sources.length > 0 ? ` [sources: ${reply.sources.map((source) => source.url ?? source.route).join(' ')}]` : '';
    return result(testCase.check(reply, truth), ms, `${reply.content.replace(/\s+/g, ' ')}${chips}${sources}`);
  } catch (error) {
    return result([`errored: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`], 0, '');
  }
}

async function settleDocument(client: EvalClient, id: string): Promise<{ id: string; status: string }> {
  const deadline = Date.now() + DOCUMENT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { document } = await client.get<{ document: { id: string; status: string } }>(`/kit/documents/${id}`);
    if (document.status !== 'PENDING') return document;
    await new Promise((resolve) => setTimeout(resolve, DOCUMENT_POLL_MS));
  }
  return { id, status: 'TIMED_OUT' };
}

interface GridQueryResult {
  filters: Record<string, unknown>;
  source: string;
}

interface AuditRow {
  action: string;
}

/**
 * One Intelligent Search query: the filters it parses to, and for audit
 * queries whether the Audit log then shows the entry. A `keyword` case types
 * the words into the Audit log's own search box instead.
 */
export async function runSearchCase(client: EvalClient, testCase: SearchCase): Promise<CaseResult> {
  const startedAt = Date.now();
  const result = (problems: string[], detail: string): CaseResult => ({
    id: testCase.id,
    group: 'search',
    pass: problems.length === 0,
    problems,
    ms: Date.now() - startedAt,
    detail,
  });

  try {
    if (testCase.keyword) {
      const page = await client.get<Page<AuditRow>>('/audit-events', { q: testCase.text, limit: 50 });
      return result(findsProblems(page, testCase.findsAction), `q=${testCase.text}: ${page.meta.total} entries`);
    }

    const parsed = await client.post<GridQueryResult>('/kit/grid-query', { grid: testCase.grid, text: testCase.text });
    const ms = Date.now() - startedAt;
    const problems = Object.entries(testCase.filters)
      .filter(([key, expected]) => !looselyEqual(parsed.filters[key], expected))
      .map(([key, expected]) => `${key} is ${JSON.stringify(parsed.filters[key] ?? null)}, expected ${JSON.stringify(expected)}`);
    if (testCase.findsAction) {
      const page = await client.get<Page<AuditRow>>('/audit-events', { ...asQuery(parsed.filters), limit: 50 });
      problems.push(...findsProblems(page, testCase.findsAction));
    }
    return { ...result(problems, `${parsed.source}: ${JSON.stringify(parsed.filters)}`), ms };
  } catch (error) {
    return result([`errored: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`], '');
  }
}

function findsProblems(page: Page<AuditRow>, action: string | undefined): string[] {
  if (!action) return [];
  return page.data.some((row) => row.action === action) ? [] : [`the Audit log shows no ${action} entry`];
}

/** Case and spacing ignored for words, a string number read as a number. */
function looselyEqual(actual: unknown, expected: string | number | boolean): boolean {
  if (actual === undefined || actual === null) return false;
  if (typeof expected === 'number') return Number(actual) === expected;
  if (typeof expected === 'boolean') return actual === expected || actual === String(expected);
  return typeof actual === 'string' && actual.trim().toLowerCase() === expected.trim().toLowerCase();
}

function asQuery(filters: Record<string, unknown>): Record<string, string | number | boolean> {
  return Object.fromEntries(
    Object.entries(filters).filter(
      (entry): entry is [string, string | number | boolean] => ['string', 'number', 'boolean'].includes(typeof entry[1]),
    ),
  );
}

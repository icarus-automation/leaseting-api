/** The Origin the eval's API trusts, so Better Auth accepts sign-ins from node and bun alike. */
export const EVAL_ORIGIN = 'http://localhost:4210';

const DEFAULT_TIMEOUT_MS = 30_000;

type Query = Record<string, string | number | boolean | undefined>;

/** One server-sent event: its `event:` name and its parsed `data:` line. */
interface SseEvent {
  event: string;
  data: unknown;
}

/** A signed-in caller of the API under test. JSON replies are unwrapped from `{ statusCode, message, data }`. */
export class EvalClient {
  private constructor(
    readonly baseUrl: string,
    private readonly token: string,
  ) {}

  static async signIn(baseUrl: string, email: string, password: string): Promise<EvalClient> {
    const response = await fetch(`${baseUrl}/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: EVAL_ORIGIN },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    const token = response.headers.get('set-auth-token');
    if (!response.ok || !token) {
      throw new Error(`Sign-in as ${email} failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
    }
    return new EvalClient(baseUrl, token);
  }

  get<T>(path: string, query: Query = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    const search = new URLSearchParams(
      Object.entries(query)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, String(value)]),
    );
    const suffix = search.size > 0 ? `?${search}` : '';
    return this.request<T>('GET', `${path}${suffix}`, undefined, timeoutMs);
  }

  post<T>(path: string, body: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    return this.request<T>('POST', path, body, timeoutMs);
  }

  /**
   * POSTs to a server-sent events route, as the web client does, and returns the data of
   * its `done` event once the stream ends. An `error` event, or no `done`, throws.
   */
  async stream<T>(path: string, body: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    const response = await this.send('POST', path, body, timeoutMs);
    const text = await response.text();
    if (!response.ok) throw new Error(`POST ${path} failed (${response.status}): ${text.slice(0, 300)}`);
    const events = parseSse(text);
    const failure = events.find((event) => event.event === 'error');
    if (failure) throw new Error(`POST ${path} streamed an error: ${JSON.stringify(failure.data).slice(0, 300)}`);
    const done = events.find((event) => event.event === 'done');
    if (!done) throw new Error(`POST ${path} ended without a done event`);
    return done.data as T;
  }

  private async request<T>(method: string, path: string, body: unknown, timeoutMs: number): Promise<T> {
    const response = await this.send(method, path, body, timeoutMs);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${text.slice(0, 300)}`);
    return unwrap(text ? JSON.parse(text) : null) as T;
  }

  private send(method: string, path: string, body: unknown, timeoutMs: number): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Origin: EVAL_ORIGIN,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
}

const SSE_EVENT = 'event: ';
const SSE_DATA = 'data: ';

/** A finished stream's events, in order. The API writes each as `event: name`, then one `data: json` line. */
function parseSse(text: string): SseEvent[] {
  return text.split('\n\n').flatMap((block) => {
    const lines = block.split('\n');
    const event = lines.find((line) => line.startsWith(SSE_EVENT))?.slice(SSE_EVENT.length);
    const data = lines.find((line) => line.startsWith(SSE_DATA))?.slice(SSE_DATA.length);
    return event && data ? [{ event, data: JSON.parse(data) as unknown }] : [];
  });
}

/** A paginated list as the API returns it. */
export interface Page<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; lastPage: number };
}

const PAGE_LIMIT = 50;

/** Every row of a paginated list, page by page. */
export async function allPages<T>(client: EvalClient, path: string, query: Query): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page += 1) {
    const result = await client.get<Page<T>>(path, { ...query, page, limit: PAGE_LIMIT });
    rows.push(...result.data);
    if (page >= result.meta.lastPage) return rows;
  }
}

/** A person's name as the app's screens show it. */
export function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`.replace(/\s+/g, ' ').trim();
}

function unwrap(body: unknown): unknown {
  if (body && typeof body === 'object' && 'statusCode' in body && 'data' in body) {
    const { data, meta } = body as { data: unknown; meta?: unknown };
    return meta === undefined ? data : { data, meta };
  }
  return body;
}

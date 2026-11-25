/**
 * A tenant picked from the Kit mention list travels inside the message text as
 * `@[Maria Santos](resident:<uuid>)`. The token is the record of what the user
 * picked: the server checks every id against the asker's scope, Kit reads
 * records by the id and never by the name, and the client draws a chip from it
 * when the conversation reloads.
 */
const MENTION_PATTERN =
  /@\[([^[\]\r\n]{1,120})\]\(resident:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

const NAME_MAX = 120;
const FALLBACK_NAME = 'Tenant';

export interface ResidentMentionToken {
  name: string;
  residentId: string;
}

export function readMentionTokens(content: string): ResidentMentionToken[] {
  return [...content.matchAll(MENTION_PATTERN)].map((match) => ({
    name: match[1],
    residentId: match[2].toLowerCase(),
  }));
}

/** Each mentioned id once, in the order they first appear. */
export function mentionedResidentIds(content: string): string[] {
  return [...new Set(readMentionTokens(content).map((token) => token.residentId))];
}

export function writeMention(name: string, residentId: string): string {
  return `@[${mentionName(name)}](resident:${residentId.toLowerCase()})`;
}

/** The message as the user reads it: every token becomes the plain name. */
export function mentionsAsText(content: string): string {
  return content.replace(MENTION_PATTERN, (_token, name: string) => name);
}

/**
 * Rewrites each token with `nameOf(id)`, so a stored message always carries the
 * name on record, whatever the request said. Tokens it has no name for stay as
 * they are.
 */
export function rewriteMentions(content: string, nameOf: (residentId: string) => string | undefined): string {
  return content.replace(MENTION_PATTERN, (token, _name: string, id: string) => {
    const name = nameOf(id.toLowerCase());
    return name === undefined ? token : writeMention(name, id);
  });
}

/**
 * Keeps the token for `residentId` and turns every other one into its plain
 * name. One file of a per-tenant split stays tied to its tenant this way, so
 * refining it later still reads that tenant by id.
 */
export function keepOnlyMention(content: string, residentId: string): string {
  const kept = residentId.toLowerCase();
  return content.replace(MENTION_PATTERN, (token, name: string, id: string) =>
    id.toLowerCase() === kept ? token : name,
  );
}

function mentionName(name: string): string {
  const cleaned = name.replace(/[[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
  return cleaned || FALLBACK_NAME;
}

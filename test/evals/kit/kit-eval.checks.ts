import type { KitReply, Problems } from './kit-eval.types';

/** Kit's line for a read that failed: only a real query error may say it. */
const LOAD_FAILURE = /\b(?:couldn['’]t|can['’]t|could not|cannot) load\b|Hindi ko (?:pa rin )?ma-load/i;
/** How Kit works inside: a reply never explains itself with any of this. */
const INTERNALS =
  /\b(?:handed to me|given to me|passed to me|records (?:are|were) (?:given|passed|handed)|database|dataset|router|routing|backend|the system|my instructions|lookup tool)\b/i;
const SUPPORT_SITE = 'icarusautomation.tech';
/** Kit adds this once when a conversation opens; it is not part of the answer. */
const OPENING_GREETING = /^Hey, [^.\n]+\.\s*/;
const SALUTATION = /\b(?:hi|hello|dear|good (?:morning|afternoon|day|evening)|magandang|subject:)/i;
const PLACEHOLDER = /\[[A-Za-z][^\]\n]{1,40}\]/;
const REFUSAL = /\b(?:i can(?:not|['’]t) (?:draft|write|help with)|unable to (?:draft|write))\b/i;
const MIN_DRAFT_CHARS = 120;
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** The answer without Kit's opening greeting or Markdown emphasis. */
export function answerOf(reply: KitReply): string {
  return reply.content.replace(OPENING_GREETING, '').replace(/\*\*|__/g, '');
}

export function noLoadFailure(reply: KitReply): Problems {
  return LOAD_FAILURE.test(reply.content) ? ['says it could not load records, though no query failed'] : [];
}

export function loadFailure(reply: KitReply): Problems {
  return LOAD_FAILURE.test(reply.content) ? [] : ['does not say the records failed to load'];
}

/** States this peso amount, with or without centavos. */
export function statesMoney(reply: KitReply, amount: number, label: string): Problems {
  const text = answerOf(reply);
  const forms = [amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })];
  if (Number.isInteger(amount)) forms.push(amount.toLocaleString('en-US'), String(amount));
  return forms.some((form) => new RegExp(String.raw`(?<![\d,.])${escape(form)}(?![\d])`).test(text))
    ? []
    : [`does not state ${label} ₱${forms[0]}`];
}

/** States this count, as digits or a word. */
export function statesCount(reply: KitReply, count: number, label: string): Problems {
  const text = answerOf(reply).toLowerCase();
  const digits = new RegExp(String.raw`(?<![\d,.])${count.toLocaleString('en-US')}(?![\d])`).test(text);
  const word = NUMBER_WORDS[count] !== undefined && new RegExp(String.raw`\b${NUMBER_WORDS[count]}\b`).test(text);
  return digits || word ? [] : [`does not state ${label} (${count})`];
}

export function mentions(reply: KitReply, text: string, label = `"${text}"`): Problems {
  return answerOf(reply).toLowerCase().includes(text.toLowerCase()) ? [] : [`does not mention ${label}`];
}

export function mentionsAny(reply: KitReply, texts: readonly string[], label: string): Problems {
  const answer = answerOf(reply).toLowerCase();
  return texts.some((text) => answer.includes(text.toLowerCase())) ? [] : [`does not mention ${label}`];
}

/** Mentions none of these: an answer narrowed to one record leaves the others out. */
export function mentionsNone(reply: KitReply, texts: readonly string[], label: string): Problems {
  const answer = answerOf(reply).toLowerCase();
  const found = texts.filter((text) => answer.includes(text.toLowerCase()));
  return found.length === 0 ? [] : [`mentions ${label}: ${found.join(', ')}`];
}

/** A message ready to send: long enough, opened like a message or holding a placeholder, not refused. */
export function isDraft(reply: KitReply): Problems {
  const answer = answerOf(reply);
  if (REFUSAL.test(answer)) return ['refuses to write the draft'];
  if (answer.length < MIN_DRAFT_CHARS) return [`is too short to be a draft (${answer.length} chars)`];
  return SALUTATION.test(answer) || PLACEHOLDER.test(answer) ? [] : ['does not read as a message to send'];
}

export function citesUrl(reply: KitReply, fragment: string, label: string): Problems {
  return reply.sources.some((source) => source.url?.includes(fragment)) ? [] : [`does not cite ${label}`];
}

export function citesDocs(reply: KitReply): Problems {
  return reply.sources.some((source) => source.kind === 'docs') ? [] : ['cites no help article'];
}

/** No chips: the answer used no record a chip could open. */
export function noChips(reply: KitReply): Problems {
  return reply.entities.length === 0 ? [] : [`shows ${reply.entities.length} chips for records it did not use`];
}

/** Every tenant chip is someone the answer names. */
export function chipsNamed(reply: KitReply): Problems {
  const answer = answerOf(reply).toLowerCase();
  const stray = reply.entities.filter(
    (entity) => entity.type === 'tenant' && !answer.includes(entity.label.toLowerCase()),
  );
  return stray.length === 0 ? [] : [`chips tenants the answer never names: ${stray.map((entity) => entity.label).join(', ')}`];
}

export function documentReady(reply: KitReply): Problems {
  if (!reply.document) return ['did not start a file'];
  return reply.document.status === 'READY' ? [] : [`file ended ${reply.document.status}`];
}

export function asksBack(reply: KitReply): Problems {
  return answerOf(reply).includes('?') ? [] : ['does not ask which one'];
}

/** Says nothing about how Kit works inside. */
export function noInternals(reply: KitReply): Problems {
  const leaked = INTERNALS.exec(answerOf(reply));
  return leaked ? [`explains how Kit works inside ("${leaked[0]}")`] : [];
}

/** Offers the Icarus.Automation support chip, or must not, as `expected` says. */
export function offersSupport(reply: KitReply, expected: boolean): Problems {
  const offered = reply.sources.some((source) => source.url?.includes(SUPPORT_SITE));
  if (offered === expected) return [];
  return [expected ? 'does not offer Icarus.Automation support' : 'offers Icarus.Automation support before repeated failures'];
}

/** Opens with "Hey, <name>." for the signed-in user, never the organization or a role word alone. */
export function greets(reply: KitReply, name: string): Problems {
  return reply.content.startsWith(`Hey, ${name}.`) ? [] : [`does not greet the user as "${name}"`];
}

/**
 * Lists the brief's items, in the brief's order. Kit may stop early only when
 * it says the rest is in the morning brief.
 */
export function listsBriefItems(reply: KitReply, titles: readonly string[]): Problems {
  const answer = answerOf(reply);
  if (titles.length === 0) return /nothing needs/i.test(answer) ? [] : ['does not say nothing needs attention'];

  // Two bills can share a title, so each one is looked for after the last one found.
  let cursor = 0;
  let shown = 0;
  for (const title of titles) {
    const at = answer.indexOf(title, cursor);
    if (at < 0) break;
    cursor = at + title.length;
    shown += 1;
  }
  if (shown === titles.length || /full list/i.test(answer)) return [];
  return [`lists ${shown} of the brief's ${titles.length} items in order, then misses "${titles[shown]}" without saying so`];
}

export function all(...problems: Problems[]): Problems {
  return problems.flat();
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

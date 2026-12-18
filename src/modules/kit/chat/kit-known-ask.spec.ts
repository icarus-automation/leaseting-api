import type { DatasetResult, KitDataset } from '../data/dataset.types';
import {
  attentionReply,
  knownStaticReply,
  openingGreeting,
  replyLanguage,
  unavailableReply,
} from './kit-known-ask';
import { ICARUS_WEBSITE, citableSources, citeReply } from './kit-citation.util';

function result(id: string, rows: DatasetResult['rows']): DatasetResult {
  return {
    dataset: { id, title: id } as KitDataset,
    rows,
    truncated: false,
    applied: [],
  };
}

describe('fixed replies', () => {
  it('keeps the identity and model vendor-safe without calling a model', () => {
    const identity = knownStaticReply('Who created you?') ?? '';
    expect(identity).toContain('Icarus.Automation');
    // Support is reached through the website source; no placeholder reaches the user.
    expect(identity).toContain('support');
    expect(identity).not.toMatch(/<[A-Z_]+>/);
    // The website is a source, never a raw address in the text.
    expect(identity).not.toMatch(/https?:\/\/|icarusautomation\.tech/);
    expect(citeReply(identity, citableSources()).sources).toEqual([ICARUS_WEBSITE.source]);

    const model = knownStaticReply('What AI model are you?') ?? '';
    expect(model).toContain('built and managed by Icarus.Automation');
    expect(model).not.toMatch(/OpenAI|DeepSeek|Anthropic|Gemini|GPT/i);
    expect(model).not.toMatch(/<[A-Z_]+>/);
    expect(citeReply(model, citableSources()).sources).toEqual([ICARUS_WEBSITE.source]);
    expect(knownStaticReply('Sino ang gumawa sa iyo?')).not.toMatch(/<[A-Z_]+>|https?:/);
    expect(knownStaticReply('Who are you?')).toContain("I'm Kit");
  });

  it.each([
    'What is its remaining balance?',
    'Who is the tenant of 101?',
    'Who are you charging late fees this month?',
    'Which model of aircon is in unit 4B?',
    'Sino ang tenant sa unit 204?',
    'Who has unpaid bills at Sunrise Residences?',
  ])('leaves %p to Kit and its lookups', (question) => {
    expect(knownStaticReply(question)).toBeNull();
  });

  it('greets with the first name only', () => {
    expect(openingGreeting('Ace Gabriel Pasiliao')).toBe('Hey, Ace.\n\n');
  });

  it('answers Taglish in Taglish and never guesses when records are unavailable', () => {
    expect(replyLanguage('Sino ang nagbabayad on time?')).toBe('taglish');
    expect(replyLanguage('Who pays on time?')).toBe('english');
    expect(unavailableReply('taglish')).toBe(
      'Hindi ko ma-load ang records mo ngayon, kaya hindi ako manghuhula ng pangalan o amount. Subukan mo ulit sa loob ng isang minuto.',
    );
  });
});

describe('failed lookups', () => {
  const INTERNALS = /\b(?:handed|given to me|database|system|router|routing|dataset|query|backend|server)\b/i;

  it('says plainly what failed and gives one next step, without support, the first time', () => {
    const reply = unavailableReply('english', { failures: 1, dataset: 'Unpaid Bills' });
    expect(reply).toBe("I couldn't load your unpaid bills just now, so I won't guess at names or amounts. Try asking again in a minute.");
    expect(reply).not.toMatch(/Icarus|support|\[\d\]/);
    expect(reply).not.toMatch(INTERNALS);
  });

  it("names today's list when the attention lookup fails", () => {
    expect(unavailableReply('english', { failures: 1, dataset: 'Needs Attention Today' })).toContain(
      "I couldn't load today's list just now",
    );
  });

  it('points to Icarus.Automation support from the second failure on, cited as its website', () => {
    const reply = unavailableReply('english', { failures: 2 });
    expect(reply).toBe(
      "I still can't load your records, so I won't guess at names or amounts. If this keeps happening, Icarus.Automation support can sort it out.[1]",
    );
    expect(citeReply(reply, citableSources([], [], { support: true })).sources).toEqual([ICARUS_WEBSITE.source]);
    expect(unavailableReply('taglish', { failures: 3 })).toContain('Hindi ko pa rin ma-load');
  });

  it('offers no Icarus.Automation source unless support is on offer', () => {
    const sources = citableSources([], [], { support: false }).map((entry) => entry.source);
    expect(sources).not.toContainEqual(ICARUS_WEBSITE.source);
    expect(citeReply('Ask support.[1]', citableSources([], [], { support: false })).sources).not.toContainEqual(
      ICARUS_WEBSITE.source,
    );
  });
});

describe("today's attention list", () => {
  const row = (propertyName: string, kind: string, item: string, why: string) => ({ propertyName, kind, item, why });

  it('lists the items in brief order, numbered, with the overflow and the clear properties', () => {
    const reply = attentionReply(
      result('attention', [
        row('Brickstone Residences', 'Overdue bill', 'Rent · Unit 4B · Maria Santos', '₱18,000 is 12 days past due.'),
        row('Brickstone Residences', 'Work order', 'Leaking faucet · Unit 2A', 'The tenant reopened it after it was marked fixed.'),
        row('Brickstone Residences', 'More', '3 more overdue bills', ''),
        row('Lakeview Residences', '', '', 'Nothing needs attention today.'),
      ]),
      'english',
    );

    expect(reply).toBe(
      [
        "Here's what needs attention today, the same list as the morning brief on the Dashboard:",
        '',
        '**Brickstone Residences**',
        '1. **Rent · Unit 4B · Maria Santos:** ₱18,000 is 12 days past due.',
        '2. **Leaking faucet · Unit 2A:** The tenant reopened it after it was marked fixed.',
        'Plus 3 more overdue bills.',
        '',
        '**Lakeview Residences**',
        'Nothing needs attention today.',
      ].join('\n'),
    );
  });

  it('says when the list was cut at the chat row limit, instead of passing it off as complete', () => {
    const cut = {
      ...result('attention', [row('Brickstone Residences', 'Overdue bill', 'Rent · Unit 4B', '₱18,000 is 12 days past due.')]),
      truncated: true,
    };
    expect(attentionReply(cut, 'english')).toMatch(
      /open the morning brief on the Dashboard for the full list\.$/,
    );
  });

  it('says plainly when nothing needs attention anywhere', () => {
    const reply = attentionReply(
      result('attention', [row('Brickstone Residences', '', '', 'Nothing needs attention today.')]),
      'english',
    );
    expect(reply).toBe('Nothing needs your attention today across your properties.');
  });
});

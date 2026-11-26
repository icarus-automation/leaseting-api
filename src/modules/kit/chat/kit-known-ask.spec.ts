import type { ChatMessage } from '../../../core/ai/ai.types';
import type { DatasetResult, KitDataset } from '../data/dataset.types';
import {
  knownDataAsk,
  knownStaticReply,
  openingGreeting,
  renderKnownDataReply,
  unavailableReply,
} from './kit-known-ask';
import { ICARUS_WEBSITE, citableSources, citeReply } from './kit-citation.util';

const NO_HISTORY: ChatMessage[] = [];

function planFor(question: string) {
  return knownDataAsk(question, NO_HISTORY)?.plan;
}

function result(id: string, rows: DatasetResult['rows']): DatasetResult {
  return {
    dataset: { id, title: id } as KitDataset,
    rows,
    truncated: false,
    applied: [],
  };
}

describe('known Ask Kit questions', () => {
  it.each([
    ['Who has due or overdue bills?', 'unpaid_bills', { minDaysOverdue: 0 }],
    ['Who pays on time?', 'on_time_payers', {}],
    ['Which tenants pay on time?', 'on_time_payers', {}],
    ['Which units walang tenant?', 'units', { scope: 'active', occupancy: 'vacant' }],
    ['What is the balance for tenant Maria Santos?', 'resident_account', { search: 'Maria Santos' }],
    ['What is our total outstanding balance?', 'outstanding_balance', {}],
    ["What is Maria Santos's balance and payment history?", 'resident_account', { search: 'Maria Santos' }],
    ['Which leases expire in the next 30 days?', 'leases', { status: 'active', withinDays: 30 }],
    ['Which units are vacant?', 'units', { scope: 'active', occupancy: 'vacant' }],
  ])('routes %s to live %s records', (question, dataset, params) => {
    expect(planFor(question)).toMatchObject({ topic: 'in_scope', dataset, params });
  });

  it('does not steal natural document requests from the existing export path', () => {
    expect(knownDataAsk('Export overdue bills to Excel', NO_HISTORY)).toBeNull();
    expect(knownDataAsk('Make a PDF of vacant units', NO_HISTORY)).toBeNull();
  });

  it('answers a grounding follow-up from the prior live-record question', () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'Who pays on time?' }];
    expect(knownDataAsk('Based on the system', history)?.plan.dataset).toBe('on_time_payers');
  });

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
  });

  it('leaves how-to questions to the router, even when they name bills or lateness', () => {
    expect(knownDataAsk('How do I mark an overdue bill as paid?', NO_HISTORY)).toBeNull();
    expect(knownDataAsk('Paano i-check kung sino ang late?', NO_HISTORY)).toBeNull();
    expect(knownDataAsk("Who's overdue?", NO_HISTORY)?.plan.dataset).toBe('unpaid_bills');
  });

  it('greets with the first name only', () => {
    expect(openingGreeting('Ace Gabriel Pasiliao')).toBe('Hey, Ace.\n\n');
  });

  it('states the three-month definition and only prints supplied record values', () => {
    const reply = renderKnownDataReply(
      { kind: 'on_time_payers' },
      result('on_time_payers', [
        {
          residentName: 'Juan Dela Cruz',
          unitNo: '101',
          billsReviewed: 4,
          amountPaid: 18_500,
          latestDueDate: new Date('2026-09-05'),
          latestPaidOn: new Date('2026-09-04'),
        },
      ]),
      'english',
    );

    expect(reply).toContain('each of the last 3 months');
    expect(reply).toContain('paid on or before its due date');
    expect(reply).toContain('Juan Dela Cruz');
    expect(reply).toContain('₱18,500.00');
    expect(reply).not.toContain('Maria Santos');
  });

  it('names every tenant with a due bill instead of spending the list on one tenant’s bills', () => {
    const mariaBills = Array.from({ length: 5 }, (_, index) => ({
      residentName: 'Maria Santos',
      unitNo: '102',
      billType: 'Rent',
      balance: 1_000,
      dueDate: new Date(`2026-09-${String(index + 1).padStart(2, '0')}`),
      daysOverdue: 20 - index,
    }));
    const reply = renderKnownDataReply(
      { kind: 'due_bills', overdueOnly: false },
      result('unpaid_bills', [
        ...mariaBills,
        {
          residentName: 'Ana Reyes',
          unitNo: '104',
          billType: 'Rent',
          balance: 5_000,
          dueDate: new Date('2026-09-19'),
          daysOverdue: 7,
        },
      ]),
      'english',
    );

    expect(reply).toContain('Maria Santos');
    expect(reply).toContain('Ana Reyes');
  });

  it('answers Taglish in Taglish and never guesses when records are unavailable', () => {
    expect(knownDataAsk('Sino ang nagbabayad on time?', NO_HISTORY)?.language).toBe('taglish');
    const reply = unavailableReply('taglish');
    expect(reply).toContain('Hindi ko ma-load');
    expect(reply).toContain('hindi ako manghuhula');
    expect(reply).toContain('Bills, Tenants, Leases o Properties');
  });
});

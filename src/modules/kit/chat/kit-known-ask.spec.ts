import type { ChatMessage } from '../../../core/ai/ai.types';
import type { DatasetResult, KitDataset } from '../data/dataset.types';
import {
  knownDataAsk,
  knownReplyRows,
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

  it.each([
    'Draft a polite reminder for a tenant who is two weeks late on rent.',
    'Write a message to tenants with overdue bills',
    'Can you rewrite this for a late tenant: pay now',
    'Polite reminder for tenants with due bills',
    'Gawan mo ng paalala ang mga late na tenant',
    'Translate this notice for the tenants who owe',
    'What does overdue mean in Leaseting?',
  ])('leaves writing and how-to requests to the model: %s', (question) => {
    expect(knownDataAsk(question, NO_HISTORY)).toBeNull();
  });

  it.each([
    ['How much parking income today?', 'today'],
    ['in richmond square organization. how much there parking income. as of today.', 'today'],
    ['How much did parking collect yesterday?', 'yesterday'],
    ['Parking revenue this week', 'this_week'],
    ['Magkano ang kinita ng parking ngayong buwan?', 'this_month'],
    ['What is our parking income?', 'today'],
  ])('reads %s as parking totals for %s', (question, period) => {
    expect(planFor(question)).toEqual({
      topic: 'in_scope',
      shape: null,
      dataset: 'parking_summary',
      params: { period },
    });
  });

  it('leaves other parking ranges and parking how-tos to the router', () => {
    expect(knownDataAsk('Parking income last 3 days', NO_HISTORY)).toBeNull();
    expect(knownDataAsk('Parking revenue for November', NO_HISTORY)).toBeNull();
    expect(knownDataAsk('Parking income today and yesterday', NO_HISTORY)).toBeNull();
    expect(knownDataAsk('How do I see parking income?', NO_HISTORY)).toBeNull();
    expect(knownDataAsk('Export parking income today to Excel', NO_HISTORY)).toBeNull();
  });

  it("gives today's parking income as Parking Overview's Collected today, passes apart", () => {
    const totals = result('parking_summary', [
      {
        period: 'today, Dec 4, 2026',
        collected: 1_240,
        paidExits: 9,
        passPayments: 1_500,
        passPaymentCount: 1,
        passRefunds: 0,
      },
    ]);
    const reply = renderKnownDataReply({ kind: 'parking_income', period: 'today' }, totals, 'english');

    expect(reply).toContain('**₱1,240.00** today');
    expect(reply).toContain('9 paid exits');
    expect(reply).toContain('Collected today figure on Parking Overview');
    expect(reply).toContain('₱1,500.00 from 1 payment');
    expect(reply).not.toMatch(/\[\d\]|https?:/);
  });

  it('says plainly when no car has paid yet, without the pass line when there are no passes', () => {
    const totals = result('parking_summary', [
      { period: 'yesterday', collected: 0, paidExits: 0, passPayments: 0, passPaymentCount: 0, passRefunds: 0 },
    ]);
    const reply = renderKnownDataReply({ kind: 'parking_income', period: 'yesterday' }, totals, 'english');
    expect(reply).toBe('No vehicle has paid at the gate yesterday, so parking has collected ₱0.00.');
    expect(renderKnownDataReply({ kind: 'parking_income', period: 'today' }, totals, 'taglish')).toContain(
      'Wala pang paid exit ngayong araw',
    );
  });

  it('chips only the rows a canned reply states', () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({ residentName: `Tenant ${index}`, unitNo: `${index}` }));
    expect(knownReplyRows({ kind: 'vacant_units' }, result('units', rows))).toHaveLength(5);
    expect(knownReplyRows({ kind: 'due_bills', overdueOnly: false }, result('unpaid_bills', rows))).toHaveLength(8);
  });

  it('says nothing is outstanding instead of a load failure when no bill is open', () => {
    const reply = renderKnownDataReply({ kind: 'outstanding_balance' }, result('outstanding_balance', []), 'english');
    expect(reply).toContain('nothing is outstanding');
    expect(reply).not.toContain("couldn't load");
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

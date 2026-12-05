import { attentionItem, attentionReport, overdueRent } from '../attention/attention.fixture';
import { applyWording, briefFacts } from './brief-wording';

const report = attentionReport([
  attentionItem('late', overdueRent('late', 12)),
  attentionItem('wo', { kind: 'work_order', requestTitle: 'Leak', unitNo: '4B', residentName: 'Maria Santos', reason: 'reopened', days: 1 }),
]);
const TEMPLATE_HEADLINE = '1 overdue bill and 1 work order need your attention today.';
const TEMPLATE_WHY = ['₱18,000 is 12 days past due.', 'The tenant reopened it after it was marked fixed.'];

describe('applyWording', () => {
  it('shows the same items in template wording when the model call failed', () => {
    const applied = applyWording(report, null);

    expect(applied.usedKit).toBe(false);
    expect(applied.headline).toBe(TEMPLATE_HEADLINE);
    expect(applied.items.map((item) => [item.key, item.why])).toEqual([
      ['bill:late', TEMPLATE_WHY[0]],
      ['work_order:wo', TEMPLATE_WHY[1]],
    ]);
  });

  it("uses Kit's sentences when they state only the facts", () => {
    const applied = applyWording(report, {
      headline: 'Rent at Brickstone Residences is 12 days late and a fixed leak came back.',
      items: [
        { key: 'bill:late', why: '₱18,000 is still unpaid, 12 days after it was due.' },
        { key: 'work_order:wo', why: 'Reopened by the tenant, so the fix did not hold.' },
      ],
    });

    expect(applied.usedKit).toBe(true);
    expect(applied.headline).toBe('Rent at Brickstone Residences is 12 days late and a fixed leak came back.');
    expect(applied.items.map((item) => item.why)).toEqual([
      '₱18,000 is still unpaid, 12 days after it was due.',
      'Reopened by the tenant, so the fix did not hold.',
    ]);
  });

  it('replaces only the sentences that state something the query did not return', () => {
    const applied = applyWording(report, {
      headline: '₱25,000 is overdue across 3 tenants.',
      items: [
        { key: 'bill:late', why: '₱18,000 is 15 days past due.' },
        { key: 'work_order:wo', why: 'Reopened by the tenant, so the fix did not hold.' },
      ],
    });

    expect(applied.headline).toBe(TEMPLATE_HEADLINE);
    expect(applied.items.map((item) => item.why)).toEqual([TEMPLATE_WHY[0], 'Reopened by the tenant, so the fix did not hold.']);
    expect(applied.usedKit).toBe(true);
  });

  it.each([
    ['an exclamation', 'Rent is 12 days late!'],
    ['markdown', '**Rent** is 12 days late.'],
    ['two sentences', 'Rent is late. A leak came back.'],
    ['an empty headline', '   '],
    ['an over-long headline', `Rent is late ${'and still late '.repeat(12)}today.`],
  ])('rejects a headline with %s', (_case, headline) => {
    expect(applyWording(report, { headline, items: [] }).headline).toBe(TEMPLATE_HEADLINE);
  });

  it('ignores sentences for keys the brief does not list, and items Kit left out', () => {
    const applied = applyWording(report, {
      headline: '',
      items: [{ key: 'bill:someone-else', why: 'Paid in full.' }],
    });
    expect(applied.items.map((item) => item.why)).toEqual(TEMPLATE_WHY);
    expect(applied.usedKit).toBe(false);
  });

  it('labels what the list leaves out', () => {
    const many = attentionReport(
      Array.from({ length: 7 }, (_, index) => attentionItem(`b${index}`, overdueRent(`b${index}`, index + 1))),
    );
    expect(applyWording(many, null).overflow).toEqual([{ kind: 'overdue_bill', count: 2, label: '2 more overdue bills' }]);
  });
});

describe('briefFacts', () => {
  it('gives the model the facts and the plain sentence, without record ids', () => {
    const facts = JSON.parse(briefFacts(report)) as { items: { key: string; plain: string; link?: unknown }[] };
    expect(facts.items[0]).toMatchObject({ key: 'bill:late', plain: TEMPLATE_WHY[0] });
    expect(facts.items[0].link).toBeUndefined();
  });
});

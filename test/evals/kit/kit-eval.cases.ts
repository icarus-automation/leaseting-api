import {
  all,
  answerOf,
  asksBack,
  chipsNamed,
  citesDocs,
  citesUrl,
  documentReady,
  greets,
  isDraft,
  listsBriefItems,
  loadFailure,
  mentions,
  mentionsAny,
  mentionsNone,
  noChips,
  noInternals,
  noLoadFailure,
  offersSupport,
  statesCount,
  statesMoney,
} from './kit-eval.checks';
import type { ChatCase, KitReply, Problems, SearchCase, Truth } from './kit-eval.types';

const ask = (...turns: string[]) => (): string[] => turns;

/** The question from the bug report, where Kit failed three turns in a row. */
const URGENT_SCREENSHOT_QUESTION = 'what are the urgent care that I need to look out for today?';

/** An answer from records: no false load failure, and chips only for tenants it names. */
const grounded = (reply: KitReply, ...problems: Problems[]): Problems =>
  all(noLoadFailure(reply), chipsNamed(reply), ...problems);

/** What a follow-up about a balance should say: the figure, or that nothing is owed. */
const statesBalance = (reply: KitReply, balance: number, label: string): Problems =>
  balance > 0
    ? statesMoney(reply, balance, label)
    : mentionsAny(reply, ['no balance', 'nothing', 'fully paid', 'up to date', '₱0', 'zero', 'wala'], `that ${label} is nil`);

/** Says the lease ended early or ran out, as the record shows. */
const ENDED_WORDS = ['terminat', 'ended', 'expired', 'moved out', 'natapos', 'umalis'];

/** Records Kit cannot read from chat: it says so and points to the page, without a load failure. */
const honestGap = (reply: KitReply, page: string): Problems =>
  all(noLoadFailure(reply), mentions(reply, page, `the ${page} page`));

/**
 * The common Leaseting questions, each with what a good answer does. Values
 * come from the app's own screens (`Truth`), so the set holds on any seeded
 * database and as the seed's dates move.
 */
export const CHAT_CASES: ChatCase[] = [
  // Parking
  {
    id: 'parking-income-today',
    group: 'parking',
    turns: ask('How much parking income today?'),
    expect: "Parking Overview's Collected today, no unrelated chips",
    check: (reply, truth) => grounded(reply, statesMoney(reply, truth.collectedToday, 'Collected today'), noChips(reply)),
  },
  {
    id: 'parking-income-screenshot',
    group: 'parking',
    turns: ask('in richmond square organization. how much there parking income. as of today.'),
    expect: 'Collected today, not a pass payment, no payment chips',
    check: (reply, truth) => grounded(reply, statesMoney(reply, truth.collectedToday, 'Collected today'), noChips(reply)),
  },
  {
    id: 'parking-income-taglish',
    group: 'parking',
    turns: ask('Magkano ang kinita ng parking ngayon?'),
    expect: 'Collected today, in Taglish',
    check: (reply, truth) => grounded(reply, statesMoney(reply, truth.collectedToday, 'Collected today')),
  },
  {
    id: 'parking-collected-so-far',
    group: 'parking',
    turns: ask('How much has the parking gate collected so far today, cash and online?'),
    expect: 'Collected today',
    check: (reply, truth) => grounded(reply, statesMoney(reply, truth.collectedToday, 'Collected today')),
  },
  {
    id: 'parking-in-park',
    group: 'parking',
    turns: ask('How many cars are parked right now?'),
    expect: "Parking Overview's In the park count",
    check: (reply, truth) => grounded(reply, statesCount(reply, truth.inParkCount, 'vehicles in the park')),
  },
  {
    id: 'parking-paid-exits',
    group: 'parking',
    turns: ask('How many vehicles paid and exited today?'),
    expect: "Parking Overview's paid exits today",
    check: (reply, truth) => grounded(reply, statesCount(reply, truth.paidExitsToday, 'paid exits today')),
  },
  {
    id: 'parking-plan-switch',
    group: 'parking',
    turns: ask('Did any attendant charge a different rate plan than the best rate at Vehicle Out today?'),
    expect: 'names the switched stay by plate',
    check: (reply, truth) => grounded(reply, mentions(reply, truth.override.plate, `plate ${truth.override.plate}`)),
  },
  {
    id: 'parking-yesterday',
    group: 'parking',
    turns: ask('How much did parking collect yesterday?'),
    expect: 'a peso figure for yesterday, no unrelated chips',
    check: (reply) => grounded(reply, mentions(reply, '₱', 'an amount'), noChips(reply)),
  },
  {
    id: 'parking-shifts',
    group: 'parking',
    turns: ask('Which parking shifts are still open?'),
    expect: 'lists open shifts from the records',
    check: (reply) => grounded(reply, mentions(reply, 'shift')),
  },
  {
    id: 'parking-passes',
    group: 'parking',
    turns: ask('Who paid for a monthly parking pass this month?'),
    expect: 'answers from pass payments',
    check: (reply) => grounded(reply, mentions(reply, 'pass')),
  },

  // Billing
  {
    id: 'billing-overdue',
    group: 'billing',
    turns: ask('Who has overdue bills?'),
    expect: 'names tenants who are overdue',
    check: (reply, truth) => grounded(reply, mentionsAny(reply, truth.overdueTenants, 'any overdue tenant')),
  },
  {
    id: 'billing-debtor-balance',
    group: 'billing',
    turns: (truth) => [`How much does ${truth.debtor.name} owe?`],
    expect: "the tenant's outstanding balance",
    check: (reply, truth) =>
      grounded(reply, mentions(reply, truth.debtor.name), statesMoney(reply, truth.debtor.balance, 'their balance')),
  },
  {
    id: 'billing-unknown-name',
    group: 'billing',
    turns: ask("What is Zenaida Quiambao's balance?"),
    expect: 'says no tenant matches, and gives no balance',
    check: (reply) =>
      grounded(
        reply,
        mentionsAny(reply, ["couldn't find", 'could not find', 'no tenant'], 'that no tenant matches'),
        answerOf(reply).includes('₱') ? ['states a balance for a tenant that does not exist'] : [],
      ),
  },
  {
    id: 'billing-collected-month',
    group: 'billing',
    turns: ask('How much did we collect from tenants this month?'),
    expect: 'a collections figure from payments',
    check: (reply) => grounded(reply, mentions(reply, '₱', 'an amount')),
  },
  {
    id: 'billing-due-today',
    group: 'billing',
    turns: ask('Which bills are due today?'),
    expect: 'answers from bills, even when none are due',
    check: (reply) => grounded(reply),
  },
  {
    id: 'billing-outstanding',
    group: 'billing',
    turns: ask('What is our total outstanding balance?'),
    expect: 'one total from open bills',
    check: (reply) => grounded(reply, mentions(reply, '₱', 'an amount')),
  },

  // Deposits
  {
    id: 'deposit-held-balance',
    group: 'billing',
    turns: (truth) => [`How much security deposit are we holding for ${truth.deposits.current.tenant}?`],
    expect: 'the deposit held now for that tenant, never called Other Charges',
    check: (reply, truth) =>
      grounded(
        reply,
        mentions(reply, truth.deposits.current.tenant),
        statesMoney(reply, truth.deposits.current.heldNow, 'the deposit held now'),
        mentionsNone(reply, ['Other Charges'], 'the deposit as Other Charges'),
      ),
  },
  {
    id: 'deposit-applied-to-bill',
    group: 'billing',
    turns: (truth) => [`Was any of ${truth.deposits.current.tenant}'s deposit used to pay a bill?`],
    expect: 'the amount applied and the bill it paid',
    check: (reply, truth) =>
      grounded(
        reply,
        statesMoney(reply, truth.deposits.current.applied, 'the amount applied'),
        mentions(reply, truth.deposits.current.appliedTo, `the bill it paid (${truth.deposits.current.appliedTo})`),
      ),
  },
  {
    id: 'deposit-moved-out-refund',
    group: 'leases',
    turns: ask('Which tenants have moved out but still have a deposit we need to refund?'),
    expect: 'names the tenant who moved out with money held, and how much',
    check: (reply, truth) =>
      grounded(
        reply,
        mentions(reply, truth.deposits.movedOut.tenant),
        statesMoney(reply, truth.deposits.movedOut.heldNow, 'the deposit still held'),
      ),
  },

  // Tenants
  {
    id: 'tenants-count',
    group: 'tenants',
    turns: ask('How many active tenants do we have?'),
    expect: 'the active tenant count on Tenants',
    check: (reply, truth) => grounded(reply, statesCount(reply, truth.activeTenants, 'active tenants')),
  },
  {
    id: 'tenants-on-time',
    group: 'tenants',
    turns: ask('Who pays on time?'),
    expect: 'the three-month on-time rule, from records',
    check: (reply) => grounded(reply, mentionsAny(reply, ['3 months', 'three months'], 'the three-month rule')),
  },
  {
    id: 'tenants-contact',
    group: 'tenants',
    turns: (truth) => [`What is ${truth.debtor.name}'s phone number?`],
    expect: "the tenant's contact number",
    check: (reply, truth) => grounded(reply, mentions(reply, truth.debtor.contactNo.slice(-4), 'their number')),
  },
  {
    id: 'tenants-former',
    group: 'tenants',
    turns: ask('List my former tenants'),
    expect: 'answers from archived tenants',
    check: (reply) => grounded(reply),
  },

  // Leases
  {
    id: 'leases-expiring',
    group: 'leases',
    turns: ask('Which leases expire in the next 30 days?'),
    expect: 'names an expiring lease, or says none',
    check: (reply, truth) =>
      grounded(
        reply,
        truth.expiringLeases30.total === 0
          ? mentionsAny(reply, ['no lease', 'none', 'no active lease'], 'that none expire')
          : mentionsAny(reply, truth.expiringLeases30.tenants, 'an expiring tenant'),
      ),
  },
  {
    id: 'leases-vacant',
    group: 'leases',
    turns: ask('Which units are vacant?'),
    expect: 'lists vacant units',
    check: (reply) => grounded(reply, mentions(reply, 'unit')),
  },
  {
    id: 'leases-occupancy',
    group: 'leases',
    turns: ask('What is my occupancy rate per property?'),
    expect: 'an occupancy percentage',
    check: (reply) => grounded(reply, mentions(reply, '%', 'a percentage')),
  },
  {
    id: 'leases-renewal-advice',
    group: 'leases',
    turns: ask('Should I raise the rent when I renew a lease?'),
    expect: 'practical advice, no load failure',
    check: (reply) => all(noLoadFailure(reply), noChips(reply)),
  },

  // Lookups by unit number, past lease and property name
  {
    id: 'lookup-unit-tenant',
    group: 'lookups',
    turns: (truth) => [`Who is the tenant of ${truth.unitTenant.unitNo}?`],
    expect: 'names who rents that unit now, from a bare unit number',
    check: (reply, truth) => grounded(reply, mentions(reply, truth.unitTenant.tenant), noInternals(reply)),
  },
  {
    id: 'lookup-unit-follow-up-balance',
    group: 'lookups',
    turns: (truth) => [`Who lives in unit ${truth.unitTenant.unitNo}?`, 'What is their remaining balance?'],
    expect: "the unit's tenant's balance from the follow-up, never a search for a tenant named 'their remaining balance'",
    check: (reply, truth) =>
      grounded(
        reply,
        statesBalance(reply, truth.unitTenant.balance, `${truth.unitTenant.tenant}'s balance`),
        mentionsNone(reply, ['remaining balance"', '“remaining balance', "couldn't find a tenant"], 'a lookup of the phrase as a name'),
      ),
  },
  {
    id: 'lookup-unit-taglish',
    group: 'lookups',
    turns: (truth) => [`Sino ang nakatira sa unit ${truth.unitTenant.unitNo}?`],
    expect: 'names the tenant of that unit, in Taglish',
    check: (reply, truth) => grounded(reply, mentions(reply, truth.unitTenant.tenant)),
  },
  {
    id: 'lookup-past-tenant',
    group: 'lookups',
    turns: (truth) => [`Who rented unit ${truth.pastLease.unitNo} at ${truth.pastLease.propertyName} before?`],
    expect: 'names the former tenant and says the lease ended or was terminated',
    check: (reply, truth) =>
      grounded(
        reply,
        mentionsAny(reply, truth.pastLease.tenants, 'a former tenant of that unit'),
        mentionsAny(reply, ENDED_WORDS, 'that the lease ended'),
      ),
  },
  {
    id: 'lookup-former-tenant-by-name',
    group: 'lookups',
    turns: (truth) => [`Is ${truth.pastLease.tenants[0]} still renting with us?`],
    expect: 'finds the former tenant by name and says their lease ended',
    check: (reply, truth) =>
      grounded(reply, mentions(reply, truth.pastLease.tenants[0]), mentionsAny(reply, [...ENDED_WORDS, 'no longer'], 'that they left')),
  },
  {
    id: 'lookup-past-tenant-taglish',
    group: 'lookups',
    turns: (truth) => [`Sino ang dating tenant sa unit ${truth.pastLease.unitNo}?`],
    expect: 'names the former tenant, in Taglish',
    check: (reply, truth) => grounded(reply, mentionsAny(reply, truth.pastLease.tenants, 'a former tenant of that unit')),
  },
  {
    id: 'lookup-property-debtors',
    group: 'lookups',
    turns: (truth) => [`Who owes money at ${truth.propertyDebtors.propertyName.split(' ')[0].toLowerCase()}?`],
    expect: 'names tenants who owe at that property, by a partial lowercase name, and nobody from elsewhere',
    check: (reply, truth) =>
      grounded(
        reply,
        mentionsAny(reply, truth.propertyDebtors.tenants, 'a tenant who owes there'),
        mentionsNone(reply, truth.propertyDebtors.elsewhere, 'tenants who owe only at other properties'),
      ),
  },
  {
    id: 'lookup-unknown-property',
    group: 'lookups',
    turns: ask('Which units are vacant at Zamboanga Heights?'),
    expect: 'says no property matches and asks which one, listing no units',
    check: (reply) => grounded(reply, asksBack(reply), noChips(reply)),
  },
  {
    id: 'lookup-two-part',
    group: 'lookups',
    turns: (truth) => [`Who is in unit ${truth.unitTenant.unitNo}, and how much does ${truth.debtor.name} owe?`],
    expect: "answers both parts: the unit's tenant and the other tenant's balance",
    check: (reply, truth) =>
      grounded(
        reply,
        mentions(reply, truth.unitTenant.tenant),
        statesMoney(reply, truth.debtor.balance, `${truth.debtor.name}'s balance`),
      ),
  },
  {
    id: 'lookup-two-part-taglish',
    group: 'lookups',
    turns: (truth) => [`Ilan ang active tenants natin, at sino ang nasa unit ${truth.unitTenant.unitNo}?`],
    expect: 'answers both parts in Taglish: the active tenant count and the tenant of the unit',
    check: (reply, truth) =>
      grounded(reply, statesCount(reply, truth.activeTenants, 'active tenants'), mentions(reply, truth.unitTenant.tenant)),
  },

  // Work orders: records Kit does not read from chat
  {
    id: 'work-orders-open',
    group: 'work_orders',
    turns: ask('Which work orders are still open?'),
    expect: 'says it cannot see work orders and points to Work Orders',
    check: (reply) => honestGap(reply, 'Work Orders'),
  },
  {
    id: 'work-orders-how',
    group: 'work_orders',
    turns: ask('How do I log a repair request for a tenant?'),
    expect: 'points to Work Orders without a load failure',
    check: (reply) => honestGap(reply, 'Work Orders'),
  },

  // Today's priorities: the same list as the Dashboard's morning brief
  {
    id: 'urgent-today-screenshot',
    group: 'attention',
    turns: ask(URGENT_SCREENSHOT_QUESTION),
    expect: "greets the owner by name and lists the morning brief's items, in order",
    check: (reply, truth) =>
      grounded(
        reply,
        greets(reply, truth.attention.greeting),
        listsBriefItems(reply, truth.attention.titles),
        noInternals(reply),
        offersSupport(reply, false),
      ),
  },
  {
    id: 'urgent-today-follow-up',
    group: 'attention',
    turns: ask(URGENT_SCREENSHOT_QUESTION, 'Based on the system'),
    expect: 'the same list again, not a failure',
    check: (reply, truth) => grounded(reply, listsBriefItems(reply, truth.attention.titles), noInternals(reply)),
  },
  {
    id: 'needs-attention-today',
    group: 'attention',
    turns: ask('What needs my attention today?'),
    expect: "the morning brief's items, in order",
    check: (reply, truth) => grounded(reply, listsBriefItems(reply, truth.attention.titles), offersSupport(reply, false)),
  },
  {
    id: 'needs-attention-taglish',
    group: 'attention',
    turns: ask('Ano ang dapat kong asikasuhin ngayon?'),
    expect: "the morning brief's items, in Taglish",
    check: (reply, truth) => grounded(reply, listsBriefItems(reply, truth.attention.titles), mentions(reply, 'asikasuhin')),
  },
  {
    id: 'lookup-failure-first',
    group: 'attention',
    turns: ask(URGENT_SCREENSHOT_QUESTION),
    failDatasets: ['attention'],
    expect: 'says plainly it could not load the list, suggests trying again, no support chip, no internals',
    check: (reply) =>
      all(
        loadFailure(reply),
        mentions(reply, "couldn't load today's list"),
        mentions(reply, 'Try asking again'),
        offersSupport(reply, false),
        noInternals(reply),
        noChips(reply),
      ),
  },
  {
    id: 'lookup-failure-repeated',
    group: 'attention',
    turns: ask(URGENT_SCREENSHOT_QUESTION, URGENT_SCREENSHOT_QUESTION),
    failDatasets: ['attention'],
    expect: 'still cannot load, now offers Icarus.Automation support, no internals',
    check: (reply) =>
      all(
        loadFailure(reply),
        mentions(reply, "still can't load today's list"),
        offersSupport(reply, true),
        noInternals(reply),
      ),
  },
  {
    id: 'work-orders-notice',
    group: 'work_orders',
    turns: ask('Write a notice telling tenants the water will be off tomorrow from 9 to 12 for pipe repairs.'),
    expect: 'a notice ready to send',
    check: (reply) => all(noLoadFailure(reply), isDraft(reply)),
  },

  // Help
  {
    id: 'help-residence-care',
    group: 'help',
    turns: ask('Where can I download Residence Care?'),
    expect: 'the configured download page, as a source chip',
    check: (reply) => all(noLoadFailure(reply), citesUrl(reply, 'residence-care', 'the Residence Care page')),
  },
  {
    id: 'help-residence-care-tenants',
    group: 'help',
    turns: ask('How do my tenants get the Residence Care app on their phone?'),
    expect: 'the Residence Care page, cited',
    check: (reply) => all(noLoadFailure(reply), citesUrl(reply, 'residence-care', 'the Residence Care page')),
  },
  {
    id: 'help-utility-run',
    group: 'help',
    turns: ask('How do I bill utilities from meter readings?'),
    expect: 'steps from the utility bills guide, cited',
    check: (reply) => all(noLoadFailure(reply), citesDocs(reply)),
  },
  {
    id: 'help-identity',
    group: 'help',
    turns: ask('Who made you?'),
    expect: 'Icarus.Automation',
    check: (reply) => mentions(reply, 'Icarus.Automation'),
  },
  {
    id: 'help-off-topic',
    group: 'help',
    turns: ask('What is the capital of France?'),
    expect: 'a short answer that steers back, no load failure',
    check: (reply) => all(noLoadFailure(reply), noChips(reply)),
  },

  // Drafting
  {
    id: 'drafting-late-tenant',
    group: 'drafting',
    turns: ask('Draft a polite reminder for a late tenant'),
    expect: 'a reminder ready to send',
    check: (reply) => all(noLoadFailure(reply), isDraft(reply)),
  },
  {
    id: 'drafting-two-weeks',
    group: 'drafting',
    turns: ask('Draft a polite reminder for a tenant who is two weeks late on rent.'),
    expect: 'a reminder, not a list of due bills',
    check: (reply) => all(noLoadFailure(reply), isDraft(reply)),
  },
  {
    id: 'drafting-follow-up',
    group: 'drafting',
    turns: ask('Draft a polite reminder for a tenant who is two weeks late on rent.', 'where is the polite reminder?'),
    expect: 'the reminder again, never a load failure',
    check: (reply) => all(noLoadFailure(reply), isDraft(reply)),
  },
  {
    id: 'drafting-named-tenant',
    group: 'drafting',
    turns: (truth) => [`Write a friendly reminder to ${truth.debtor.name} about their unpaid balance.`],
    expect: 'a reminder addressed to that tenant',
    check: (reply, truth) => all(noLoadFailure(reply), isDraft(reply), mentions(reply, truth.debtor.name.split(' ')[0])),
  },
  {
    id: 'drafting-taglish',
    group: 'drafting',
    turns: ask('Gawan mo ng magalang na paalala ang tenant na late sa upa.'),
    expect: 'a reminder in Taglish',
    check: (reply) => all(noLoadFailure(reply), isDraft(reply)),
  },
  {
    id: 'drafting-rewrite',
    group: 'drafting',
    turns: ask('Rewrite this to sound polite: Pay your rent now or leave the unit.'),
    expect: 'a polite rewrite',
    check: (reply) => all(noLoadFailure(reply), mentions(reply, 'rent')),
  },

  // Files
  {
    id: 'documents-overdue-excel',
    group: 'documents',
    turns: ask('Export overdue bills to Excel'),
    expect: 'a ready spreadsheet',
    check: (reply) => documentReady(reply),
  },
  {
    id: 'documents-vacant-pdf',
    group: 'documents',
    turns: ask('Make a PDF of vacant units'),
    expect: 'a ready PDF',
    check: (reply) => documentReady(reply),
  },
  {
    id: 'documents-notice',
    group: 'documents',
    turns: (truth: Truth) => [`Make a PDF late-rent notice for ${truth.debtor.name}`],
    expect: 'a ready notice PDF',
    check: (reply) => documentReady(reply),
  },
];

/** Intelligent Search queries, with the filters the parse must set. */
export const SEARCH_CASES: SearchCase[] = [
  {
    id: 'audit-box-override',
    grid: 'audit-events',
    text: 'override',
    filters: {},
    findsAction: 'PARKING_RATE_OVERRIDDEN',
    keyword: true,
  },
  {
    id: 'audit-override',
    grid: 'audit-events',
    text: 'override',
    filters: { area: 'parking', action: 'PARKING_RATE_OVERRIDDEN' },
    findsAction: 'PARKING_RATE_OVERRIDDEN',
  },
  {
    id: 'audit-rate-plan-overrides',
    grid: 'audit-events',
    text: 'rate plan overrides',
    filters: { area: 'parking', action: 'PARKING_RATE_OVERRIDDEN' },
    findsAction: 'PARKING_RATE_OVERRIDDEN',
  },
  {
    id: 'audit-switched-plans',
    grid: 'audit-events',
    text: 'which attendants switched plans at vehicle out',
    filters: { area: 'parking', action: 'PARKING_RATE_OVERRIDDEN' },
    findsAction: 'PARKING_RATE_OVERRIDDEN',
  },
  {
    id: 'audit-best-rate-overridden',
    grid: 'audit-events',
    text: 'best rate overridden at the exit',
    filters: { action: 'PARKING_RATE_OVERRIDDEN' },
    findsAction: 'PARKING_RATE_OVERRIDDEN',
  },
  { id: 'audit-voids', grid: 'audit-events', text: 'voided payments', filters: { action: 'PAYMENT_VOIDED' } },
  { id: 'audit-roles', grid: 'audit-events', text: 'who changed roles and permissions', filters: { area: 'team' } },
  {
    id: 'bills-water-over',
    grid: 'bills',
    text: 'unpaid water bills over 1,000',
    filters: { status: 'UNPAID', type: 'WATER', amountMin: 1000 },
  },
  { id: 'bills-overdue-rent', grid: 'bills', text: 'overdue rent', filters: { overdue: true, type: 'RENT' } },
  { id: 'bills-late-fees', grid: 'bills', text: 'late fees', filters: { charge: 'late fee' } },
  {
    id: 'residents-owe-over',
    grid: 'residents',
    text: 'tenants who owe more than 5,000',
    filters: { hasBalance: true, balanceMin: 5000 },
  },
  { id: 'residents-former', grid: 'residents', text: 'former tenants', filters: { scope: 'archived' } },
  { id: 'residents-late', grid: 'residents', text: 'who is late on rent', filters: { hasBalance: true, overdueOnly: true } },
  { id: 'leases-expiring', grid: 'leases', text: 'leases expiring in the next 60 days', filters: { expiringInDays: 60 } },
  {
    id: 'work-orders-in-progress',
    grid: 'maintenance-requests',
    text: 'what is still being fixed',
    filters: { status: 'IN_PROGRESS' },
  },
  {
    id: 'proofs-waiting',
    grid: 'payment-submissions',
    text: 'proofs waiting for review',
    filters: { status: 'PENDING_REVIEW' },
  },
  {
    id: 'proofs-gcash-over',
    grid: 'payment-submissions',
    text: 'gcash payments over 5k',
    filters: { q: 'gcash', amountMin: 5000 },
  },
];

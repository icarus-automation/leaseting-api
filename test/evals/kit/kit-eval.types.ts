/** The model roles Kit can be configured with, one `KIT_MODEL_*` variable each. */
export const KIT_ROLES = ['router', 'chat', 'document', 'flavor', 'filter'] as const;
export type KitRole = (typeof KIT_ROLES)[number];
export type RoleModels = Record<KitRole, string>;

export type ChatGroup =
  | 'parking'
  | 'billing'
  | 'tenants'
  | 'leases'
  | 'work_orders'
  | 'attention'
  | 'lookups'
  | 'help'
  | 'drafting'
  | 'documents';

export interface ReplySource {
  kind: 'docs' | 'app';
  title: string;
  url?: string;
  route?: string;
}

export interface ReplyEntity {
  type: string;
  id: string;
  label: string;
}

/** One assistant reply as the API returned it, and how long it took. */
export interface KitReply {
  content: string;
  sources: ReplySource[];
  entities: ReplyEntity[];
  /** A file turn: where its document ended up. */
  document: { id: string; status: string } | null;
  ms: number;
}

/** What the app's own screens say about the seeded data, read through the API before the cases run. */
export interface Truth {
  /** Parking Overview's Collected today, in pesos. */
  collectedToday: number;
  paidExitsToday: number;
  inParkCount: number;
  activeTenants: number;
  /** A tenant with a balance and a name no other tenant shares. */
  debtor: { name: string; balance: number; contactNo: string };
  /** Every tenant with an overdue bill. */
  overdueTenants: string[];
  expiringLeases30: { total: number; tenants: string[] };
  /** The stay the fixture switched to a dearer plan at Vehicle Out. */
  override: { plate: string };
  /** An occupied unit whose number no other unit has, who rents it now, and what they owe. */
  unitTenant: { unitNo: string; propertyName: string; tenant: string; balance: number };
  /** A unit with a lease that has ended, terminated when one was, and its former tenants. */
  pastLease: { unitNo: string; propertyName: string; tenants: string[]; terminated: boolean };
  /** A property with tenants who owe, those tenants, and tenants who owe only at other properties. */
  propertyDebtors: { propertyName: string; tenants: string[]; elsewhere: string[] };
  /** Deposits recorded through the API before the cases run, as the Deposits held report shows them. */
  deposits: {
    /** A tenant renting now whose deposit was partly applied to one of their bills. */
    current: { tenant: string; unitNo: string; heldNow: number; applied: number; appliedTo: string };
    /** A tenant whose lease ended or was terminated with deposit money still held. */
    movedOut: { tenant: string; unitNo: string; heldNow: number };
  };
  /** Today's morning briefs, written fresh before the cases run. */
  attention: {
    /** Every listed item's title, property by property, in brief order. */
    titles: string[];
    /** How Kit should greet the signed-in owner: "Hey, <this>." */
    greeting: string;
  };
}

/** A problem with a reply; none means the case passed. */
export type Problems = string[];

export interface ChatCase {
  id: string;
  group: ChatGroup;
  /** The messages sent, in order, in one conversation. The checks read the last reply. */
  turns: (truth: Truth) => string[];
  /** What a good answer does, for the report. */
  expect: string;
  check: (reply: KitReply, truth: Truth) => Problems;
  /**
   * Datasets whose reads fail on purpose (KIT_FAIL_DATASETS) for this case,
   * to grade the fallback wording. These cases run on an API booted apart.
   */
  failDatasets?: readonly string[];
}

export interface SearchCase {
  id: string;
  grid: string;
  text: string;
  /** Filters the parse must set, compared loosely (case and number formatting ignored). */
  filters: Record<string, string | number | boolean>;
  /** For audit queries: an action the filtered Audit log must then show. */
  findsAction?: string;
  /** Typed into the Audit log's own search box (`q`), not Intelligent Search. */
  keyword?: boolean;
}

export interface CaseResult {
  id: string;
  group: string;
  pass: boolean;
  problems: Problems;
  ms: number;
  /** The reply or parse, trimmed, for reading failures. */
  detail: string;
}

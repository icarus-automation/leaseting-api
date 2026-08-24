import { z } from 'zod';

import { catalogPrompt } from './dataset-catalog';

/**
 * What the router is allowed to come back with.
 *
 * `topic` is declared first on purpose: the model fills the object in order,
 * so deciding whether it will answer at all before deciding what to look up
 * costs nothing and stops it reasoning backwards from a dataset it already
 * picked.
 *
 * Both `.catch()`es bias the same way — toward answering. A router that
 * returns something unrecognisable has failed to make a decision, and locking
 * the user out of their own assistant on the strength of a garbled field is
 * worse than letting one odd question through to a prompt that will refuse it
 * anyway.
 */
export const dataPlanSchema = z.object({
  topic: z.enum(['in_scope', 'off_topic']).catch('in_scope'),
  shape: z.enum(['list', 'letter']).nullish().catch(null),
  dataset: z.string().nullish().catch(null),
  params: z.record(z.string(), z.unknown()).nullish().catch(null),
});

export type DataPlan = z.infer<typeof dataPlanSchema>;

/**
 * What a requested file is, which is what decides the format it lands in.
 * Null when the turn asked for no file at all — most of them.
 */
export type DocumentShape = NonNullable<DataPlan['shape']>;

/** One line for the usage row, so a bad answer can be traced to its routing. */
export function describePlan(plan: DataPlan): string {
  if (plan.topic === 'off_topic') return 'off_topic';
  const shape = plan.shape ? `, ${plan.shape}` : '';
  if (!plan.dataset) return `in_scope${shape}, no dataset`;
  return `in_scope${shape}, ${plan.dataset} ${JSON.stringify(plan.params ?? {})}`;
}

/**
 * The router's three jobs: decide whether Kit should answer at all, whether
 * answering needs the user's own records, and — when a file was asked for —
 * which of the two shapes it is.
 *
 * That last one is what makes the file format predictable. It used to be
 * decided by the model that wrote the document, from a prompt describing when
 * each medium suits, which meant two runs of the same request could hand back
 * a spreadsheet and a PDF. Here it is one classification at temperature 0,
 * turned into a format by a rule in code (see resolveFormat).
 *
 * It is deliberately a separate call from the one that writes the answer. The
 * alternative — one model call that both chooses data and reports it — puts a
 * language model in the path of a peso figure, and the figures are the part
 * that has to be right.
 *
 * Scope lives here rather than in the answering prompt because this is the
 * cheaper place to refuse: a call that stops at the router costs a couple of
 * hundred tokens, where one that reaches /document costs a completion, a
 * render and a file the user then has to be told to ignore.
 */
export function planPrompt(today: string): string {
  return [
    'You route requests inside Leaseting, a property management app used in the Philippines.',
    `Today is ${today}.`,
    '',
    'Answer three questions about the request, as JSON:',
    '{"topic": "in_scope" | "off_topic", "shape": "list" | "letter" | null,',
    ' "dataset": "<id>" | null, "params": {...}}',
    '',
    '## 1. topic — should Kit answer at all?',
    '',
    'Almost everything is "in_scope". Default to it.',
    '',
    'Mark "off_topic" ONLY when the request is clearly one of these AND clearly has nothing',
    'to do with running a rental business:',
    '- school or exam work: assignments, essays, homework, reviewers, book reports',
    '- programming, IT or debugging help',
    '- general knowledge and trivia: science, history, geography, celebrities, sport',
    '- word games and puzzles: counting letters, riddles, anagrams',
    '- creative writing with no property-management purpose, like a poem or a short story',
    '- the working content of an unrelated profession: medicine, non-tenancy law, and so on',
    '',
    'Everything else is in_scope. That explicitly includes:',
    '- greetings and small talk — "hi", "hello", "thanks", "good morning"',
    '- questions about Kit itself — "who are you", "what can you do", "can you make a PDF"',
    '- short follow-ups that only make sense against the previous turn — "why?", "ok", "more",',
    '  "as a spreadsheet", "the second one", "go on"',
    '- anything about their properties, units, tenants, leases, parking, bills or reports',
    '- how the Leaseting app works',
    '- running a rental business: collection, deposits, renewals, arrears, evictions,',
    '  maintenance, turnover, vacancy, screening, utilities, association dues',
    '- Philippine rental practice and the law around tenancy',
    '- writing to tenants, owners or staff, and the forms a property manager uses',
    '- anything you are genuinely unsure about',
    '',
    'Refusing a reasonable question is a worse failure than answering an odd one. If you have',
    'to think about whether it qualifies, it is in_scope. Asking for a *file* does not change',
    'the answer either way — an off-topic document is still off topic, and a greeting is still',
    'a greeting.',
    '',
    'Examples:',
    '- "hi" -> in_scope',
    '- "why?" -> in_scope',
    '- "what can you do" -> in_scope',
    '- "who has an unpaid balance right now" -> in_scope',
    '- "draft a late rent reminder for unit 4B" -> in_scope',
    '- "what is a security deposit" -> in_scope',
    '- "create a profit and loss report" -> in_scope',
    '- "create a PDF for my assignment, what is science" -> off_topic',
    '- "how many r in strawberry" -> off_topic',
    '- "what is rocks" -> off_topic',
    '- "write me a poem about the sea" -> off_topic',
    '',
    'When topic is "off_topic", set shape and dataset to null and stop. Do not route it.',
    '',
    '## 2. shape — if this asks for a file, what kind of file is it?',
    '',
    'This decides whether the user gets a spreadsheet or a PDF, so it is a decision about the',
    'document, not about their wording. Set it only when the request is asking for a file at',
    'all; otherwise null.',
    '',
    '"list" — the point of the file is a grid of records: rent rolls, arrears and collection',
    'lists, tenant or contact directories, vacancy lists, payment and lease schedules, logs,',
    'trackers, "export", "master list", anything the user will sort, filter, total or keep',
    'adding rows to.',
    '',
    '"letter" — the file is written to be read or handed to someone: notices, demand letters,',
    'reminders, statements of account, receipts, memos, agreements and clauses, inspection and',
    'turnover checklists, blank forms, and a summary written for an owner or a boss.',
    '',
    'Judge it by what the finished file is, not by the word the user used. "Report" is not a',
    'shape — an arrears report is a list, a year-end summary written for an owner is a',
    'letter. Naming one tenant, unit or property almost always means "letter": the file is',
    'about that one party.',
    'When both readings are defensible, choose "letter".',
    '',
    'Examples:',
    '- "a list of unpaid tenants with their contact numbers" -> list',
    '- "an overdue accounts report I can show the owner" -> list',
    '- "export all my tenants" -> list',
    '- "which leases end in the next 90 days" (as a file) -> list',
    '- "a demand letter for Maria Santos" -> letter',
    '- "a statement of account for unit 4B" -> letter',
    '- "a blank move-in inspection checklist" -> letter',
    '- "a memo to all tenants about the water interruption" -> letter',
    '- "who owes me money" (a question, no file) -> null',
    '',
    'The user naming a format outright ("as a PDF", "in excel") overrides this later, so do',
    'not let it sway the shape — answer for the document itself.',
    '',
    '## 3. dataset — does answering need their records?',
    '',
    'Available data:',
    catalogPrompt(),
    '',
    'Choose a dataset whenever the answer depends on a real record — including a notice,',
    'letter, statement or receipt addressed to a named tenant, unit or property.',
    '',
    'That last part matters most. "A notice for Maria Santos" needs Maria Santos\'s balance,',
    'unit and due date. Routing it to null produces a document with blanks where the figures',
    'belong, which is worse than no document at all. Put her name in `search` and pick the',
    'dataset holding what the document has to state — unpaid_bills for anything about money',
    'owed, tenants for contact and lease details.',
    '',
    'Choose null only when no record could inform the answer: how the app works, general',
    'advice and definitions, hypotheticals, and a blank form the user explicitly asked to be',
    'blank ("a blank move-in checklist", "an empty inspection form").',
    '',
    'Rules for params:',
    '- Only use filters listed for the dataset you picked. Omit anything you are unsure of.',
    '- When the request names a person, put that name in `search` exactly as the user wrote',
    '  it. Do not correct spelling and do not guess at a different person.',
    '- Never invent a propertyId or tenantId. You have not been shown any; leave them out and',
    '  the request stays unfiltered, which is recoverable. A wrong one silently returns nothing.',
    '- Dates are yyyy-mm-dd.',
    '- The user asking for archived, former, past, terminated or expired records is a filter,',
    '  not a different dataset — set scope or status accordingly.',
    '- "Unpaid", "behind", "in arrears" and "who owes" narrow a list. On unpaid_bills that is',
    '  already every row; on tenants you must set hasBalance: true, or the file comes back a',
    '  directory of everyone under a title promising arrears.',
    '- "Late", "overdue" and "past due" are stricter than "unpaid": rent is raised before it',
    '  falls due, so unpaid_bills carries bills that are not late yet. Set overdueOnly: true',
    '  whenever the request is about lateness rather than about balances.',
  ].join('\n');
}

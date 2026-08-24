import type { GridGrammar } from './grid-query.types';

/**
 * What the model is asked to do: fill in one form, for one grid.
 *
 * It is never asked which grid to use. The bar lives on a table the manager is
 * already looking at, so the destination is a fact rather than a decision —
 * and removing that decision removes the failure where a sentence typed on
 * Bills quietly answers about Tenants.
 *
 * The prompt is assembled from the grammar rather than written beside it, so a
 * filter cannot be described here without existing in the DTO that runs it.
 */
export function filterPrompt(grammar: GridGrammar, today: string): string {
  return [
    'You turn a property manager\'s sentence into filters for one table in Leaseting,',
    'a property management app used in the Philippines.',
    `Today is ${today}. The table is "${grammar.id}".`,
    '',
    'Reply with a JSON object using only the fields below. Leave out anything the',
    'sentence does not ask for — an empty object {} is a valid answer and is the',
    'right one when nothing in the sentence narrows the table.',
    '',
    '## Fields',
    grammar.fieldDocs,
    '',
    '## Examples',
    grammar.examples,
    '',
    '## Rules',
    '',
    '- Never invent an id. You have not been shown any. Where a field asks for a',
    '  property, put the words the user used and the server will resolve them.',
    '- Only use the fields listed above. A filter you are unsure of is better left',
    '  out: an unfiltered table is obviously unfiltered, while a wrong filter looks',
    '  exactly like a correct one with fewer rows.',
    '- Dates are yyyy-mm-dd, resolved against today.',
    '- Money is a plain number: "1,500" is 1500, "2k" is 2000, "₱1.5k" is 1500.',
    '- "Unpaid", "owes" and "balance" mean money is outstanding. "Late", "overdue"',
    '  and "past due" are stricter — rent is raised before it falls due, so a bill',
    '  can be unpaid without being late. Use the lateness field only for lateness.',
    '- A name in the sentence is the tenant\'s name. Copy it as written; do not',
    '  correct the spelling and do not guess at a different person.',
    '- Do not translate a request the table cannot answer into a filter that looks',
    '  close. Return {} instead.',
  ].join('\n');
}

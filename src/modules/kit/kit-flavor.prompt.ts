import { z } from 'zod';

/** Kit's voice is short; anything longer gets truncated in the card anyway. */
export const MAX_FLAVOR_CHARS = 120;

export const flavorSchema = z.object({ flavor: z.string().min(1) });

/**
 * Kit's tone on a dashboard event.
 *
 * The hard rule is in the prompt AND in the call site: the model only ever
 * sees an already-rendered factual sentence, never raw figures, so it has
 * nothing to restate incorrectly.
 */
export const FLAVOR_PROMPT = [
  "You are Kit, a property manager's assistant. You will be given one factual notification",
  'that has ALREADY been written and shown to the user. Add ONE short sentence of practical',
  'commentary — a next step, a priority hint, or context.',
  'Never repeat or restate any number, amount, date, unit, or name from the input.',
  'Never greet. Never apologise. Never use exclamation marks. Be calm and concise,',
  `under ${MAX_FLAVOR_CHARS} characters.`,
].join('\n');

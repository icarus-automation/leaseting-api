import type { ToolCallRepairFunction, ToolSet } from 'ai';

import { unwrapJson } from './ai-json.util';

type ToolCall = Parameters<ToolCallRepairFunction<ToolSet>>[0]['toolCall'];

/** What models put in front of a tool's name: "functions.find", "tools.find". */
const NAME_PREFIX = /^(?:functions?|tools?)[.:]/;

/**
 * Fixes the slips a model makes when calling a tool that only change how the
 * call is written: a tool name in the wrong case or with a prefix, arguments
 * wrapped in a code fence or prose, or no arguments at all. Anything else is
 * left alone (null), so the SDK hands the error back to the model, which
 * corrects itself on the next step.
 */
export const repairToolCall: ToolCallRepairFunction<ToolSet> = ({ toolCall, tools }) =>
  Promise.resolve(repairedCall(toolCall, Object.keys(tools)));

export function repairedCall(toolCall: ToolCall, toolNames: readonly string[]): ToolCall | null {
  const toolName = matchToolName(toolCall.toolName, toolNames);
  if (!toolName) return null;

  const input = toolCall.input.trim() === '' ? '{}' : (unwrapJson(toolCall.input) ?? toolCall.input);
  if (toolName === toolCall.toolName && input === toolCall.input) return null;
  return { ...toolCall, toolName, input };
}

function matchToolName(name: string, toolNames: readonly string[]): string | null {
  if (toolNames.includes(name)) return name;
  const wanted = normalizeName(name);
  return toolNames.find((candidate) => normalizeName(candidate) === wanted) ?? null;
}

function normalizeName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(NAME_PREFIX, '')
    .replace(/[\s-]+/g, '_');
}

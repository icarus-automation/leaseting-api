import { repairedCall } from './ai-tool-repair.util';

const TOOLS = ['find', 'unit_history', 'read_records'];

function call(toolName: string, input: string) {
  return { type: 'tool-call' as const, toolCallId: 'call-1', toolName, input };
}

describe('repairedCall', () => {
  it('fixes a tool name written in another case or with a prefix', () => {
    expect(repairedCall(call('Find', '{"query":"101"}'), TOOLS)).toMatchObject({ toolName: 'find' });
    expect(repairedCall(call('functions.unit-history', '{"unit":"101"}'), TOOLS)).toMatchObject({
      toolName: 'unit_history',
    });
  });

  it('unwraps arguments wrapped in a code fence or prose', () => {
    const repaired = repairedCall(call('find', 'Here you go:\n```json\n{"query":"Santos"}\n```'), TOOLS);
    expect(repaired).toMatchObject({ toolName: 'find', input: '{"query":"Santos"}' });
  });

  it('reads missing arguments as an empty object', () => {
    expect(repairedCall(call('read_records', '  '), TOOLS)).toMatchObject({ input: '{}' });
  });

  it('leaves a call alone when there is nothing to fix, so the model hears the error', () => {
    expect(repairedCall(call('find', '{"query":42}'), TOOLS)).toBeNull();
    expect(repairedCall(call('delete_tenant', '{}'), TOOLS)).toBeNull();
  });
});

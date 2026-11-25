import {
  keepOnlyMention,
  mentionedResidentIds,
  mentionsAsText,
  readMentionTokens,
  rewriteMentions,
  writeMention,
} from './resident-mention.util';

const MARIA = 'c3a9d7e1-8b42-4f6c-a0d5-2e7b9c1f4a86';
const ACE = '9d2b4f61-7e3a-4c85-b1f0-8a6e2d5c3b47';

const message = `Create a notice of late payment for ${writeMention('Maria Santos', MARIA)} and ${writeMention('Ace Gabriel Pasiliao', ACE)}`;

describe('resident mention tokens', () => {
  it('writes a mention as a name with the resident id beside it', () => {
    expect(writeMention('Maria Santos', MARIA)).toBe(`@[Maria Santos](resident:${MARIA})`);
  });

  it('reads every mention in order, with its id', () => {
    expect(readMentionTokens(message)).toEqual([
      { name: 'Maria Santos', residentId: MARIA },
      { name: 'Ace Gabriel Pasiliao', residentId: ACE },
    ]);
  });

  it('lists each mentioned id once, lowercased', () => {
    const twice = `${writeMention('Maria Santos', MARIA.toUpperCase())} and ${writeMention('Maria', MARIA)}`;
    expect(mentionedResidentIds(twice)).toEqual([MARIA]);
  });

  it('reads as plain names, the way the user sees the message', () => {
    expect(mentionsAsText(message)).toBe(
      'Create a notice of late payment for Maria Santos and Ace Gabriel Pasiliao',
    );
  });

  it('leaves text that only looks like a mention alone', () => {
    const lookalikes = '@Maria Santos, [a link](https://example.com), @[Joy](resident:not-an-id)';
    expect(readMentionTokens(lookalikes)).toEqual([]);
    expect(mentionsAsText(lookalikes)).toBe(lookalikes);
  });

  it('strips brackets and line breaks from a name so the token still parses', () => {
    const token = writeMention('Maria [Mia]\nSantos', MARIA);
    expect(readMentionTokens(token)).toEqual([{ name: 'Maria Mia Santos', residentId: MARIA }]);
  });

  it('rewrites each name with the one on record and keeps unknown ids as sent', () => {
    const sent = `${writeMention('Joy Mendoza', MARIA)} and ${writeMention('Ace', ACE)}`;
    const rewritten = rewriteMentions(sent, (id) => (id === MARIA ? 'Maria Santos' : undefined));
    expect(rewritten).toBe(`${writeMention('Maria Santos', MARIA)} and ${writeMention('Ace', ACE)}`);
  });

  it('keeps one tenant’s mention and turns the others into names', () => {
    expect(keepOnlyMention(message, ACE)).toBe(
      `Create a notice of late payment for Maria Santos and ${writeMention('Ace Gabriel Pasiliao', ACE)}`,
    );
  });
});

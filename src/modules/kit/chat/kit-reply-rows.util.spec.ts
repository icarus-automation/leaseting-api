import { fixtureDataset, fixtureRow } from '../data/dataset-fixture';
import { namesPerson, rowsUsedByReply } from './kit-reply-rows.util';

const columns = fixtureDataset.columns;

describe('rowsUsedByReply', () => {
  const maria = fixtureRow({ residentName: 'Maria Santos', balance: 12_500 });
  const ana = fixtureRow({ residentName: 'Ana Reyes', balance: 1_500 });
  const juan = fixtureRow({ residentName: 'Juan Dela Cruz', balance: 3_000 });

  it('keeps only the rows the reply names', () => {
    const reply = 'Ana Reyes paid ₱1,500.00 on Jul 5, 2026.';
    expect(rowsUsedByReply(reply, [maria, ana, juan], columns)).toEqual([ana]);
  });

  it('uses none when the reply names no record, as a draft with placeholders does', () => {
    const reply = 'Hi [Tenant name], this is a friendly reminder that your rent of [Amount] is overdue.';
    expect(rowsUsedByReply(reply, [maria, ana, juan], columns)).toEqual([]);
  });

  it('reads names through Markdown emphasis and any letter case', () => {
    expect(rowsUsedByReply('**maria santos** owes the most.', [maria, ana], columns)).toEqual([maria]);
  });

  it('does not read a longer name as a shorter one', () => {
    const ana2 = fixtureRow({ residentName: 'Anabel Cruz' });
    expect(rowsUsedByReply('Anabel Cruz is late.', [ana2, fixtureRow({ residentName: 'Ana' })], columns)).toEqual([ana2]);
  });

  describe('when several rows share a name', () => {
    const july = fixtureRow({ residentName: 'Maria Santos', dueDate: new Date('2026-07-05'), balance: 1_000 });
    const august = fixtureRow({ residentName: 'Maria Santos', dueDate: new Date('2026-08-05'), balance: 2_000 });

    it('keeps the one whose amount or date the reply states', () => {
      expect(rowsUsedByReply('Maria Santos still owes ₱2,000.00.', [july, august], columns)).toEqual([august]);
      expect(rowsUsedByReply('Maria Santos has a bill due July 5.', [july, august], columns)).toEqual([july]);
    });

    it('keeps all of them when the reply states their total or no detail', () => {
      expect(rowsUsedByReply('Maria Santos owes ₱3,000.00 in all.', [july, august], columns)).toEqual([july, august]);
      expect(rowsUsedByReply('Maria Santos is behind.', [july, august], columns)).toEqual([july, august]);
    });

    it('does not read Jul 1 into Jul 15', () => {
      const first = fixtureRow({ residentName: 'Maria Santos', dueDate: new Date('2026-07-01'), balance: 100 });
      const mid = fixtureRow({ residentName: 'Maria Santos', dueDate: new Date('2026-07-15'), balance: 900 });
      expect(rowsUsedByReply('Maria Santos has a bill due Jul 15.', [first, mid], columns)).toEqual([mid]);
    });
  });

  it('finds a row by its unit when it has no name in the reply', () => {
    const unit = { ...fixtureRow({ residentName: '' }), unitNo: '4B' };
    expect(rowsUsedByReply('Unit 4B is vacant.', [unit], columns)).toEqual([unit]);
    expect(rowsUsedByReply('Unit 4B-1 is vacant.', [unit], columns)).toEqual([]);
  });
});

describe('namesPerson', () => {
  it('matches the whole name only', () => {
    expect(namesPerson('Did you mean **Ana Reyes**?', 'Ana Reyes')).toBe(true);
    expect(namesPerson('Anabel Reyes paid.', 'Ana')).toBe(false);
  });
});

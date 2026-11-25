import type { NamedResident } from './resident-lookup';
import { pickNamedResidents } from './resident-match.util';

const named = (id: string, name: string, unitNo: string, isArchived = false): NamedResident => ({
  id,
  name,
  unitNo,
  propertyName: unitNo.startsWith('A') ? 'Lakeview Residences' : 'Brickstone Boarding House',
  isArchived,
});

const brickstoneMaria = named('maria-102', 'Maria Santos', '102');
const lakeviewMaria = named('maria-a1', 'Maria Santos', 'A1');
const mariaClara = named('maria-clara', 'Maria Clara Reyes', '104');
const formerPedro = named('pedro', 'Pedro Santos', '101', true);

const single = { single: true, recentResidentIds: [] };
const list = { single: false, recentResidentIds: [] };

describe('pickNamedResidents', () => {
  it('reports no match when nobody in scope has the name', () => {
    expect(pickNamedResidents([], 'Felix Aguilar', single)).toEqual({ kind: 'no_match' });
  });

  it('settles a name that exactly one tenant has', () => {
    expect(pickNamedResidents([brickstoneMaria, mariaClara], 'maria santos', single)).toEqual({
      kind: 'found',
      residents: [{ id: 'maria-102', name: 'Maria Santos', unitNo: '102', propertyName: 'Brickstone Boarding House' }],
    });
  });

  it('asks which one when two tenants share the exact name, for a letter or a list alike', () => {
    for (const options of [single, list]) {
      const pick = pickNamedResidents([brickstoneMaria, lakeviewMaria, mariaClara], 'Maria Santos', options);
      expect(pick.kind).toBe('ambiguous');
      if (pick.kind !== 'ambiguous') return;
      expect(pick.candidates.map((candidate) => candidate.unitNo)).toEqual(['102', 'A1']);
    }
  });

  it('settles a tie with the tenant mentioned earlier in the conversation', () => {
    const pick = pickNamedResidents([brickstoneMaria, lakeviewMaria], 'Maria Santos', {
      single: true,
      recentResidentIds: ['maria-a1'],
    });
    expect(pick).toMatchObject({ kind: 'found', residents: [{ id: 'maria-a1', unitNo: 'A1' }] });
  });

  it('still asks when both same-name tenants were mentioned earlier', () => {
    const pick = pickNamedResidents([brickstoneMaria, lakeviewMaria], 'Maria Santos', {
      single: true,
      recentResidentIds: ['maria-102', 'maria-a1'],
    });
    expect(pick.kind).toBe('ambiguous');
  });

  it('asks about a partial name that fits several tenants when the request is about one', () => {
    const pick = pickNamedResidents([brickstoneMaria, mariaClara], 'Maria', single);
    expect(pick.kind).toBe('ambiguous');
  });

  it('keeps everyone a partial name fits when it narrows a list, archived tenants too', () => {
    const pick = pickNamedResidents([brickstoneMaria, lakeviewMaria, formerPedro], 'Santos', list);
    expect(pick).toMatchObject({ kind: 'found' });
    if (pick.kind !== 'found') return;
    expect(pick.residents.map((resident) => resident.id)).toEqual(['maria-102', 'maria-a1', 'pedro']);
  });

  it('prefers a current tenant over a former one for a letter', () => {
    const pick = pickNamedResidents([named('juan-old', 'Juan Cruz', '101', true), named('juan', 'Juan Dela Cruz', '105')], 'Juan', single);
    expect(pick).toMatchObject({ kind: 'found', residents: [{ id: 'juan' }] });
  });

  it('falls back to a former tenant when no current one has the name', () => {
    const pick = pickNamedResidents([formerPedro], 'Pedro Santos', single);
    expect(pick).toMatchObject({ kind: 'found', residents: [{ id: 'pedro' }] });
  });

  it('never hands back the archived flag, only the tenant', () => {
    const pick = pickNamedResidents([formerPedro], 'Pedro Santos', single);
    if (pick.kind !== 'found') throw new Error('expected a tenant');
    expect(pick.residents[0]).not.toHaveProperty('isArchived');
  });
});

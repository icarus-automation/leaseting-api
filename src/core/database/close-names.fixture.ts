interface PersonRow {
  id: string;
  name: string;
  email: string | null;
}

/**
 * The raw-query half of a fake tenant client, for specs of a search that also looks up
 * close names. `people` stand in for the candidates Postgres would return for every word,
 * so close-match.util still decides which are close. test/db covers the SQL itself.
 */
export function closeNameQueries(people: () => PersonRow[] = () => []) {
  return {
    $executeRaw: jest.fn(() => Promise.resolve(1)),
    $queryRaw: jest.fn(() => Promise.resolve(people())),
    $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  };
}

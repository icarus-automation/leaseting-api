import { DOCUMENT_TTL_MS, KitDocumentStoreService } from './kit-document-store.service';

const START = Date.parse('2026-08-15T09:00:00Z');

const file = (id: string, userId = 'user-1', sizeBytes = 1024) => ({
  bytes: Buffer.alloc(sizeBytes, id.charCodeAt(0)),
  fileName: `${id}.pdf`,
  contentType: 'application/pdf',
  userId,
});

describe('KitDocumentStoreService', () => {
  let store: KitDocumentStoreService;
  let now: number;

  beforeEach(() => {
    now = START;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    store = new KitDocumentStoreService();
  });

  afterEach(() => jest.restoreAllMocks());

  it('hands a file back to the user who asked for it', () => {
    store.storeDocument('doc-1', file('doc-1'));
    expect(store.readDocument('doc-1', 'user-1')).toMatchObject({
      fileName: 'doc-1.pdf',
      contentType: 'application/pdf',
    });
  });

  it('reports the expiry it granted', () => {
    expect(store.storeDocument('doc-1', file('doc-1'))).toEqual(new Date(START + DOCUMENT_TTL_MS));
  });

  it('withholds a file from a different user', () => {
    store.storeDocument('doc-1', file('doc-1', 'user-1'));
    expect(store.readDocument('doc-1', 'user-2')).toBeNull();
  });

  it('answers the same way for missing and forbidden, so a probe learns nothing', () => {
    store.storeDocument('doc-1', file('doc-1', 'user-1'));
    expect(store.readDocument('doc-1', 'user-2')).toBeNull();
    expect(store.readDocument('doc-404', 'user-2')).toBeNull();
  });

  it('keeps a file right up to its expiry', () => {
    store.storeDocument('doc-1', file('doc-1'));
    now = START + DOCUMENT_TTL_MS - 1;
    expect(store.readDocument('doc-1', 'user-1')).not.toBeNull();
  });

  it('drops a file the moment it lapses', () => {
    store.storeDocument('doc-1', file('doc-1'));
    now = START + DOCUMENT_TTL_MS;
    expect(store.readDocument('doc-1', 'user-1')).toBeNull();
  });

  it('sweeps lapsed files without waiting for anyone to ask', () => {
    store.storeDocument('doc-1', file('doc-1'));
    store.storeDocument('doc-2', file('doc-2'));
    now = START + DOCUMENT_TTL_MS + 1;
    store.sweep();

    // Back inside the window, but the bytes are already gone.
    now = START;
    expect(store.readDocument('doc-1', 'user-1')).toBeNull();
    expect(store.readDocument('doc-2', 'user-1')).toBeNull();
  });

  it('leaves live files alone when sweeping', () => {
    store.storeDocument('doc-old', file('doc-old'));
    now = START + DOCUMENT_TTL_MS - 1_000;
    store.storeDocument('doc-new', file('doc-new'));
    now = START + DOCUMENT_TTL_MS + 1;
    store.sweep();

    expect(store.readDocument('doc-old', 'user-1')).toBeNull();
    expect(store.readDocument('doc-new', 'user-1')).not.toBeNull();
  });

  it('evicts the oldest entry once the count cap is passed', () => {
    for (let index = 0; index < 41; index += 1) store.storeDocument(`doc-${index}`, file(`doc-${index}`));

    expect(store.readDocument('doc-0', 'user-1')).toBeNull();
    expect(store.readDocument('doc-40', 'user-1')).not.toBeNull();
  });

  it('evicts on total size, not just count', () => {
    // Three 40MB files exceed the 96MB ceiling; the first one has to go.
    const large = 40 * 1024 * 1024;
    store.storeDocument('doc-a', file('doc-a', 'user-1', large));
    store.storeDocument('doc-b', file('doc-b', 'user-1', large));
    store.storeDocument('doc-c', file('doc-c', 'user-1', large));

    expect(store.readDocument('doc-a', 'user-1')).toBeNull();
    expect(store.readDocument('doc-b', 'user-1')).not.toBeNull();
    expect(store.readDocument('doc-c', 'user-1')).not.toBeNull();
  });

  it('does not double-count a re-put id', () => {
    const large = 40 * 1024 * 1024;
    store.storeDocument('doc-a', file('doc-a', 'user-1', large));
    store.storeDocument('doc-a', file('doc-a', 'user-1', large));
    store.storeDocument('doc-b', file('doc-b', 'user-1', large));

    // Only 80MB is actually held, so nothing should have been evicted.
    expect(store.readDocument('doc-a', 'user-1')).not.toBeNull();
    expect(store.readDocument('doc-b', 'user-1')).not.toBeNull();
  });

  it('forgets a removed file', () => {
    store.storeDocument('doc-1', file('doc-1'));
    store.removeDocument('doc-1');
    expect(store.readDocument('doc-1', 'user-1')).toBeNull();
  });
});

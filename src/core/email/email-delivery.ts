import { AsyncLocalStorage } from 'node:async_hooks';

type PendingSend = () => Promise<void>;

const pendingSends = new AsyncLocalStorage<PendingSend[]>();

/**
 * While `deliverAfterCommit` is running, a send waits here instead of leaving.
 * A throw drops the list, because this function never reaches the flush.
 */
export function enqueueSend(send: PendingSend): boolean {
  const queue = pendingSends.getStore();
  if (!queue) return false;
  queue.push(send);
  return true;
}

/** Runs `work`, then sends what it queued. A throw sends nothing. */
export async function deliverAfterCommit<T>(work: () => Promise<T>): Promise<T> {
  const queue: PendingSend[] = [];
  const result = await pendingSends.run(queue, work);
  for (const send of queue) await send();
  return result;
}

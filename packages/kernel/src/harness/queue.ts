// A single-consumer async queue: how process output and run events are handed from callbacks to
// an async iterator. Moved from proc.ts, which re-exports it.

type QueueNode<T> = { ev: T; next: QueueNode<T> | null };

/** Single-consumer async queue. `put` after `close` is ignored; the iterable ends once drained and closed. */
export interface EventQueue<T> {
  put(ev: T): void;
  close(): void;
  iterable: AsyncGenerator<T, void>;
}

export function eventQueue<T = unknown>(): EventQueue<T> {
  let head: QueueNode<T> | null = null;
  let tail: QueueNode<T> | null = null;
  let closed = false;
  let wake: (() => void) | null = null;
  const signal = () => {
    if (!wake) return;
    const w = wake;
    wake = null;
    w();
  };
  async function* drain(): AsyncGenerator<T, void> {
    for (;;) {
      if (head) {
        const node: QueueNode<T> = head;
        head = node.next;
        if (!head) tail = null;
        yield node.ev;
      } else if (closed) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    }
  }
  return {
    put(ev: T) {
      if (closed) return;
      const node: QueueNode<T> = { ev, next: null };
      if (tail) tail.next = node;
      else head = node;
      tail = node;
      signal();
    },
    close() {
      closed = true;
      signal();
    },
    iterable: drain(),
  };
}

// A queue read as an async iterable, for the streams the talker writes: the Responses frames to
// ElevenLabs, and the page's events. One reader. Pushes after `end` are dropped; a reader that
// stops early (`return`) ends it too.
export interface Queue<T> {
  /** The reader. Call once. */
  read(): AsyncGenerator<T>;
  push(item: T): void;
  end(): void;
  readonly ended: boolean;
}

export function createQueue<T>(): Queue<T> {
  const items: T[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  async function* read(): AsyncGenerator<T> {
    try {
      for (;;) {
        if (items.length) {
          yield items.shift()!;
          continue;
        }
        if (ended) return;
        await new Promise<void>((r) => (wake = r));
      }
    } finally {
      ended = true;
      items.length = 0;
    }
  }
  return {
    read,
    push(item) {
      if (ended) return;
      items.push(item);
      poke();
    },
    end() {
      ended = true;
      poke();
    },
    get ended() {
      return ended;
    },
  };
}

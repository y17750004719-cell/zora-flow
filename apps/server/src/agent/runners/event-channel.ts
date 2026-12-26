export class AsyncPushChannel<T> {
  private readonly queue: T[] = [];
  private wake: (() => void) | undefined;
  private closed = false;
  private failure: { error: unknown } | undefined;

  push(event: T) {
    if (this.closed) return;
    this.queue.push(event);
    this.wake?.();
  }

  close(failure?: { error: unknown }) {
    if (this.closed) return;
    this.closed = true;
    this.failure = failure;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      for (const event of this.queue.splice(0)) yield event;
      if (this.queue.length) continue;
      if (this.closed) break;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = undefined;
    }
    if (this.failure) throw this.failure.error;
  }
}

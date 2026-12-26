export class AccountActivity {
  private readonly counts = new Map<string, number>();
  private readonly locked = new Set<string>();
  private key(agentId: string, accountId: string) {
    return `${agentId}:${accountId}`;
  }
  acquire(agentId: string, accountId: string) {
    const key = this.key(agentId, accountId);
    if (this.locked.has(key)) throw new Error("Account is being removed");
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.counts.get(key) ?? 1) - 1;
      if (count) this.counts.set(key, count);
      else this.counts.delete(key);
    };
  }
  lock(agentId: string, accountId: string) {
    const key = this.key(agentId, accountId);
    if (this.locked.has(key) || this.counts.has(key))
      throw new Error("Account is in use");
    this.locked.add(key);
    return () => {
      this.locked.delete(key);
    };
  }
}

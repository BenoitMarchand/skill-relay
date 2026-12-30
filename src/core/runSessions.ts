/** Which of the Agent's sessions belongs to which Workflow Run. A Run has at most one, and a session at most one Run. */
export class RunSessions {
  /** By Run id. */
  private readonly own = new Map<string, string>();
  /** Undefined as long as there is no telling. */
  private open: Set<string> | undefined;

  constructor(
    /** Whether there is still work to do in this Run. A finished or deleted one gives its session up. */
    private readonly isUnderWay: (runId: string) => boolean,
    /** Called for each Run that loses its session, whether it gets another one or not. */
    private readonly onLost: (runId: string) => void,
    /** Called whenever `links` may have changed. */
    private readonly onChange: () => void,
  ) {}

  runOf(session: string): string | undefined {
    return [...this.own].find(([runId, own]) => own === session && this.isUnderWay(runId))?.[0];
  }

  /** Like `runOf`, but also finds a Run that is finished, as long as no other one has taken the session. */
  lastRunOf(session: string): string | undefined {
    return [...this.own].find(([, own]) => own === session)?.[0];
  }

  /** The Run's own session, even one that has ended. */
  of(runId: string): string | undefined {
    return this.own.get(runId);
  }

  /** Whether the Run takes the next session where the user starts one of its Skills. */
  needsOne(runId: string): boolean {
    const own = this.own.get(runId);
    return own === undefined || this.open?.has(own) === false;
  }

  /** The Runs whose session is known to be open and that still have work to do. */
  withOpenSession(): string[] {
    return [...this.own].flatMap(([runId, own]) => (this.open?.has(own) && this.isUnderWay(runId) ? [runId] : []));
  }

  /** These are all the sessions that are open now. */
  nowOpen(sessions: string[]): void {
    this.open = new Set(sessions);
  }

  links(): [runId: string, session: string][] {
    return [...this.own];
  }

  /** Adds links of an earlier time. Those made since then win. */
  restore(links: [runId: string, session: string][]): void {
    const taken = new Set(this.own.values());
    for (const [runId, session] of links) {
      if (this.own.has(runId) || taken.has(session)) continue;
      this.own.set(runId, session);
      taken.add(session);
    }
  }

  /** Both lose what they were linked to before. */
  link(runId: string, session: string): void {
    if (this.own.get(runId) === session) return;
    for (const [other, own] of [...this.own]) {
      if (other !== runId && own !== session) continue;
      this.own.delete(other);
      this.onLost(other);
    }
    this.own.set(runId, session);
    // Until the next word about which ones are open, it would count as ended.
    this.open?.add(session);
    this.onChange();
  }

  unlink(runId: string): void {
    if (!this.own.delete(runId)) return;
    this.onLost(runId);
    this.onChange();
  }
}

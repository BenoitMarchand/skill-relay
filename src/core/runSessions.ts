/** Which of the Agent's sessions belongs to which Workflow Run. A Run has at most one, and a session at most one Run. */
export class RunSessions {
  /** By Run id. */
  private readonly own = new Map<string, string>();
  /** By Run id: the session last heard from while the Run was active and the session belonged to none. */
  private readonly heard = new Map<string, string>();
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

  /** The Run's own session, even one that has ended. */
  of(runId: string): string | undefined {
    return this.own.get(runId);
  }

  /** Whether the Run takes the next session where the user starts one of its Skills. */
  needsOne(runId: string): boolean {
    const own = this.own.get(runId);
    return own === undefined || this.open?.has(own) === false;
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

  /** Something happened in this session, which belongs to no Run, while this Run was the active one. */
  heardFrom(session: string, activeRunId: string): void {
    this.heard.set(activeRunId, session);
  }

  /** Where to start a Skill for a Run without a session, if known, and the sessions that are not to be used for it. */
  placeFor(runId: string): { session?: string; avoid: string[] } {
    const heard = this.heard.get(runId);
    return {
      session: heard !== undefined && this.runOf(heard) === undefined ? heard : undefined,
      avoid: [...this.own].flatMap(([other, own]) => (other !== runId && this.isUnderWay(other) ? [own] : [])),
    };
  }
}

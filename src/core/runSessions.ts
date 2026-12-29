/** Which of the Agent's sessions belongs to which Workflow Run. A Run has at most one, and a session at most one Run. */
export class RunSessions {
  /** By Run id. */
  private readonly own = new Map<string, string>();
  /** By Run id: the session last heard from while the Run was active and the session belonged to none. */
  private readonly heard = new Map<string, string>();

  constructor(
    /** Whether there is still work to do in this Run. A finished or deleted one gives its session up. */
    private readonly isUnderWay: (runId: string) => boolean,
    /** Called for each Run that loses its session, whether it gets another one or not. */
    private readonly onLost: (runId: string) => void,
  ) {}

  runOf(session: string): string | undefined {
    return [...this.own].find(([runId, own]) => own === session && this.isUnderWay(runId))?.[0];
  }

  has(runId: string): boolean {
    return this.own.has(runId);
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
  }

  /** Something happened in this session, which belongs to no Run, while this Run was the active one. */
  heardFrom(session: string, activeRunId: string): void {
    this.heard.set(activeRunId, session);
  }

  /** Where to start a Skill for this Run, if known, and the sessions that are not to be used for it. */
  placeFor(runId: string): { session?: string; avoid: string[] } {
    const heard = this.heard.get(runId);
    return {
      session: this.own.get(runId) ?? (heard !== undefined && this.runOf(heard) === undefined ? heard : undefined),
      avoid: [...this.own].flatMap(([other, own]) => (other !== runId && this.isUnderWay(other) ? [own] : [])),
    };
  }
}

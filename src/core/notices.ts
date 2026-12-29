interface Notice {
  text: string;
  /** The notice goes once the user writes to this session of the Agent, or to any when none is given. */
  session?: string;
  /** The notice goes once the Agent runs, too. */
  untilRunning?: boolean;
  /** The Step that the user can start in a new session instead. */
  newSessionFor?: string;
}

/** What the user should know about something meant for the Agent, for each Workflow Run. */
export class Notices {
  private readonly byRun = new Map<string, Notice>();

  set(runId: string, text: string, options: Omit<Notice, "text"> = {}): void {
    this.byRun.set(runId, { text, ...options });
  }

  agentRuns(): void {
    for (const [runId, { untilRunning }] of this.byRun) if (untilRunning) this.byRun.delete(runId);
  }

  clear(runId: string): void {
    this.byRun.delete(runId);
  }

  userWrote(session: string): void {
    for (const [runId, notice] of this.byRun) {
      if (notice.session === undefined || notice.session === session) this.byRun.delete(runId);
    }
  }

  get(runId: string): Notice | undefined {
    return this.byRun.get(runId);
  }
}

interface Notice {
  text: string;
  /** The notice goes once the user writes to this session of the Agent, or to any when none is given. */
  session?: string;
  /**
   * What settles it: that the Agent runs, that the start under way is over, or that the Run gets a session or leaves its Step.
   * For the last two, writing to the Agent doesn't.
   */
  until?: "running" | "started" | "session";
  /** The Step that the user can start in a new session instead. */
  newSessionFor?: string;
}

/** What the user should know about each Workflow Run, mostly about something meant for the Agent. */
export class Notices {
  private readonly byRun = new Map<string, Notice>();

  set(runId: string, text: string, options: Omit<Notice, "text"> = {}): void {
    this.byRun.set(runId, { text, ...options });
  }

  agentRuns(): void {
    for (const [runId, { until }] of this.byRun) if (until === "running") this.byRun.delete(runId);
  }

  startIsOver(): void {
    for (const [runId, { until }] of this.byRun) if (until === "started") this.byRun.delete(runId);
  }

  /** Call when the Run has got a session or leaves its Step. */
  needsNoSession(runId: string): void {
    if (this.byRun.get(runId)?.until === "session") this.byRun.delete(runId);
  }

  clear(runId: string): void {
    this.byRun.delete(runId);
  }

  /** What was to be done in one session is to be done in the other from now on. */
  sessionReplaced(from: string, session: string): void {
    for (const notice of this.byRun.values()) if (notice.session === from) notice.session = session;
  }

  userWrote(session: string): void {
    for (const [runId, notice] of this.byRun) {
      if (notice.until === "started" || notice.until === "session") continue;
      if (notice.session === undefined || notice.session === session) this.byRun.delete(runId);
    }
  }

  get(runId: string): Notice | undefined {
    return this.byRun.get(runId);
  }
}

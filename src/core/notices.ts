/** What the user should know about something meant for the Agent, for each Workflow Run. */
export class Notices {
  private readonly byRun = new Map<string, { text: string; session?: string }>();

  /** The notice goes once the user writes to this session of the Agent, or to any when none is given. */
  set(runId: string, text: string, session?: string): void {
    this.byRun.set(runId, { text, session });
  }

  clear(runId: string): void {
    this.byRun.delete(runId);
  }

  userWrote(session: string): void {
    for (const [runId, notice] of this.byRun) {
      if (notice.session === undefined || notice.session === session) this.byRun.delete(runId);
    }
  }

  get(runId: string): string | undefined {
    return this.byRun.get(runId)?.text;
  }
}

import type { Translate } from "./translate";

/** For a launch that isn't confirmed in time, with what was meant for the Agent on the clipboard. */
export const pasteOnceItRuns = (translate: Translate, agentName: string): string =>
  translate(
    "{0} has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. Your request is on the clipboard: paste it once {0} runs",
    agentName,
  );

/** What the user should know about something meant for the Agent, for each Workflow Run. */
export class Notices {
  private readonly byRun = new Map<string, { text: string; session?: string; untilRunning?: boolean }>();

  /** The notice goes once the user writes to this session of the Agent, or to any when none is given. */
  set(runId: string, text: string, session?: string): void {
    this.byRun.set(runId, { text, session });
  }

  /** The notice goes once the Agent runs, too. */
  setUntilRunning(runId: string, text: string): void {
    this.byRun.set(runId, { text, untilRunning: true });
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

  get(runId: string): string | undefined {
    return this.byRun.get(runId)?.text;
  }
}

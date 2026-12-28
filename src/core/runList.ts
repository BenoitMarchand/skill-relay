import { stepName } from "./skillPack";
import type { Translate } from "./translate";
import { positionOf, type LoadedRun, type MatchedRun, type RunPosition } from "./workflowRun";

/** A Workflow Run as the list of Runs shows it. */
export interface RunSummary {
  id: string;
  title: string;
  /** Where the Run stands. */
  status: string;
  ticket?: string;
  /** Missing when the Run's file can't be read. */
  startedAt?: string;
}

/** Newest first, and those whose file can't be read last. */
export function listRuns(
  runs: Map<string, LoadedRun>,
  match: (run: LoadedRun) => MatchedRun,
  translate: Translate,
): RunSummary[] {
  const summaries = [...runs].map(([id, loaded]): RunSummary => {
    const { ticket, startedAt } = loaded.ok ? loaded.run : {};
    const details = { ...(ticket && { ticket }), ...(startedAt && { startedAt }) };
    const matched = match(loaded);
    if (!matched.ok) return { id, title: id, status: translate("Can't be opened"), ...details };

    const status = statusAt(positionOf(matched.run, matched.workflow), translate);
    return { id, title: translate(matched.workflow.title), status, ...details };
  });
  const time = ({ startedAt }: RunSummary) => (startedAt ? Date.parse(startedAt) : 0);
  return summaries.sort((a, b) => time(b) - time(a) || a.id.localeCompare(b.id));
}

function statusAt(position: RunPosition, translate: Translate): string {
  if (position.at === "step") return stepName(position.step, translate);
  return position.at === "branch" ? translate("Path to choose") : translate("Finished");
}

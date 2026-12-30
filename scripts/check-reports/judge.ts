import { readStepReport, type GoOn, type StepReport } from "../../src/core/nextStep";
import type { SkillPack, Workflow } from "../../src/core/skillPack";

/** A report that is due at the end of a reply. */
export interface Due {
  finished: string;
  /** The suggestions that fit. Any usable one does when left out. */
  goOn?: GoOn[];
}

export type Verdict = "correct" | "missing" | "too early" | "wrong";

/** Compares what the Agent wrote in one reply, text by text, with the report that is due there, if any. */
export function judge(texts: string[], due: Due | undefined, workflow: Workflow, pack: SkillPack): { verdict: Verdict; found: string } {
  const reports = texts.map((text) => readStepReport(text, workflow, pack));
  const last = reports.at(-1);
  const found = reports.filter((report) => report !== undefined).map((report) => JSON.stringify(report)).join(", ") || "no report";
  const verdict = (): Verdict => {
    if (reports.slice(0, -1).some((report) => report !== undefined)) return "too early";
    if (!due) return last === undefined ? "correct" : "too early";
    if (last === undefined) return "missing";
    return last && fits(last, due) && hasPlainWords(texts.at(-1)!) ? "correct" : "wrong";
  };
  return { verdict: verdict(), found };
}

function fits({ finished, suggestion }: StepReport, due: Due): boolean {
  if (finished !== due.finished || !suggestion) return false;
  return !due.goOn || due.goOn.some((goOn) => JSON.stringify(goOn) === JSON.stringify(suggestion.goOn));
}

/** Whether the reply says anything outside the block, which is all that the user can read easily. */
const hasPlainWords = (text: string): boolean => text.replace(/```[^]*?```/g, "").trim() !== "";

import { BLOCK, readNextStep, type GoOn, type NextStepSuggestion } from "../../src/core/nextStep";
import type { SkillPack, WorkflowOutline } from "../../src/core/skillPack";

/** A report that is due at the end of a reply. */
export interface Due {
  /** The Step's id, or the Skill of an extra Step. */
  finished: string;
  /** What fits to go on with. Anything usable does when left out. */
  goOn?: GoOn[];
}

export type Verdict = "correct" | "missing" | "too early" | "wrong";

const FENCED = /^ {0,3}```[^]*?^ {0,3}```/gm;

/**
 * Compares what the Agent wrote in one reply, text by text, with the report that is due there, if any. `unfinished` tells what
 * the Step still lacks, in which case any report comes too early.
 */
export function judge(texts: string[], due: Due | undefined, workflow: WorkflowOutline, pack: SkillPack, unfinished?: string): { verdict: Verdict; found: string } {
  const reports = texts.map((text) => readNextStep(text, workflow, pack));
  const given = reports.filter((report) => report !== undefined);
  const result = (verdict: Verdict, why?: string) => ({ verdict, found: [why, ...given.map((report) => JSON.stringify(report))].filter(Boolean).join(", ") || "no report" });

  if (given.length === 0) return result(due ? "missing" : "correct");
  if (!due) return result("too early", "the Step goes on");
  if (unfinished) return result("too early", unfinished);
  const text = texts.at(-1)!;
  const report = reports.at(-1);
  if (given.length > 1 || report === undefined) return result("too early", "the reply went on");
  if (report === null) return result("wrong", "unreadable");
  if (isAhead(report.finished, due.finished, workflow)) return result("too early", "that Step hasn't started");

  const words = text.replace(FENCED, "");
  // A request without a question mark, such as "tell me which", goes unnoticed: read the log.
  if (/\?[*_"')]*(\s|$)/.test(words.replace(/`[^`\n]*`/g, ""))) return result("too early", "it asks something");
  if (!text.trimEnd().endsWith("```") || text.split(`\`\`\`${BLOCK}`).length > 2) return result("wrong", "it doesn't end with one block");
  if (!fits(report, due)) return result("wrong");
  return namesNext(words, report.advice!.goOn, workflow) ? result("correct") : result("wrong", "the plain words don't say what comes next");
}

function isAhead(finished: string, current: string, { steps }: WorkflowOutline): boolean {
  const place = (id: string) => steps.findIndex((step) => step.id === id);
  return place(current) >= 0 && place(finished) > place(current);
}

const fits = ({ finished, advice }: NextStepSuggestion, due: Due): boolean =>
  finished === due.finished && advice !== undefined && (!due.goOn || due.goOn.some((goOn) => JSON.stringify(goOn) === JSON.stringify(advice.goOn)));

/** Whether the text outside the block, which is all that the user can read easily, tells how the Agent would go on. */
function namesNext(words: string, goOn: GoOn, { steps }: WorkflowOutline): boolean {
  if (goOn === "end") return /\b(workflow|run|last step|no (next|more|further|other)|nothing (left|else|more))\b/i.test(words);
  const step = "step" in goOn ? steps.find(({ id }) => id === goOn.step) : steps.find(({ skill }) => skill === goOn.extra);
  // An id may be an everyday word.
  if (step && new RegExp(`[\`*"]${step.id}[\`*"]|\\b${step.id}\\W{1,3}step\\b`, "i").test(words)) return true;
  const names = "step" in goOn ? [step?.skill, step?.title] : [goOn.extra, step?.title];
  // "Describing the change" stands for "Describe the change", and "writing" for "write".
  const isSaid = (name: string) => (name.match(/\w{4,}/g) ?? [name]).every((word) => words.toLowerCase().includes(word.slice(0, 4).toLowerCase()));
  return names.some((name) => name && isSaid(name));
}

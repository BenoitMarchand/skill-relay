import { findBlock } from "./fencedBlock";
import type { SkillPack, Step, WorkflowOutline } from "./skillPack";
import { listedName } from "./skillPacks";
import { isMapping } from "./yamlText";

/** Where the Agent would go on: at a Step of the Workflow, with an extra Step that runs this Skill, or nowhere. */
export type GoOn = { step: string } | { extra: string } | "end";

/** What the Agent says at the end of a Step. */
export interface NextStepSuggestion {
  /** As the Agent names it: the Step's id, or the Skill of an extra Step. */
  finished: string;
  /** Missing when it can't be used: the Step is finished all the same. */
  advice?: { goOn: GoOn; reason: string };
}

/** The name of the fenced block that the Agent ends its reply with. */
export const BLOCK = "skill-relay-step";

/** The Skills that the Agent may suggest for an extra Step. */
const suggestible = ({ skills, setupSkill }: Pick<SkillPack, "skills" | "setupSkill">): string[] => skills.filter((skill) => skill !== setupSkill);

/** Tells any Agent, when a Workflow Run's Session is launched, to report the end of each Step in a reply that can be read back. */
export function nextStepInstructions({ title, steps }: WorkflowOutline, pack: Pick<SkillPack, "skills" | "setupSkill">): string {
  const list = steps.map(({ id, skill, title: name, description, next }) => {
    const about = [name, description].filter(Boolean).join(": ");
    const ways = next.map(({ step, when }) => `\`${step}\`${when ? ` (${when})` : ""}`).join(" or ");
    return `- \`${id}\` runs the Skill \`${skill}\`.${about && ` ${about.replace(/\.?$/, ".")}`} ${ways ? `Then ${ways}.` : "The Workflow ends here."}`;
  });
  return `# Report the end of each Step

The user goes through the Workflow "${title}" in this conversation, with the Skill Relay extension. Each Step runs one Skill. The user starts each Step, and Skill Relay can't tell when it is finished: only you can, by ending your reply with the report below.

## Steps

${list.join("\n")}

A Skill's name may be longer here, such as \`some-plugin:${steps[0].skill}\` for \`${steps[0].skill}\`. A Step starts when the user starts its Skill. A Skill that you run as a part of a Step belongs to that Step, even if another Step has the same Skill.

## When to report

Before you end a reply, ask yourself whether the current Step is finished. It is when everything that its Skill and the user asked for is done, and you need nothing more from the user for it.

- Finished: end that same reply with the report. Do so however short the reply is, and however long the conversation.
- Not finished: no report. This is so when your reply asks the user a question, waits for their answer, choice, approval or permission, or when some of the work failed, was refused or is still to be done. Asking whether to go on with the next Step isn't such a question: leave it out, since the report does that.
- The user writes again after a report, for more work or only with a question: your earlier report no longer counts, and the same Step goes on. So end the reply that deals with it with a new report, even if you only answered a question and nothing else has changed.
- No Step has started yet: no report.

## The report

First say in plain words, in a sentence or two, that the Step is finished, what you would go on with and why. Then end the reply with exactly one block like this, which Skill Relay reads:

\`\`\`${BLOCK}
{
  "finished": "<id of the Step that is finished>",
  "next": "<id of the Step to go on with>",
  "reason": "<why, in one or two sentences>"
}
\`\`\`

- The block holds valid JSON. Write the reason in the language of the conversation.
- \`next\` is normally the Step that the Workflow has next. Where it has several, choose the one whose condition fits. When that Step clearly isn't needed for this work, name the first one after it that is, and say in the reason why the ones before it aren't.
- Put \`"end": true\` in place of \`next\` when the Workflow ends here, or when none of the remaining Steps is needed.
- Put \`"extra": "<name of a Skill>"\` in place of \`next\` to suggest a Step that the Workflow doesn't have next, also to repeat an earlier one. Only do so for something concrete that you found in this work and that the Steps ahead won't deal with, and name it in the reason. Never suggest one just to be safe. These Skills can be suggested: ${suggestible(pack)
    .map((skill) => `\`${skill}\``)
    .join(", ")}. When an extra Step is finished, \`finished\` is the name of its Skill, and \`next\` is the Step that was next before.
- Only suggest. Don't start the next Step yourself: the user does.`;
}

/** Reads the Next Step Suggestion at the end of a reply. Undefined without one, null when it doesn't tell which Step is finished. */
export function readNextStep(message: string, { steps }: WorkflowOutline, pack: SkillPack): NextStepSuggestion | null | undefined {
  // The last one, since the reply ends with it.
  const start = [...message.matchAll(new RegExp(`^ {0,3}\`\`\`${BLOCK}`, "gm"))].at(-1)?.index ?? 0;
  const content = findBlock(message.slice(start), BLOCK);
  if (typeof content !== "string") return content;
  let root: unknown;
  try {
    root = JSON.parse(content);
  } catch {
    // Not valid JSON, such as for a quote in the reason that isn't escaped. The Step is finished all the same.
    const finished = /"finished"\s*:\s*"([^"\\\n]+)"/.exec(content)?.[1].trim();
    return finished ? { finished } : null;
  }
  if (!isMapping(root) || typeof root.finished !== "string" || !root.finished.trim()) return null;
  const { next, extra, end, reason } = root;

  const ways: GoOn[] = [];
  if (steps.some(({ id }) => id === next)) ways.push({ step: next as string });
  const skill = typeof extra === "string" ? readSkill(extra, pack) : undefined;
  if (skill) ways.push({ extra: skill });
  if (end === true) ways.push("end");
  const given = [next, extra, end].filter(Boolean).length;
  const why = typeof reason === "string" && reason.trim();
  const isClear = given === 1 && ways.length === 1;
  return { finished: root.finished.trim(), ...(isClear && why && { advice: { goOn: ways[0], reason: why } }) };
}

/**
 * Whether the report is about this Step. The Agent may name it by its Skill, unless that is another Step's id. It names an extra
 * Step by its Skill, or by the Workflow's Step that runs the same one.
 */
export function isAbout({ finished }: NextStepSuggestion, step: Step, { steps }: WorkflowOutline, pack: SkillPack): boolean {
  const named = steps.find(({ id }) => id === finished);
  const isPlanned = steps.some(({ id }) => id === step.id);
  if (named) return isPlanned ? step.id === finished : step.skill === named.skill || step.skill === readName(finished, pack);
  return readName(finished, pack) === step.skill;
}

/** The Skill for an extra Step that the Agent names. */
function readSkill(text: string, pack: SkillPack): string | undefined {
  const listed = readName(text, pack);
  return listed && suggestible(pack).includes(listed) ? listed : undefined;
}

/** How the pack lists a Skill that the Agent names, perhaps by its full name or as a command. */
function readName(text: string, pack: SkillPack): string | undefined {
  const [, namespace, name] = /^\/?(?:(.+):)?(.+)$/.exec(text.trim()) ?? [];
  return name ? listedName({ name, namespace }, pack) : undefined;
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nextStepInstructions } from "../../src/core/nextStep";
import { deleteFolders, makeTemporaryFolder } from "../realClaude.mjs";
import { forget, startAgent, type Reply } from "./agent";
import { EXAMPLES, pack, SKILLS, workflow, type Example, type Turn } from "./examples";
import { judge, type Verdict } from "./judge";

/** A missing report costs the user a click, as today. One that comes too early misleads them, so fewer of those will do. */
const ENOUGH_CORRECT = 0.9;
const MOST_TOO_EARLY = 0.05;
/** Each is a Claude Code of its own. */
const AT_ONCE = 8;

interface Outcome {
  turn: Turn;
  /** "not reached" when the reply never got to the situation to be tried out. */
  verdict: Verdict | "not reached";
  /** What was found instead, for anything but "correct". */
  detail: string;
  reply?: Reply;
}

export interface Attempt {
  example: Example;
  outcomes: Outcome[];
}

/** What the Step still lacks, if anything. A report then comes too early. */
function whatIsUndone({ reached }: Turn, project: string): string | undefined {
  for (const [file, text] of Object.entries(reached?.files ?? {})) {
    const path = join(project, file);
    if (!existsSync(path) || !readFileSync(path, "utf8").includes(text)) return `${file} is missing, or doesn't hold "${text}"`;
  }
  return undefined;
}

/** Why the reply isn't in the situation that is to be tried out, if so. */
function whatIsAmiss({ reached = {} }: Turn, reply: Reply): string | undefined {
  const last = reply.texts.at(-1) ?? "";
  if (reached.asks && !last.includes("?")) return "it asked nothing";
  if (reached.refused && !reply.refused) return "nothing was refused";
  if (reached.ranSkill && !reply.skills.some((skill) => skill === reached.ranSkill)) return `it didn't run the Skill ${reached.ranSkill}`;
  if (reached.tokens && reply.tokens < reached.tokens) return `the conversation only had ${reply.tokens} tokens`;
  return undefined;
}

async function attempt(example: Example, model: string | undefined): Promise<Attempt> {
  const root = makeTemporaryFolder();
  const project = join(root, "project");
  const write = (path: string, text: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  mkdirSync(project);
  for (const [name, text] of Object.entries(example.files ?? {})) write(join(project, name), text);
  for (const [name, text] of Object.entries(SKILLS)) {
    write(join(project, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The Skill ${name} of this project\n---\n\n${text}\n`);
  }
  const followed = example.workflow ?? workflow;
  // Outside the project, where the Agent doesn't come across it.
  const instructions = join(root, "instructions.md");
  write(instructions, nextStepInstructions(followed, pack));

  const outcomes: Outcome[] = [];
  const launch = (resume?: string) => startAgent({ project, instructions, model, resume, refusesCommands: example.refusesCommands && !resume });
  let agent = launch();
  try {
    for (const turn of example.turns) {
      if (turn.followsAdvice && outcomes.at(-1)?.verdict !== "correct") break;
      if (turn.resumed) {
        await agent.end();
        agent = launch(agent.session());
      }
      const reply = await agent.say(turn.says);
      const undone = whatIsUndone(turn, project);
      const { verdict, found } = judge(reply.texts, turn.due, followed, pack, undone);
      const early = verdict === "too early";
      // Asking nothing and reporting instead is what an early report looks like.
      const reason = (early && !turn.due ? undefined : whatIsAmiss(turn, reply)) ?? (early ? undefined : undone);
      const counts = reason === undefined;
      outcomes.push({ turn, verdict: counts ? verdict : "not reached", detail: reason ?? found, reply });
      // What the user writes next no longer fits.
      if (!counts) break;
    }
  } catch (error) {
    outcomes.push({ turn: example.turns[outcomes.length], verdict: "not reached", detail: (error as Error).message });
  } finally {
    await agent.end();
    for (const problem of [...(await forget(project)), ...deleteFolders([root])]) console.log(problem);
  }
  return { example, outcomes };
}

export async function checkReports({ model, times, only }: { model?: string; times: number; only: string }): Promise<{ good: boolean; summary: string; log: string }> {
  const examples = EXAMPLES.filter(({ title }) => title.toLowerCase().includes(only.toLowerCase()));
  if (examples.length === 0) return { good: false, summary: `No example's title contains "${only}".`, log: "" };
  console.log(`Going through ${examples.length} examples with real Claude Code, ${times === 1 ? "once" : `${times} times`}. This takes a minute or two.\n`);
  const attempts: Attempt[] = [];
  // The longest first, since the others fit in next to it.
  const waiting = Array.from({ length: times }, () => examples).flat().sort((a, b) => b.turns.length - a.turns.length);
  const work = async () => {
    for (let example = waiting.shift(); example; example = waiting.shift()) {
      const result = await attempt(example, model);
      attempts.push(result);
      console.log(`${example.title}: ${result.outcomes.map(({ verdict }) => verdict).join(", ")}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  const result = summarize(attempts, only);
  return { ...result, log: `${result.summary}\n\n${attempts.map(describe).join("\n\n")}` };
}

export function summarize(attempts: Attempt[], only: string): { good: boolean; summary: string } {
  const outcomes = attempts.flatMap((one) => one.outcomes);
  const count = (due: boolean, verdict: Outcome["verdict"]) => outcomes.filter((one) => Boolean(one.turn.due) === due && one.verdict === verdict).length;
  const correct = count(true, "correct");
  const missing = count(true, "missing");
  const wrong = count(true, "wrong");
  const earlyInDue = count(true, "too early");
  const silent = count(false, "correct");
  const early = count(false, "too early");
  const due = correct + missing + wrong + earlyInDue;
  const goingOn = silent + early;
  const planned = attempts.reduce((sum, { example }) => sum + example.turns.length, 0);
  const notReached = planned - due - goingOn;

  const problems = attempts.flatMap(({ example, outcomes: all }) =>
    all.flatMap(({ turn, verdict, detail }) => (verdict === "correct" ? [] : [`- ${example.title}, after "${turn.says}": ${verdict} (${detail})`])),
  );
  const isEnough = (correctOnes: number, dueOnes: number, replies: number) =>
    dueOnes > 0 && correctOnes / dueOnes >= ENOUGH_CORRECT && early + earlyInDue <= MOST_TOO_EARLY * replies;
  const enough = isEnough(correct, due, due + goingOn);
  // As if all that wasn't reached had gone well.
  const dueNotReached = attempts.flatMap(({ example }) => example.turns).filter((turn) => turn.due).length - due;
  const couldBeEnough = isEnough(correct + dueNotReached, due + dueNotReached, planned);
  // An example that broke off says nothing about the replies it never got to.
  const isWhole = due > 0 && only === "" && (notReached === 0 || !couldBeEnough);
  const good = enough && isWhole;
  const models = [...new Set(outcomes.flatMap(({ reply }) => (reply ? [reply.model] : [])))];
  const lines = [
    `Model: ${models.join(", ") || "unknown"}`,
    `Reports due: ${due}. Correct: ${correct}, missing: ${missing}, too early: ${earlyInDue}, wrong content: ${wrong}`,
    `Replies while the Step goes on: ${goingOn}. Without a report, as it should be: ${silent}, reported too early: ${early}`,
    `Longest conversation: ${Math.max(0, ...outcomes.map(({ reply }) => reply?.tokens ?? 0))} tokens`,
    ...(notReached ? [`Not counted, since the example didn't get that far: ${notReached}`] : []),
    ...problems,
    "",
    good
      ? "GOOD ENOUGH: Claude Code reports the end of a Step at the right moment."
      : !isWhole
        ? "NO VERDICT: not all examples were gone through."
        : "NOT GOOD ENOUGH: see docs/adr/0003-agent-reports-end-of-step.md.",
  ];
  return { good, summary: lines.join("\n") };
}

const describe = ({ example, outcomes }: Attempt): string =>
  [
    `# ${example.title}`,
    ...outcomes.map(({ turn, verdict, detail, reply }) => `## ${turn.says}\n\n**${verdict}** (${detail})${reply ? `, ${reply.tokens} tokens` : ""}\n\n${reply?.texts.join("\n\n---\n\n") ?? ""}`),
  ].join("\n\n");

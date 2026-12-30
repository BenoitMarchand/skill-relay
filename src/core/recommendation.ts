import type { AgentEvent, AgentInstructions, FromView, LaunchResult } from "./index";
import type { Workflow } from "./skillPack";
import type { UsablePack } from "./skillPacks";
import type { Translate } from "./translate";
import { isMapping, messageOf } from "./yamlText";

/** Where the user describes what they want to do, and what became of it. */
export interface RequestView {
  label: string;
  submitLabel: string;
  /** The request is on its way, which takes a while when the Agent has to be launched. */
  sending?: true;
  /** What is going on, or what the user should do. */
  status?: string;
  /** Why the request couldn't be sent. */
  error?: string;
  recommendation?: RecommendationView;
}

export type RecommendationView =
  /** The recommended Workflow, then the alternatives. */
  | { options: RecommendedOption[] }
  /** The Agent's reply as it is, when no recommendation could be read from it. */
  | { title: string; raw: string };

export interface RecommendedOption {
  title: string;
  /** The title of its Skill Pack, when there are several. */
  pack?: string;
  reason: string;
  /** Marks the recommended one. */
  badge?: string;
  actions: { label: string; message: FromView }[];
}

interface Choice {
  workflow: string;
  reason: string;
}

const BLOCK = "skill-relay-recommendation";
const BLOCK_PATTERN = new RegExp(`^ {0,3}\`\`\`${BLOCK}[ \\t]*\\r?\\n([^]*?)^ {0,3}\`\`\``, "m");

/** Tells any Agent how to recommend one of these Workflows, in a reply that can be read back. */
export function recommenderInstructions(workflows: Workflow[]): AgentInstructions {
  const list = workflows.map(({ id, title, steps }) => {
    const lines = steps.map(({ id: step, skill, next }) => {
      const ways = next.map(({ step: to, when }) => (when ? `${to} (${when})` : to)).join(", or ");
      return `  - ${step}: runs the Skill ${skill}${ways && `, then ${ways}`}`;
    });
    return [`- \`${id}\`: ${title}`, ...lines].join("\n");
  });
  return {
    name: "skill-relay-recommend",
    description: "Recommends the Workflow that best fits what the user wants to do. Used by the Skill Relay extension.",
    text: `# Recommend a Workflow

Choose the Workflow that best fits the user's request. Only recommend: don't start on the request itself, don't run any of the Skills below and don't change any file. Look at the project only if the request can't be understood without it.

## Workflows

${list.join("\n")}

## Reply

End your reply with exactly one block like this, which Skill Relay reads:

\`\`\`${BLOCK}
{
  "workflow": "<id of the Workflow that fits best>",
  "reason": "<why, in one or two sentences>",
  "alternatives": [{ "workflow": "<another id>", "reason": "<when it would be the better choice>" }]
}
\`\`\`

- The block holds valid JSON, and only ids from the list above.
- Write the reasons in the language of the request.
- Leave \`alternatives\` empty when no other Workflow makes sense.
- Recommend the closest Workflow even when none fits well, and say so in the reason. Don't ask questions first.`,
  };
}

/** The recommended Workflow, then the alternatives. Undefined without a block, null when it can't be made sense of. */
function readChoices(message: string, workflows: Workflow[]): Choice[] | null | undefined {
  const content = BLOCK_PATTERN.exec(message)?.[1];
  // Such as a block that never ends.
  if (content === undefined) return message.includes(`\`\`\`${BLOCK}`) ? null : undefined;
  let root: unknown;
  try {
    root = JSON.parse(content);
  } catch {
    return null;
  }
  const toChoice = (value: unknown): Choice[] => {
    if (!isMapping(value)) return [];
    const { workflow, reason } = value;
    const known = workflows.some(({ id }) => id === workflow);
    return known && typeof reason === "string" && reason.trim() ? [{ workflow: workflow as string, reason: reason.trim() }] : [];
  };
  const [recommended] = toChoice(root);
  if (!recommended) return null;
  const { alternatives } = root as { alternatives?: unknown };
  const choices = [recommended, ...(Array.isArray(alternatives) ? alternatives.flatMap(toChoice) : [])];
  return choices.filter(({ workflow }, i) => choices.findIndex((other) => other.workflow === workflow) === i);
}

/** The user's request for a Workflow Recommendation, and the Agent's reply. */
export class Recommendations {
  private sending = false;
  private waiting = false;
  /** What the user asked for, as long as the reply is about it. */
  private asked?: string;
  /** The user has written to the session since its recommendation, so that another one may be about something else. */
  private wroteSince = false;
  /** The session that deals with the request, once known. */
  private session?: string;
  /** Those that the user wrote to while waiting, in that order: one of them has the request. */
  private readonly wrote = new Set<string>();
  private notice?: string;
  private error?: string;
  private reply?: { choices: Choice[] } | { raw: string };

  constructor(
    private readonly translate: Translate,
    private readonly agentName: string,
    /** Whether the session belongs to a Run. Skill Relay never sends a request there. */
    private readonly isOfRun: (session: string) => boolean,
    private readonly onChange: () => void,
  ) {}

  async request(text: string, send: () => Promise<LaunchResult>): Promise<void> {
    if (this.sending) return;
    this.clear();
    this.asked = text;
    this.sending = true;
    this.waiting = true;
    this.onChange();
    try {
      const result = await send();
      // The Agent may already be at it.
      if (this.waiting && this.session === undefined) this.notice = this.noticeOf(result);
    } catch (error) {
      this.waiting = false;
      this.error = this.translate("The request could not be sent: {0}", messageOf(error));
    } finally {
      this.sending = false;
    }
  }

  /** The first message after the request is taken to be the request, except in the session of a Run. */
  userWrote(session: string): void {
    if (!this.waiting) {
      // An answer to a reply without a recommendation, which may still follow.
      if (this.session === session && this.reply && "raw" in this.reply && !this.isOfRun(session)) this.waiting = true;
      else if (this.session === session) this.wroteSince = true;
      return;
    }
    if (this.isOfRun(session)) return;
    this.wrote.add(session);
    this.session ??= session;
    this.notice = undefined;
  }

  /** Call when a Run has got a session. That may only happen after its first message, which was then taken for the request. */
  runGotSession(): void {
    if (!this.waiting || this.session === undefined || !this.isOfRun(this.session)) return;
    // With a reply there already, that message was a follow-up, not the request.
    this.waiting = this.reply === undefined;
    this.session = this.waiting ? [...this.wrote].find((session) => !this.isOfRun(session)) : undefined;
  }

  /** Whether the message is a reply to the request. */
  agentWrote({ text, endsTurn, session }: Extract<AgentEvent, { type: "agentMessage" }>, workflows: Workflow[]): boolean {
    const choices = readChoices(text, workflows);
    if (choices === undefined) {
      if (!this.waiting || this.session !== session) return false;
      if (!endsTurn) return true;
    }
    if (this.wroteSince || (this.session !== undefined && this.session !== session)) this.asked = undefined;
    this.wroteSince = false;
    this.reply = choices ? { choices } : { raw: text.trim() };
    this.session = session;
    this.waiting = false;
    this.notice = undefined;
    return true;
  }

  clear(): void {
    this.asked = undefined;
    this.wroteSince = false;
    this.waiting = false;
    this.session = undefined;
    this.wrote.clear();
    this.notice = undefined;
    this.error = undefined;
    this.reply = undefined;
  }

  show(packs: UsablePack[]): RequestView {
    const status = this.notice ?? (this.waiting ? this.translate("Waiting for {0} to recommend a Workflow", this.agentName) : undefined);
    const recommendation = this.showReply(packs);
    return {
      label: this.translate("What do you want to do?"),
      submitLabel: this.translate("Recommend a Workflow"),
      ...(this.sending && { sending: true }),
      ...(status && { status }),
      ...(this.error && { error: this.error }),
      ...(recommendation && { recommendation }),
    };
  }

  private showReply(packs: UsablePack[]): RecommendationView | undefined {
    if (!this.reply) return undefined;
    if ("raw" in this.reply) {
      return { title: this.translate("No Workflow could be read from the reply of {0}", this.agentName), raw: this.reply.raw };
    }
    const options = this.reply.choices.flatMap(({ workflow: id, reason }, i): RecommendedOption[] => {
      const pack = packs.find(({ workflows }) => workflows.some((other) => other.id === id));
      const workflow = pack?.workflows.find((other) => other.id === id);
      if (!pack || !workflow) return [];
      return [
        {
          title: this.translate(workflow.title),
          ...(packs.length > 1 && { pack: pack.title }),
          reason,
          ...(i === 0 && { badge: this.translate("Recommended") }),
          actions: [
            { label: this.translate("Start Workflow Run"), message: { type: "startRun", workflowId: id, ticket: "", ...(this.asked && { description: this.asked }) } },
            { label: this.translate("Show Workflow"), message: { type: "selectWorkflow", workflowId: id } },
          ],
        },
      ];
    });
    return { options };
  }

  private noticeOf(result: LaunchResult): string | undefined {
    if (result === "clipboard") return this.translate("Your request is on the clipboard: paste it into {0}", this.agentName);
    if (result === "session") return undefined;
    return this.translate(
      "{0} has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. Your request is on the clipboard: paste it once {0} runs",
      this.agentName,
    );
  }
}

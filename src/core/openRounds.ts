import type { AgentEvent } from "./index";
import { formatAnswers, isRecognised, labelOf, rawRound, readRound, type QuestionRound } from "./questionRound";
import type { QuestionRoundPattern } from "./skillPack";
import type { Translate } from "./translate";
import { messageOf } from "./yamlText";

/** A Question Round, ready to show as Question Cards. */
export interface RoundView {
  id: string;
  intro?: string;
  outro?: string;
  cards: QuestionCard[];
  recommendationLabel: string;
  acceptLabel: string;
  answerLabel: string;
  submitLabel: string;
  /** Why the Answers couldn't be sent. */
  error?: string;
}

export interface QuestionCard {
  /** Such as `Q1`. Missing, like the title, on the single card of a round that wasn't recognised. */
  label?: string;
  title?: string;
  question: string;
  recommendation?: string;
}

/** Where Answers ended up: in the Agent's session, or on the clipboard for the user to paste. */
export type AnswersSentTo = "session" | "clipboard";

interface OpenRound {
  id: string;
  session: string;
  round: QuestionRound;
  sending: boolean;
  error?: string;
}

/** What is going on between the Agent and the user in each Workflow Run: a Question Round to answer, or Answers to paste. */
export class OpenRounds {
  private readonly rounds = new Map<string, OpenRound>();
  /** By Run id: the session whose Answers wait on the clipboard. */
  private readonly awaitingPaste = new Map<string, string>();
  private lastId = 0;

  constructor(
    private readonly translate: Translate,
    private readonly agentName: string,
    private readonly send: (text: string, session: string) => Promise<AnswersSentTo>,
    private readonly onChange: () => void,
  ) {}

  /** Opens the Question Round in the Agent's message, if there is one. */
  agentWrote(runId: string, message: Extract<AgentEvent, { type: "agentMessage" }>, pattern: QuestionRoundPattern): void {
    const { text, endsTurn, session } = message;
    // Until its turn ends the Agent isn't waiting for the user, so other questions in its text are only musings.
    const round = readRound(text, pattern) ?? (endsTurn ? rawRound(text) : undefined);
    if (!round) return;
    const open = this.rounds.get(runId);
    // Such as a reminder that the round is still to be answered, or another session's question.
    if (open && !open.sending && isRecognised(open.round) && !isRecognised(round)) return;
    this.rounds.set(runId, { id: String(++this.lastId), session, round, sending: false });
    this.awaitingPaste.delete(runId);
    this.onChange();
  }

  /** The user went on in the Agent itself, so nothing there waits for an Answer any more. */
  userWrote(session: string): void {
    for (const [runId, open] of this.rounds) if (open.session === session) this.rounds.delete(runId);
    for (const [runId, waiting] of this.awaitingPaste) if (waiting === session) this.awaitingPaste.delete(runId);
    this.onChange();
  }

  /** Sends the Answers together. Returns the round when they were sent. */
  async answer(runId: string, roundId: string, answers: string[]): Promise<QuestionRound | undefined> {
    const open = this.rounds.get(runId);
    if (open?.id !== roundId || open.sending) return undefined;
    const text = formatAnswers(open.round, answers);
    if (!text) return undefined;

    open.sending = true;
    try {
      const sentTo = await this.send(text, open.session);
      if (sentTo === "clipboard") this.awaitingPaste.set(runId, open.session);
    } catch (error) {
      open.sending = false;
      open.error = this.translate("The Answers could not be sent: {0}", messageOf(error));
      return undefined;
    }
    // Another round may have arrived meanwhile.
    if (this.rounds.get(runId) === open) this.rounds.delete(runId);
    return open.round;
  }

  show(runId: string): { round?: RoundView; notice?: string } {
    const open = this.rounds.get(runId);
    return {
      ...(open && { round: this.showRound(open) }),
      ...(this.awaitingPaste.has(runId) && {
        notice: this.translate("Your Answers are on the clipboard: paste them into {0}", this.agentName),
      }),
    };
  }

  private showRound({ id, round: { questions, intro, outro }, error }: OpenRound): RoundView {
    return {
      id,
      ...(intro && { intro }),
      ...(outro && { outro }),
      cards: questions.map((question) => {
        const { title, text, recommendation } = question;
        const label = labelOf(question);
        return { ...(label && { label, title }), question: text, ...(recommendation && { recommendation }) };
      }),
      recommendationLabel: this.translate("Recommended"),
      acceptLabel: this.translate("Accept Recommendation"),
      answerLabel: this.translate("Your Answer"),
      submitLabel: this.translate("Send Answers"),
      ...(error && { error }),
    };
  }
}

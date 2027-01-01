import { StrictMode, useEffect, useId, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BaseEdge, getBezierPath, getSmoothStepPath, Handle, NodeToolbar, Position, ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps, type OnNodesChange, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./main.css";
import type { FromView, GraphEdge, GraphNode, GridPosition, QuestionCard, RecommendationView, RecommendedOption, RequestView, RoundView, StartForm, ToView, ViewState, WorkflowGraph, PackProblem, PackSummary } from "../core";
import { draftAfter, withStartForm } from "./startForm";

/** Texts being written. VS Code keeps them while the panel is hidden, when everything else here is lost. */
type Drafts = Record<RoundView["id"] | typeof REQUEST | typeof DESCRIPTION, string[]>;
const REQUEST = "request";
const DESCRIPTION = "description";

declare function acquireVsCodeApi(): {
  postMessage(message: FromView): void;
  getState(): Drafts | undefined;
  setState(drafts: Drafts): void;
};
const vscode = acquireVsCodeApi();

/** Pixels between grid positions; the column width leaves room for edge labels. */
const COLUMN_WIDTH = 310;
/** Leaves room for a Step with a description, and for its actions above it. */
const ROW_HEIGHT = 220;
const NODE_WIDTH = 180;
/** Below this zoom, the Steps' texts are too small to read. */
const READABLE_ZOOM = 0.75;
/** Pixels to leave free beside the graph. */
const MARGIN = 24;

const toPixels = ({ column, row }: GridPosition) => ({ x: column * COLUMN_WIDTH, y: row * ROW_HEIGHT });

function App() {
  const [state, setState] = useState<ViewState>();
  /** As typed in the start form, for a Run started from a recommendation too. */
  const [ticket, setTicket] = useState("");

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToView>) => {
      if (event.data.type === "state") setState(event.data.state);
    };
    window.addEventListener("message", onMessage);
    vscode.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const shownRun = state?.kind === "workflows" ? state.run : undefined;
  useEffect(() => {
    if (shownRun) setTicket("");
  }, [shownRun?.id]);
  useEffect(() => {
    if (state) keepDescriptionDraft(draftAfter(state, descriptionDraft()));
  }, [state]);

  if (!state) return null;

  if (state.kind === "error") {
    return (
      <>
        <WorkflowPicker packs={state.packs} />
        <Problem problem={state} />
        {state.problems?.map((problem) => <Problem key={problem.title} problem={problem} />)}
      </>
    );
  }

  const { packs, problems, graph, run, start, request, hint, suggestion, round, notice, noticeAction } = state;
  const key = run?.id ?? graph.workflowId;
  return (
    <div className="app">
      {request && <Request request={request} ticket={ticket} />}
      <WorkflowPicker packs={packs} chosenId={run ? undefined : graph.workflowId} />
      {problems && (
        <div className="problems">
          {problems.map((problem) => <Problem key={problem.title} problem={problem} />)}
        </div>
      )}
      <header>
        <h2>{graph.title}</h2>
        {run?.ticket && (run.ticket.url ? <a href={run.ticket.url}>{run.ticket.label}</a> : <span>{run.ticket.label}</span>)}
        {start && <StartRun key={key} form={start} workflowId={graph.workflowId} ticket={ticket} setTicket={setTicket} />}
        <span role="status">{hint}</span>
        <span className="notice" role="status">{notice}</span>
        {noticeAction && <button onClick={() => vscode.postMessage(noticeAction.message)}>{noticeAction.label}</button>}
      </header>
      {suggestion && (
        <div className="suggestion">
          <OptionCard option={suggestion} onAction={(message) => vscode.postMessage(message)} />
        </div>
      )}
      {round && <Round key={round.id} round={round} />}
      <div className="graph">
        {/* Remounted for each Workflow and each Run, and when cards, a suggestion or a recommendation take or free up room, so that it is fitted to the view again. */}
        <Graph key={`${key} ${round !== undefined} ${suggestion !== undefined} ${request?.recommendation !== undefined}`} graph={graph} />
      </div>
    </div>
  );
}

function Problem({ problem: { title, details } }: { problem: PackProblem }) {
  return (
    <div className="error" role="alert">
      <h2>{title}</h2>
      <ul>
        {details.map((detail, i) => (
          <li key={i}>{detail}</li>
        ))}
      </ul>
    </div>
  );
}

/** The Workflows, grouped by Skill Pack when there are several. */
function WorkflowPicker({ packs, chosenId }: { packs: PackSummary[]; chosenId?: string }) {
  return (
    <nav className="packs">
      {packs.map(({ title, workflows }, i) => (
        <div key={i} className="workflows" role="group" aria-label={title}>
          {packs.length > 1 && <h3>{title}</h3>}
          {workflows.map(({ id, title }) => (
            <button
              key={id}
              aria-pressed={id === chosenId}
              onClick={() => vscode.postMessage({ type: "selectWorkflow", workflowId: id })}
            >
              {title}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

const descriptionDraft = () => vscode.getState()?.[DESCRIPTION]?.[0] ?? "";
const keepDescriptionDraft = (text: string) => vscode.setState({ ...vscode.getState(), [DESCRIPTION]: [text] });

interface StartRunProps {
  form: StartForm;
  workflowId: string;
  ticket: string;
  setTicket: (ticket: string) => void;
}

function StartRun({ form, workflowId, ticket, setTicket }: StartRunProps) {
  const [description, setDescription] = useState(descriptionDraft);
  // Every answer of the Core brings a new form, so this also tells whether one is still awaited.
  const [submitted, setSubmitted] = useState<StartForm>();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(form);
        vscode.postMessage({ type: "startRun", workflowId, ticket, description });
      }}
    >
      <input
        value={ticket}
        onChange={(event) => setTicket(event.target.value)}
        placeholder={form.ticketLabel}
        aria-label={form.ticketLabel}
        aria-invalid={form.error !== undefined}
      />
      <textarea
        rows={2}
        value={description}
        onChange={(event) => {
          setDescription(event.target.value);
          keepDescriptionDraft(event.target.value);
        }}
        placeholder={form.descriptionLabel}
        aria-label={form.descriptionLabel}
      />
      <button disabled={submitted === form}>{form.submitLabel}</button>
      {form.error && <span className="invalid" role="alert">{form.error}</span>}
    </form>
  );
}

/** Asks for a Workflow Recommendation, and shows it. */
function Request({ request, ticket }: { request: RequestView; ticket: string }) {
  const [text, setText] = useState(() => vscode.getState()?.[REQUEST]?.[0] ?? "");
  // Every answer of the Core brings a new request view, so this also tells whether one is still awaited.
  const [submitted, setSubmitted] = useState<RequestView>();
  return (
    <section className="request">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(request);
          vscode.postMessage({ type: "requestWorkflow", text });
        }}
      >
        <textarea
          rows={2}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            vscode.setState({ ...vscode.getState(), [REQUEST]: [event.target.value] });
          }}
          placeholder={request.label}
          aria-label={request.label}
        />
        <div className="submit">
          <button disabled={request.sending || submitted === request || !text.trim()}>{request.submitLabel}</button>
          <span role="status">{request.status}</span>
          {request.error && <span className="invalid" role="alert">{request.error}</span>}
        </div>
      </form>
      {request.recommendation && <Recommendation recommendation={request.recommendation} ticket={ticket} />}
    </section>
  );
}

function Recommendation({ recommendation, ticket }: { recommendation: RecommendationView; ticket: string }) {
  if ("raw" in recommendation) {
    return (
      <section className="card">
        <h3>{recommendation.title}</h3>
        <p className="text">{recommendation.raw}</p>
      </section>
    );
  }
  return (
    <div className="options">
      {recommendation.options.map((option, i) => (
        <OptionCard
          key={i}
          option={option}
          onAction={(message) => vscode.postMessage(withStartForm(message, { ticket, description: descriptionDraft() }))}
        />
      ))}
    </div>
  );
}

/** A way to go on, which stands out when it is the recommended one. */
function OptionCard({ option: { title, pack, reason, skips, badge, actions }, onAction }: { option: RecommendedOption; onAction: (message: FromView) => void }) {
  return (
    <section className={badge ? "card recommended" : "card"}>
      {badge && <strong>{badge}</strong>}
      <h3>{title}</h3>
      {pack && <div className="pack">{pack}</div>}
      <p className="text">{reason}</p>
      {skips && <p className="text">{skips}</p>}
      <div className="submit">
        {actions.map(({ label, message }) => (
          <button key={label} onClick={() => onAction(message)}>
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The Question Cards of a round, whose Answers are sent together. */
function Round({ round }: { round: RoundView }) {
  const [answers, setAnswers] = useState(() => vscode.getState()?.[round.id] ?? round.cards.map(() => ""));
  // Every reply of the Core brings a new round, so this also tells whether one is still awaited.
  const [submitted, setSubmitted] = useState<RoundView>();
  const setAnswer = (index: number, answer: string) => {
    const changed = answers.map((other, i) => (i === index ? answer : other));
    setAnswers(changed);
    vscode.setState({ ...vscode.getState(), [round.id]: changed });
  };
  return (
    <form
      className="round"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(round);
        vscode.postMessage({ type: "sendAnswers", roundId: round.id, answers });
      }}
    >
      {round.intro && <p className="text">{round.intro}</p>}
      {round.cards.map((card, i) => (
        <Card key={i} card={card} round={round} answer={answers[i]} onAnswer={(answer) => setAnswer(i, answer)} />
      ))}
      {round.outro && <p className="text">{round.outro}</p>}
      <div className="submit">
        <button disabled={submitted === round || answers.every((answer) => !answer.trim())}>{round.submitLabel}</button>
        {round.error && <span className="invalid" role="alert">{round.error}</span>}
      </div>
    </form>
  );
}

interface CardProps {
  card: QuestionCard;
  round: RoundView;
  answer: string;
  onAnswer: (answer: string) => void;
}

function Card({ card: { label, title, question, recommendation }, round, answer, onAnswer }: CardProps) {
  const questionId = useId();
  return (
    <section className="card">
      <div id={questionId}>
        {label && <h3>{`${label} - ${title}`}</h3>}
        <p className="text">{question}</p>
      </div>
      <textarea
        rows={3}
        value={answer}
        onChange={(event) => onAnswer(event.target.value)}
        placeholder={round.answerLabel}
        aria-label={round.answerLabel}
        aria-describedby={questionId}
      />
      {recommendation && (
        <div className="recommendation">
          <strong>{round.recommendationLabel}</strong>
          <p className="text">{recommendation}</p>
          <button type="button" onClick={() => onAnswer(recommendation)}>
            {round.acceptLabel}
          </button>
        </div>
      )}
    </section>
  );
}

type StepNodeType = Node<Pick<GraphNode, "skill" | "title" | "description" | "progress" | "actions">, "step">;

function StepNode({ data: { skill, title, description, progress, actions } }: NodeProps<StepNodeType>) {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      {title && <strong>{title}</strong>}
      {description && <p>{description}</p>}
      <div className={title || description ? "skill" : undefined}>{skill}</div>
      {progress && <div className="progress">{progress.label}</div>}
      <Handle type="source" position={Position.Right} isConnectable={false} />
      {actions && (
        <NodeToolbar className="actions" isVisible position={Position.Top} align="start">
          {actions.map(({ label, message }) => (
            <button key={label} onClick={() => vscode.postMessage(message)}>
              {label}
            </button>
          ))}
        </NodeToolbar>
      )}
    </>
  );
}

type RoutedEdgeType = Edge<Pick<GraphEdge, "via" | "loopRow">, "routed">;

/** Runs straight through each `via` position, as if a node were there, and curves in between. A loop goes back below. */
function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, label, data }: EdgeProps<RoutedEdgeType>) {
  if (data?.loopRow !== undefined) {
    const [path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition: Position.Right,
      targetX,
      targetY,
      targetPosition: Position.Left,
      centerY: data.loopRow * ROW_HEIGHT,
    });
    return <BaseEdge id={id} path={path} label={label} labelX={labelX} labelY={labelY} />;
  }
  const via = (data?.via ?? []).map(toPixels);
  const starts = [{ x: sourceX, y: sourceY }, ...via.map(({ x, y }) => ({ x: x + NODE_WIDTH, y }))];
  const ends = [...via, { x: targetX, y: targetY }];
  const curves = starts.map((start, i) =>
    getBezierPath({
      sourceX: start.x,
      sourceY: start.y,
      sourcePosition: Position.Right,
      targetX: ends[i].x,
      targetY: ends[i].y,
      targetPosition: Position.Left,
    }),
  );
  // Each curve starts with a move; turning the later ones into lines joins them into one path.
  const path = curves.map(([curve], i) => (i === 0 ? curve : curve.replace(/^M/, "L"))).join(" ");
  const [, labelX, labelY] = curves[0];
  return <BaseEdge id={id} path={path} label={label} labelX={labelX} labelY={labelY} />;
}

const FIT = { padding: `${MARGIN}px`, maxZoom: 1 } as const;
const edgeTypes = { routed: RoutedEdge };
const nodeTypes = { step: StepNode };

function Graph({ graph }: { graph: WorkflowGraph }) {
  const nodes: StepNodeType[] = graph.nodes.map(({ id, column, row, skill, title, description, progress, actions }) => ({
    id,
    type: "step",
    className: `react-flow__node-default ${progress?.state.replace(" ", "-") ?? ""}`,
    position: toPixels({ column, row }),
    style: { width: NODE_WIDTH },
    data: { skill, title, description, progress, actions },
  }));
  // React Flow fits only nodes to the view, so invisible ones keep the routed edges from being cut off.
  const placeholders: Node[] = graph.edges.flatMap(({ from, to, via, loopRow }) =>
    [...via, ...(loopRow === undefined ? [] : [{ column: 0, row: loopRow }])].map((position) => ({
      id: `${from}->${to}@${position.column}`,
      position: toPixels(position),
      style: { visibility: "hidden" },
      data: { label: "" },
    })),
  );
  const edges: RoutedEdgeType[] = graph.edges.map(({ from, to, label, via, loopRow, taken }) => ({
    id: `${from}->${to}`,
    source: from,
    target: to,
    label,
    type: "routed",
    className: taken && "taken",
    data: { via, loopRow },
  }));

  // React Flow hides a node that comes without its size until it has measured it. When yet another state comes in just then, it
  // never measures again, and the Steps stay hidden. So each state's nodes get the sizes that were measured before.
  const [sizes, setSizes] = useState<Record<string, Node["measured"]>>({});
  const sizedNodes = [...nodes, ...placeholders].map((node): StepNodeType | Node => ({ ...node, measured: sizes[node.id] }));
  const keepSizes: OnNodesChange<StepNodeType | Node> = (changes) => {
    const measured = sizedNodes.flatMap(({ id }) =>
      changes.getForNode(id).flatMap((change) => (change.type === "dimensions" ? [[id, change.dimensions] as const] : [])),
    );
    if (measured.length > 0) setSizes((before) => ({ ...before, ...Object.fromEntries(measured) }));
  };

  const container = useRef<HTMLDivElement>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<StepNodeType | Node, RoutedEdgeType>>();
  // Skipped Steps, which have a button too, come before the branch or the last Step.
  const current = graph.nodes.find(({ progress }) => progress?.state === "in progress") ?? graph.nodes.filter(({ actions }) => actions).at(-1) ?? graph.nodes[0];
  const currentColumn = current.column;
  const lastColumn = Math.max(...graph.nodes.map(({ column }) => column));

  // A graph too wide to be readable as a whole is shown from the Step before the current one, as far as it fits.
  useEffect(() => {
    if (!flow || !container.current || flow.getZoom() >= READABLE_ZOOM) return;
    const { clientWidth, clientHeight } = container.current;
    const fromStep = MARGIN - Math.max(0, currentColumn - 1) * COLUMN_WIDTH * READABLE_ZOOM;
    const toEnd = clientWidth - MARGIN - (lastColumn * COLUMN_WIDTH + NODE_WIDTH) * READABLE_ZOOM;
    const x = Math.min(MARGIN, Math.max(fromStep, toEnd));
    void flow.setViewport({ x, y: clientHeight / 2, zoom: READABLE_ZOOM });
  }, [flow, currentColumn, lastColumn]);

  return (
    // Read-only graph: focusable nodes would announce React Flow's untranslated editing instructions.
    <ReactFlow
      ref={container}
      // Only once it is fitted does its zoom tell whether it is readable.
      onInit={(instance) => void instance.fitView(FIT).then(() => setFlow(instance))}
      nodes={sizedNodes}
      onNodesChange={keepSizes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      nodeOrigin={[0, 0.5]}
      nodesDraggable={false}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      disableKeyboardA11y
      proOptions={{ hideAttribution: true }}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

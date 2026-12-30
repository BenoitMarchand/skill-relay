// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FromView, ToView } from "../core";
import { holdSaving, viewOnRealCore } from "./realCore";

/** What the page has rendered, to be taken away after each test. */
const roots: Root[] = [];
vi.mock("react-dom/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-dom/client")>();
  const createRoot: typeof original.createRoot = (...args) => {
    const root = original.createRoot(...args);
    roots.push(root);
    return root;
  };
  return { ...original, createRoot };
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // React Flow needs it, and jsdom has none.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  vi.unstubAllGlobals();
});

const button = (label: string, within: ParentNode = document) =>
  Array.from(within.querySelectorAll("button")).find(({ textContent }) => textContent === label)!;

/** Loads the page as VS Code does, on a real Core. */
async function openPage() {
  const sent: FromView[] = [];
  const posted: ToView[] = [];
  const answers: Promise<unknown>[] = [];
  const { repo, emit, view } = await viewOnRealCore({
    post: (message) => {
      posted.push(message);
      act(() => void window.dispatchEvent(new MessageEvent("message", { data: message })));
    },
  });
  let kept: unknown;
  vi.stubGlobal("acquireVsCodeApi", () => ({
    postMessage: (message: FromView) => {
      sent.push(message);
      const answer = view.receive(message);
      answers.push(answer);
      // It may fail before `answered` looks at it, which each test ends with, and which passes the error on.
      answer.catch(() => {});
    },
    getState: () => kept,
    setState: (state: unknown) => void (kept = state),
  }));
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(() => import("./main"));

  /** Waits until the Core has dealt with all that the page sent. */
  const answered = () => act(async () => void (await Promise.all(answers.splice(0))));
  const field = (label: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
  const click = (target: HTMLElement) => act(async () => target.click());
  await answered();
  return {
    repo,
    sent,
    posted,
    answered,
    click,
    emit: (event: Parameters<typeof emit>[0]) => act(async () => emit(event)),
    ticket: () => field("Ticket number or web address (optional)"),
    description: () => field("What is it about? (optional)"),
    request: () => field("What do you want to do?"),
    type: (target: HTMLInputElement | HTMLTextAreaElement | null, text: string) =>
      act(async () => {
        // React only notices a value that wasn't set through the element's own property.
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")!.set!.call(target, text);
        target!.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    showWorkflow: async (title: string) => {
      await click(button(title));
      await answered();
      expect(document.querySelector("header h2")?.textContent).toBe(title);
    },
    submit: () => click(document.querySelector<HTMLElement>("header form button")!),
  };
}

describe("The start form", () => {
  test("is empty for the next Run, also when the state is posted while the Run is still being saved", async () => {
    const { repo, posted, answered, description, emit, showWorkflow, submit, ticket, type } = await openPage();
    await type(ticket(), "4");
    await type(description(), "Login fails");
    const { reached, save } = holdSaving(repo);
    await submit();
    await reached;
    const before = posted.length;
    await emit({ type: "running", running: true });
    expect(posted.length).toBeGreaterThan(before);
    expect([ticket()?.value, description()?.value]).toEqual(["4", "Login fails"]);

    save();
    await answered();
    expect(description()).toBeNull();
    await showWorkflow("Refactor");
    expect([ticket()?.value, description()?.value]).toEqual(["", ""]);
  });

  test("still holds the Ticket and the description when the Ticket is rejected, also for another Workflow", async () => {
    const { answered, description, showWorkflow, submit, ticket, type } = await openPage();
    await type(ticket(), "four");
    await type(description(), "Login fails");
    await submit();
    await answered();
    expect(document.querySelector("header [role=alert]")?.textContent).toBe("The Ticket must be a number or a web address");
    expect([ticket()?.value, description()?.value]).toEqual(["four", "Login fails"]);

    await showWorkflow("Refactor");
    expect([ticket()?.value, description()?.value]).toEqual(["four", "Login fails"]);
  });

  test("still holds the description when the Run can't be saved, also for another Workflow", async () => {
    const { repo, answered, description, showWorkflow, submit, type } = await openPage();
    await type(description(), "Login fails");
    repo.write = () => Promise.reject(new Error("disk full"));
    await submit();
    await expect(answered()).rejects.toThrow("disk full");
    expect(description()?.value).toBe("Login fails");
    await showWorkflow("Refactor");
    expect(description()?.value).toBe("Login fails");
  });

  test("gives its Ticket and description to a recommended Run", async () => {
    const { sent, answered, click, description, emit, request, ticket, type } = await openPage();
    await type(request(), "What was asked");
    await click(button("Recommend a Workflow"));
    await answered();
    const recommendation = JSON.stringify({ workflow: "refactor", reason: "It is the design.", alternatives: [] });
    await emit({ type: "agentMessage", text: `\`\`\`skill-relay-recommendation\n${recommendation}\n\`\`\``, endsTurn: true, session: "s1" });
    await type(ticket(), "4");
    await type(description(), "Login fails");

    await click(button("Start Workflow Run", document.querySelector(".options")!));
    await answered();
    expect(sent.at(-1)).toEqual({ type: "startRun", workflowId: "refactor", ticket: "4", description: "Login fails" });
  });
});

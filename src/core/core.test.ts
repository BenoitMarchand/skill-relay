import { describe, expect, test } from "vitest";
import { createCore, type AgentAdapter, type ToView } from "./index";

const fakeAdapter = (): AgentAdapter => ({ name: "Fake Agent" });
const untranslated = (message: string) => message;

describe("Core", () => {
  test("a view that reports ready receives a one-Step Workflow", () => {
    const core = createCore({ adapter: fakeAdapter(), translate: untranslated });
    const posted: ToView[] = [];

    const view = core.attachView({ post: (message) => posted.push(message) });
    view.receive({ type: "ready" });

    expect(posted).toEqual([
      {
        type: "state",
        state: {
          workflow: {
            id: "new-feature",
            title: "New feature",
            steps: [{ id: "grill", skill: "grill-with-docs" }],
          },
        },
      },
    ]);
  });

  test("the Workflow title reaches the view translated", () => {
    const french: Record<string, string> = { "New feature": "Nouvelle fonctionnalité" };
    const core = createCore({ adapter: fakeAdapter(), translate: (message) => french[message] ?? message });
    const posted: ToView[] = [];

    core.attachView({ post: (message) => posted.push(message) }).receive({ type: "ready" });

    expect(posted[0].state.workflow.title).toBe("Nouvelle fonctionnalité");
  });
});

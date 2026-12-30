import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createCore, type AgentEvent, type FromView, type RepoFiles, type ViewState } from "../core";
import { fakeAdapter } from "../core/fakeAdapter";
import { draftAfter, withStartForm } from "./startForm";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");

/** The page with this draft in its start form, on a real Core: what matters is which states that posts, and when. */
async function openForm(draft: string) {
  const files: Record<string, string> = {};
  const repo: RepoFiles = {
    list: async (folder) => Object.keys(files).filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1)),
    read: async (path) => files[path],
    write: async (path, text) => void (files[path] = text),
    delete: async (path) => void delete files[path],
  };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: fakeAdapter({ followSession: (listener) => ((emit = listener), () => {}) }),
    translate: (message) => message,
    defaultSkillPack,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
  });
  await core.loadRuns();
  core.followAgent((error) => {
    throw error;
  });
  const page = { draft, posted: [] as Extract<ViewState, { kind: "workflows" }>[] };
  const view = core.attachView({
    post: ({ state }) => {
      if (state.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
      page.posted.push(state);
      page.draft = draftAfter(state, page.draft);
    },
  });
  await view.receive({ type: "ready" });
  return {
    page,
    repo,
    view,
    emit: (event: AgentEvent) => emit(event),
    shown: () => page.posted.at(-1)!,
    start: (ticket = "") => view.receive({ type: "startRun", workflowId: "bug-fix", ticket, description: page.draft }),
  };
}

describe("The draft of the description", () => {
  test("is cleared once the Run that has it is shown", async () => {
    const { page, shown, start } = await openForm("  Login fails\non Safari ");
    expect(page.draft).toBe("  Login fails\non Safari ");
    await start();
    expect(shown().run?.description).toBe("Login fails\non Safari");
    expect(page.draft).toBe("");
  });

  test("is kept when the Ticket is rejected", async () => {
    const { page, shown, start } = await openForm("Login fails");
    await start("four");
    expect(shown().start?.error).toBe("The Ticket must be a number or a web address");
    expect(page.draft).toBe("Login fails");
  });

  test("is kept when the Run can't be saved", async () => {
    const { page, repo, shown, start } = await openForm("Login fails");
    repo.write = () => Promise.reject(new Error("disk full"));
    const before = page.posted.length;
    await expect(start()).rejects.toThrow("disk full");
    expect(page.posted.length).toBeGreaterThan(before);
    expect(shown().run).toBeUndefined();
    expect(page.draft).toBe("Login fails");
  });

  test("is kept when the state is posted while the Run is still being saved, and cleared after", async () => {
    const { page, repo, emit, shown, start } = await openForm("Login fails");
    const { write } = repo;
    let save!: () => void;
    const saving = new Promise<void>((reached) => {
      repo.write = async (path, text) => {
        if (path.startsWith(".skill-relay/runs/")) {
          await new Promise<void>((resolve) => {
            save = resolve;
            reached();
          });
        }
        await write(path, text);
      };
    });
    const started = start();
    await saving;
    const before = page.posted.length;
    emit({ type: "running", running: true });
    expect(page.posted.length).toBeGreaterThan(before);
    expect(shown().run).toBeUndefined();
    expect(page.draft).toBe("Login fails");

    save();
    await started;
    expect(shown().run?.description).toBe("Login fails");
    expect(page.draft).toBe("");
  });

  test("is kept when a Run with another description is shown, or one without", async () => {
    const { page, shown, view } = await openForm("Login fails");
    await view.receive({ type: "startRun", workflowId: "bug-fix", ticket: "", description: "Search is slow" });
    expect(shown().run?.description).toBe("Search is slow");
    expect(page.draft).toBe("Login fails");
    await view.receive({ type: "startRun", workflowId: "refactor", ticket: "4" });
    expect(shown().run).toMatchObject({ ticket: { label: "#4" } });
    expect(shown().run).not.toHaveProperty("description");
    expect(page.draft).toBe("Login fails");
  });
});

describe("A Run started from a Workflow Recommendation", () => {
  const recommended: FromView = { type: "startRun", workflowId: "bug-fix", ticket: "7", description: "What was asked" };

  test.each([
    ["both", { ticket: " 4 ", description: " Login fails\n" }, { ticket: "4", description: "Login fails" }],
    ["only a Ticket", { ticket: "4", description: " \n" }, { ticket: "4", description: "What was asked" }],
    ["only a description", { ticket: " ", description: "Login fails" }, { ticket: "7", description: "Login fails" }],
    ["nothing", { ticket: "", description: "" }, { ticket: "7", description: "What was asked" }],
  ])("gets what the start form holds, and otherwise its own: %s filled in", (_, form, expected) => {
    expect(withStartForm(recommended, form)).toEqual({ type: "startRun", workflowId: "bug-fix", ...expected });
  });

  test("only starting a Run takes anything from the form", () => {
    const show: FromView = { type: "selectWorkflow", workflowId: "bug-fix" };
    expect(withStartForm(show, { ticket: "4", description: "Login fails" })).toEqual(show);
  });
});

import { arch, homedir, release, type } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import defaultSkillPack from "../skill-packs/default.yaml";
import { createClaudeCodeAdapter } from "./adapters/claudeCode";
import type { OpenedTerminal } from "./adapters/openedTerminals";
import { createCore, RUNS_FOLDER, SKILL_PACKS_FOLDER, type AgentAdapter, type FromView, type RunSummary, type SetupItem, type SetupStatus } from "./core";
import { messageOf } from "./core/yamlText";
import { issueUrl } from "./issueReport";
import { createRepoFiles } from "./repoFiles";

const SETTINGS = ["allowLoops", "keepRunsOutOfGit", "remoteControl"] as const;
const setting = (name: (typeof SETTINGS)[number]) =>
  vscode.workspace.getConfiguration("skillRelay").get(name, false);

/** Run by clicking a Run in the list; takes its id. */
const OPEN_RUN = "skillRelay.openRun";

/** Run from a Run in the list; takes the Run. */
const DELETE_RUN = "skillRelay.deleteRun";

/** Run by clicking the button of a Skill Pack; takes its id. */
const RUN_SETUP = "skillRelay.runSetup";

/** Where VS Code keeps which terminals Skill Relay opened, for this workspace on this computer. */
const OPENED_TERMINALS = "openedTerminals";

type SetupNode = { pack: SetupStatus } | { packId: string; item: SetupItem } | { packId: string; button: string };

/** Empty tree: the view shows its welcome content instead. */
const emptyTree: vscode.TreeDataProvider<never> = { getTreeItem: (e) => e, getChildren: () => [] };

/** Set while the extension is active. */
let closeCore: (() => Promise<void>) | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  const home = vscode.Uri.file(homedir());
  const adapter = createClaudeCodeAdapter({
    configDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    projectDirs: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    terminals: () => vscode.window.terminals,
    openTerminal: (options) => vscode.window.createTerminal(options),
    openedTerminals: {
      read: () => context.workspaceState.get<OpenedTerminal[]>(OPENED_TERMINALS, []),
      write: (opened) => context.workspaceState.update(OPENED_TERMINALS, opened),
    },
    remoteControl: () => setting("remoteControl"),
    clipboard: vscode.env.clipboard,
  });
  const core = createCore({
    adapter,
    translate: (message, ...args) => vscode.l10n.t(message, ...args),
    defaultSkillPack,
    allowLoops: setting("allowLoops"),
    repo: folder && createRepoFiles(folder),
    // Its Skill Packs are the repo's when it is the folder that is open.
    home: folder?.toString() === home.toString() ? undefined : createRepoFiles(home),
    keepRunsOutOfGit: setting("keepRunsOutOfGit"),
  });
  closeCore = () => core.close();
  const renewing = setInterval(() => void core.renewProgress(), 60_000);
  let panel: vscode.WebviewPanel | undefined;
  let view: ReturnType<typeof core.attachView> | undefined;

  const send = (message: FromView) => {
    view?.receive(message).catch(showSaveError);
  };
  const loadRuns = () => {
    core.loadRuns().catch((error) => showError(vscode.l10n.t("The Workflow Runs could not be read: {0}", messageOf(error))));
  };

  const openWorkflow = () => {
    if (panel) {
      panel.reveal();
      return;
    }
    panel = vscode.window.createWebviewPanel(
      "skillRelay.workflow",
      vscode.l10n.t("Skill Relay: Workflow"),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
      },
    );
    panel.webview.html = renderHtml(panel.webview, context.extensionUri);
    view = core.attachView({ post: (message) => void panel?.webview.postMessage(message) });
    panel.webview.onDidReceiveMessage(send);
    panel.onDidDispose(() => {
      view?.detach();
      view = undefined;
      panel = undefined;
    });
  };

  // VS Code has no "container opened" event, so watch every section: any of them may be collapsed.
  const runsChanged = new vscode.EventEmitter<void>();
  const runsTree: vscode.TreeDataProvider<RunSummary> = {
    onDidChangeTreeData: runsChanged.event,
    getChildren: (parent) => (parent ? [] : core.listRuns()),
    getTreeItem: runItem,
  };
  const setupChanged = new vscode.EventEmitter<void>();
  const setupTree: vscode.TreeDataProvider<SetupNode> = {
    onDidChangeTreeData: setupChanged.event,
    getChildren: (parent) => {
      if (parent) return "pack" in parent ? setupNodes(parent.pack) : [];
      const packs = core.setupStatus();
      return packs.length === 1 ? setupNodes(packs[0]) : packs.map((pack) => ({ pack }));
    },
    getTreeItem: (node) => {
      if ("pack" in node) return setupPack(node.pack);
      return "item" in node ? setupItem(node.packId, node.item) : setupButton(node.packId, node.button);
    },
  };
  const refreshSetup = () => {
    core.refreshSetup().catch((error) => console.error("Skill Relay could not check the setup:", error));
  };
  const runSetup = async (packId: string) => {
    const problem = await core.runSetup(packId);
    if (problem) void vscode.window.showWarningMessage(problem);
  };
  const deleteRun = async (run: RunSummary) => {
    try {
      await core.deleteRun(run.id);
    } catch (error) {
      showError(vscode.l10n.t("The Workflow Run could not be deleted: {0}", messageOf(error)));
    }
  };
  const closeTerminal = async (run: RunSummary) => {
    if (await core.closeTerminal(run.id)) return;
    const text = vscode.l10n.t("No terminal of the Workflow Run {0} was closed: it is closed already, or another session runs there by now", nameOf(run));
    void vscode.window.showInformationMessage(text);
  };
  /** What the messages about a finished Run and about deleting one offer to do. */
  const DELETE = vscode.l10n.t("Delete");
  const CLOSE = vscode.l10n.t("Close Terminal");
  const DELETE_AND_CLOSE = vscode.l10n.t("Delete and Close Terminal");
  const tidyUp = async (run: RunSummary, choice: string | undefined) => {
    // Closing goes first, since a deleted Run has no session any more by which to find its terminal.
    if (choice === CLOSE || choice === DELETE_AND_CLOSE) await closeTerminal(run);
    if (choice === DELETE || choice === DELETE_AND_CLOSE) await deleteRun(run);
  };
  const confirmDeleteRun = async (run: RunSummary) => {
    const hasTerminal = await core.hasTerminal(run.id);
    const detail = [
      startOf(run),
      vscode.l10n.t("Its file will be deleted, with the Answers saved in it."),
      hasTerminal && vscode.l10n.t("The terminal that Skill Relay opened for it is still open."),
    ].filter(Boolean).join("\n");
    const question = vscode.l10n.t("Delete the Workflow Run {0}?", nameOf(run));
    await tidyUp(run, await vscode.window.showWarningMessage(question, { modal: true, detail }, DELETE, ...(hasTerminal ? [DELETE_AND_CLOSE] : [])));
  };
  const offerToDeleteRun = async (run: RunSummary) => {
    const hasTerminal = await core.hasTerminal(run.id);
    const question = hasTerminal
      ? vscode.l10n.t(
          "The Workflow Run {0} is finished. Do you want to delete it, with the Answers saved in it, or close the terminal that Skill Relay opened for it?",
          nameOf(run),
        )
      : vscode.l10n.t("The Workflow Run {0} is finished. Do you want to delete it, with the Answers saved in it?", nameOf(run));
    const buttons = [...(hasTerminal ? [DELETE_AND_CLOSE, CLOSE] : []), DELETE, vscode.l10n.t("Keep")];
    const choice = await vscode.window.showInformationMessage(question, ...buttons);
    // The message may have stayed open for long.
    if ((choice === DELETE || choice === CLOSE || choice === DELETE_AND_CLOSE) && core.listRuns().some(({ id, state }) => id === run.id && state === "unfinished")) {
      const text = vscode.l10n.t("The Workflow Run {0} is in progress again, so nothing was deleted or closed", nameOf(run));
      void vscode.window.showInformationMessage(text);
      return;
    }
    await tidyUp(run, choice);
  };
  const setupSection = vscode.window.createTreeView("skillRelay.setup", { treeDataProvider: setupTree });
  const sections = [
    vscode.window.createTreeView("skillRelay.runs", { treeDataProvider: runsTree }),
    setupSection,
    vscode.window.createTreeView("skillRelay.about", { treeDataProvider: emptyTree }),
  ];
  let sidebarOpen = false;
  const onSidebarChange = () => {
    const wasOpen = sidebarOpen;
    sidebarOpen = sections.some((section) => section.visible);
    if (sidebarOpen && !wasOpen) openWorkflow();
  };
  for (const section of sections) section.onDidChangeVisibility(onSidebarChange);
  // The first click activates the extension with the sidebar already showing, so no change event follows.
  onSidebarChange();

  /** The Setup Checks change with the Skill Packs, and so do the files to watch. */
  let setupWatcher: vscode.Disposable | undefined;
  let watchedFiles = "";
  const followPacks = () => {
    refreshSetup();
    const files = [...new Set(core.setupFiles().flatMap(withParents))];
    if (!folder || files.join() === watchedFiles) return;
    watchedFiles = files.join();
    setupWatcher?.dispose();
    setupWatcher = files.length > 0 ? watch(folder, files, refreshSetup) : undefined;
  };
  const loadSkillPacks = () => core.loadSkillPacks().then(followPacks);

  if (folder) {
    // Teammates and Agents may change the Runs too, for example through a git pull.
    // Deleting a folder is reported for that folder only, so the folders are watched as well.
    context.subscriptions.push(
      watch(folder, [...withParents(RUNS_FOLDER), `${RUNS_FOLDER}/*`], loadRuns),
      watch(folder, [...withParents(SKILL_PACKS_FOLDER), `${SKILL_PACKS_FOLDER}/*`], loadSkillPacks),
    );
  }

  context.subscriptions.push(
    ...sections,
    { dispose: () => clearInterval(renewing) },
    runsChanged,
    setupChanged,
    { dispose: core.onRunsChange(() => runsChanged.fire()) },
    { dispose: core.onRunFinished((run) => void offerToDeleteRun(run)) },
    { dispose: core.onSetupChange(() => setupChanged.fire()) },
    { dispose: () => setupWatcher?.dispose() },
    // Skills are installed outside the repo, where nothing is watched, and so are the user's own Skill Packs.
    setupSection.onDidChangeVisibility(({ visible }) => visible && loadSkillPacks()),
    vscode.window.onDidChangeWindowState(({ focused }) => focused && (sidebarOpen || panel) && loadSkillPacks()),
    // Editing one of them in this window doesn't bring the focus back.
    vscode.workspace.onDidSaveTextDocument(({ uri }) => uri.path.includes(`/${SKILL_PACKS_FOLDER}/`) && loadSkillPacks()),
    vscode.commands.registerCommand("skillRelay.refreshSetup", loadSkillPacks),
    vscode.commands.registerCommand(RUN_SETUP, runSetup),
    vscode.commands.registerCommand(DELETE_RUN, confirmDeleteRun),
    vscode.commands.registerCommand("skillRelay.reportIssue", () => reportIssue(context.extension.packageJSON, adapter)),
    { dispose: core.followAgent(showSaveError) },
    vscode.commands.registerCommand(OPEN_RUN, (runId: string) => {
      openWorkflow();
      send({ type: "selectRun", runId });
    }),
    vscode.commands.registerCommand("skillRelay.openWorkflow", openWorkflow),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration("skillRelay.allowLoops")) {
        core.setAllowLoops(setting("allowLoops"));
        followPacks();
      }
      if (change.affectsConfiguration("skillRelay.keepRunsOutOfGit")) {
        core
          .setKeepRunsOutOfGit(setting("keepRunsOutOfGit"))
          .catch((error) => showError(vscode.l10n.t("The .gitignore file could not be changed: {0}", messageOf(error))));
      }
    }),
  );

  // The Runs may follow Workflows of the user's Skill Packs.
  void loadSkillPacks().finally(loadRuns);
  notifyMissingSkills(core).catch((error) => console.error("Skill Relay could not list the installed Skills:", error));
}

/** VS Code waits for it, but only for a few seconds. */
export const deactivate = (): Promise<void> | undefined => closeCore?.();

/** Opens a new issue in the browser. Nothing is sent until the user submits it there. */
async function reportIssue(manifest: { version: string; repository: { url: string } }, agent: AgentAdapter): Promise<void> {
  const url = issueUrl(manifest.repository.url, {
    extensionVersion: manifest.version,
    editor: `${vscode.env.appName} ${vscode.version}`,
    agent: { name: agent.name, version: await agent.findVersion().catch(() => undefined) },
    system: `${type()} ${release()} (${arch()})`,
    remote: vscode.env.remoteName,
    language: vscode.env.language,
    settings: Object.fromEntries(SETTINGS.map((name) => [name, setting(name)])),
  });
  // As text: a Uri would encode it a second time.
  await vscode.commands.executeCommand("vscode.open", url);
}

/** Each state's icon. The status next to it says the same in words. */
const RUN_ICONS: Record<RunSummary["state"], vscode.ThemeIcon> = {
  unfinished: new vscode.ThemeIcon("circle-large-outline"),
  finished: new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed")),
  unreadable: new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground")),
};

const nameOf = ({ title, ticket }: RunSummary) => (ticket ? `"${title}" (${ticket})` : `"${title}"`);

function startOf({ startedAt }: RunSummary): string | undefined {
  if (!startedAt) return undefined;
  const date = new Date(startedAt).toLocaleString(vscode.env.language, { dateStyle: "medium", timeStyle: "short" });
  return vscode.l10n.t("Started {0}", date);
}

function runItem(run: RunSummary): vscode.TreeItem {
  const { id, title, status, state, ticket } = run;
  const item = new vscode.TreeItem(title);
  item.id = id;
  item.iconPath = RUN_ICONS[state];
  item.contextValue = "run";
  item.description = ticket ? `${status} · ${ticket}` : status;
  item.tooltip = startOf(run);
  item.command = { command: OPEN_RUN, title: vscode.l10n.t("Open Workflow Run"), arguments: [id] };
  return item;
}

/** What the Setup view shows for one Skill Pack. */
const setupNodes = ({ packId, items, run }: SetupStatus): SetupNode[] => [
  ...items.map((item) => ({ packId, item })),
  ...(run ? [{ packId, button: run.label }] : []),
];

function setupPack({ packId, title }: SetupStatus): vscode.TreeItem {
  const item = new vscode.TreeItem(title, vscode.TreeItemCollapsibleState.Expanded);
  item.id = packId;
  return item;
}

function setupItem(packId: string, { id, label, passed, detail, installUrl }: SetupItem): vscode.TreeItem {
  const item = new vscode.TreeItem(label);
  item.id = `${packId}#${id}`;
  item.iconPath = passed
    ? new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
    : new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"));
  // The icon alone says nothing to a screen reader.
  item.accessibilityInformation = { label: [label, passed ? vscode.l10n.t("Passed") : vscode.l10n.t("Failed"), detail].filter(Boolean).join(", ") };
  item.description = detail;
  item.tooltip = detail ?? label;
  if (installUrl) {
    const title = vscode.l10n.t("How to Install");
    item.tooltip = `${detail}\n${title}: ${installUrl}`;
    item.command = { command: "vscode.open", title, arguments: [vscode.Uri.parse(installUrl)] };
  }
  return item;
}

function setupButton(packId: string, label: string): vscode.TreeItem {
  const item = new vscode.TreeItem(label);
  item.iconPath = new vscode.ThemeIcon("play");
  item.command = { command: RUN_SETUP, title: label, arguments: [packId] };
  return item;
}

/** Calls back when one of these files or folders changes. */
function watch(folder: vscode.Uri, paths: string[], onChange: () => void): vscode.Disposable {
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, `{${paths.join(",")}}`));
  return vscode.Disposable.from(watcher, watcher.onDidCreate(onChange), watcher.onDidChange(onChange), watcher.onDidDelete(onChange));
}

/** The path and the folders it is in. */
const withParents = (path: string) => path.split("/").map((_, i, names) => names.slice(0, i + 1).join("/"));

function showError(message: string): void {
  void vscode.window.showErrorMessage(message);
}

function showSaveError(error: unknown): void {
  showError(vscode.l10n.t("The Workflow Run could not be saved: {0}", messageOf(error)));
}

async function notifyMissingSkills(core: ReturnType<typeof createCore>): Promise<void> {
  const missing = await core.findMissingSkills();
  if (!missing) return;
  const { message, installUrl } = missing;
  const howToInstall = vscode.l10n.t("How to Install");
  const choice = await vscode.window.showWarningMessage(message, ...(installUrl ? [howToInstall] : []));
  if (choice && installUrl) await vscode.env.openExternal(vscode.Uri.parse(installUrl));
}

function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const asset = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", file));
  const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset("webview.css")}">
  <title>Skill Relay</title>
</head>
<body>
  <div id="root">${vscode.l10n.t("Loading…")}</div>
  <script nonce="${nonce}" src="${asset("webview.js")}"></script>
</body>
</html>`;
}

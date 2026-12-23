import { homedir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import defaultSkillPack from "../skill-packs/default.yaml";
import { createClaudeCodeAdapter } from "./adapters/claudeCode";
import { createCore, RUNS_FOLDER, type FromView, type RunSummary } from "./core";
import { messageOf } from "./core/yamlText";
import { createRepoFiles } from "./repoFiles";

const setting = (name: "allowLoops" | "keepRunsOutOfGit") =>
  vscode.workspace.getConfiguration("skillRelay").get(name, false);

/** Run by clicking a Run in the list; takes its id. */
const OPEN_RUN = "skillRelay.openRun";

/** Empty tree: the view shows its welcome content instead. */
const emptyTree: vscode.TreeDataProvider<never> = { getTreeItem: (e) => e, getChildren: () => [] };

export function activate(context: vscode.ExtensionContext): void {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  const core = createCore({
    adapter: createClaudeCodeAdapter({
      configDir: process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
      projectDirs: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      terminals: () => vscode.window.terminals,
      openTerminal: (options) => vscode.window.createTerminal(options),
      clipboard: vscode.env.clipboard,
    }),
    translate: (message, ...args) => vscode.l10n.t(message, ...args),
    defaultSkillPack,
    allowLoops: setting("allowLoops"),
    repo: folder && createRepoFiles(folder),
    keepRunsOutOfGit: setting("keepRunsOutOfGit"),
  });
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
  const sections = [
    vscode.window.createTreeView("skillRelay.runs", { treeDataProvider: runsTree }),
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

  if (folder) {
    // Teammates and Agents may change the Runs too, for example through a git pull.
    // Deleting a folder is reported for that folder only, so the folders are watched as well.
    const folders = RUNS_FOLDER.split("/").map((_, i, names) => names.slice(0, i + 1).join("/"));
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, `{${[...folders, `${RUNS_FOLDER}/*`].join(",")}}`),
    );
    context.subscriptions.push(
      watcher,
      watcher.onDidCreate(loadRuns),
      watcher.onDidChange(loadRuns),
      watcher.onDidDelete(loadRuns),
    );
  }

  context.subscriptions.push(
    ...sections,
    runsChanged,
    { dispose: core.onRunsChange(() => runsChanged.fire()) },
    { dispose: core.followAgent(showSaveError) },
    vscode.commands.registerCommand(OPEN_RUN, (runId: string) => {
      openWorkflow();
      send({ type: "selectRun", runId });
    }),
    vscode.commands.registerCommand("skillRelay.openWorkflow", openWorkflow),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration("skillRelay.allowLoops")) core.setAllowLoops(setting("allowLoops"));
      if (change.affectsConfiguration("skillRelay.keepRunsOutOfGit")) {
        core
          .setKeepRunsOutOfGit(setting("keepRunsOutOfGit"))
          .catch((error) => showError(vscode.l10n.t("The .gitignore file could not be changed: {0}", messageOf(error))));
      }
    }),
  );

  loadRuns();
  notifyMissingSkills(core).catch((error) => console.error("Skill Relay could not list the installed Skills:", error));
}

export function deactivate(): void {}

function runItem({ id, title, status, ticket, startedAt }: RunSummary): vscode.TreeItem {
  const item = new vscode.TreeItem(title);
  item.id = id;
  item.description = ticket ? `${status} · ${ticket}` : status;
  if (startedAt) {
    const date = new Date(startedAt).toLocaleString(vscode.env.language, { dateStyle: "medium", timeStyle: "short" });
    item.tooltip = vscode.l10n.t("Started {0}", date);
  }
  item.command = { command: OPEN_RUN, title: vscode.l10n.t("Open Workflow Run"), arguments: [id] };
  return item;
}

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

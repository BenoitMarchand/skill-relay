import * as vscode from "vscode";
import defaultSkillPack from "../skill-packs/default.yaml";
import { createCore, type AgentAdapter, type FromView } from "./core";

// Placeholder until the Claude Code Adapter exists (#5).
const adapter: AgentAdapter = { name: "Claude Code" };

/** Empty tree: the view shows its welcome content instead. */
const emptyTree: vscode.TreeDataProvider<never> = { getTreeItem: (e) => e, getChildren: () => [] };

export function activate(context: vscode.ExtensionContext): void {
  const core = createCore({
    adapter,
    translate: (message, ...args) => vscode.l10n.t(message, ...args),
    defaultSkillPack,
  });
  let panel: vscode.WebviewPanel | undefined;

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
    const view = core.attachView({ post: (message) => void panel?.webview.postMessage(message) });
    panel.webview.onDidReceiveMessage((message: FromView) => view.receive(message));
    panel.onDidDispose(() => (panel = undefined));
  };

  // VS Code has no "container opened" event, so watch every section: any of them may be collapsed.
  const sections = ["skillRelay.runs", "skillRelay.about"].map((id) =>
    vscode.window.createTreeView(id, { treeDataProvider: emptyTree }),
  );
  let sidebarOpen = false;
  const onSidebarChange = () => {
    const wasOpen = sidebarOpen;
    sidebarOpen = sections.some((section) => section.visible);
    if (sidebarOpen && !wasOpen) openWorkflow();
  };
  for (const section of sections) section.onDidChangeVisibility(onSidebarChange);
  // The first click activates the extension with the sidebar already showing, so no change event follows.
  onSidebarChange();

  context.subscriptions.push(
    ...sections,
    vscode.commands.registerCommand("skillRelay.openWorkflow", openWorkflow),
  );
}

export function deactivate(): void {}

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

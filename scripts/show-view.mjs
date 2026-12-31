// Run by `npm run show-view`: draws the view in a hidden Chrome or Edge, with what a real Core posts in a scene of
// show-view/scenes.ts, and saves the picture. For looking at a change, and for the pictures of a pull request.
//
// npm run show-view -- extra-step [--ref origin/develop] [--width 1100] [--height 640] [--light]
import { spawnSync } from "node:child_process";
import console from "node:console";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as esbuild from "esbuild";
import { withVersion } from "./otherVersion.mjs";
import { deleteFolders } from "./realClaude.mjs";

const { PROGRAMFILES = "", LOCALAPPDATA = "" } = process.env;
const BROWSERS = [
  process.env.BROWSER_PATH ?? "",
  join(PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
  join(LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
  join(process.env["PROGRAMFILES(X86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
/** The colours of VS Code's own themes, which the page gets from VS Code otherwise. */
const THEMES = {
  dark: {
    "button-background": "#0078d4", "button-foreground": "#ffffff", "button-secondaryBackground": "#313131", "button-secondaryForeground": "#cccccc",
    descriptionForeground: "#9d9d9d", "editor-background": "#1f1f1f", "editor-foreground": "#cccccc", "editorWidget-background": "#202020",
    "editorWidget-foreground": "#cccccc", errorForeground: "#f85149", focusBorder: "#0078d4", "input-background": "#313131", "input-border": "#3c3c3c",
    "input-foreground": "#cccccc", "input-placeholderForeground": "#989898", "testing-iconPassed": "#73c991", "widget-border": "#313131",
  },
  light: {
    "button-background": "#005fb8", "button-foreground": "#ffffff", "button-secondaryBackground": "#e5e5e5", "button-secondaryForeground": "#3b3b3b",
    descriptionForeground: "#3b3b3b", "editor-background": "#ffffff", "editor-foreground": "#3b3b3b", "editorWidget-background": "#f8f8f8",
    "editorWidget-foreground": "#3b3b3b", errorForeground: "#f85149", focusBorder: "#005fb8", "input-background": "#ffffff", "input-border": "#cecece",
    "input-foreground": "#3b3b3b", "input-placeholderForeground": "#767676", "testing-iconPassed": "#388a34", "widget-border": "#e5e5e5",
  },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { ref: { type: "string" }, width: { type: "string", default: "1100" }, height: { type: "string", default: "640" }, light: { type: "boolean", default: false } },
});
const [name = ""] = positionals;
const browser = BROWSERS.find((path) => path && existsSync(path));
if (!browser) {
  console.log("Neither Chrome nor Edge was found. Name one in BROWSER_PATH.");
  process.exit(1);
}

const scratch = join(process.cwd(), ".scratch");
mkdirSync(scratch, { recursive: true });

/** Draws the scene with the code in this folder. */
async function draw(folder) {
  const work = mkdtempSync(join(tmpdir(), "skill-relay-view-"));
  try {
    const common = { bundle: true, logLevel: "warning" };
    // Both have to be over before the folder is deleted, also when one fails.
    const builds = await Promise.allSettled([
      esbuild.build({ ...common, entryPoints: [join(folder, "scripts/show-view/scenes.ts")], outfile: join(work, "scenes.cjs"), platform: "node", format: "cjs" }),
      esbuild.build({
        ...common, entryPoints: [join(folder, "src/webview/main.tsx")], outfile: join(work, "webview.js"), platform: "browser", format: "iife", target: "es2022",
        jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
      }),
    ]);
    const failed = builds.find(({ status }) => status === "rejected");
    if (failed) throw failed.reason;
    const { scenes, playScene } = createRequire(import.meta.url)(join(work, "scenes.cjs"));
    if (!Object.hasOwn(scenes, name)) {
      console.log(`Name a scene: ${Object.keys(scenes).join(", ")}`);
      return 1;
    }
    const state = await playScene(scenes[name], readFileSync(join(folder, "skill-packs/default.yaml"), "utf8"));
    const theme = Object.entries(THEMES[values.light ? "light" : "dark"]).map(([key, color]) => `--vscode-${key}: ${color};`).join(" ");
    const page = join(work, "page.html");
    writeFileSync(
      page,
      `<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="webview.css">
<style>:root { ${theme} --vscode-font-family: "Segoe UI", sans-serif; --vscode-editor-font-family: monospace; }
body { margin: 0; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font: 13px var(--vscode-font-family); }</style></head>
<body><div id="root"></div><script>
const state = ${JSON.stringify(state).replaceAll("<", "\\u003c")};
window.acquireVsCodeApi = () => ({ getState: () => undefined, setState() {}, postMessage({ type }) { if (type === "ready") window.postMessage({ type: "state", state }, "*"); } });
</script><script src="webview.js"></script></body></html>`,
    );
    const picture = join(scratch, `view-${name}${values.ref ? `-${values.ref.replace(/[^\w.-]+/g, "-")}` : ""}${values.light ? "-light" : ""}.png`);
    rmSync(picture, { force: true });
    spawnSync(
      browser,
      ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-breakpad", "--hide-scrollbars", `--user-data-dir=${join(work, "profile")}`, `--window-size=${values.width},${values.height}`, "--virtual-time-budget=3000", `--screenshot=${picture}`, pathToFileURL(page).href],
      { stdio: "ignore", timeout: 60_000 },
    );
    const drawn = existsSync(picture);
    console.log(drawn ? picture : `${browser} saved no picture.`);
    return drawn ? 0 : 1;
  } finally {
    // The browser may still be closing its profile.
    for (const problem of deleteFolders([work])) console.log(problem);
  }
}

const status = values.ref
  ? await withVersion(values.ref, (folder) => {
      // That version may not have this scene yet.
      cpSync("scripts/show-view", join(folder, "scripts/show-view"), { recursive: true });
      return draw(folder);
    })
  : await draw(process.cwd());
process.exit(status);

import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "coverage/", ".scratch/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    // The Core stays agent-neutral and editor-neutral.
    files: ["src/core/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [{ name: "vscode", message: "The Core must not depend on VS Code." }] }],
    },
  },
);

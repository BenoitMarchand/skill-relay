import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // Scripts check out other versions there, whose tests are not this one's.
  test: { exclude: [...configDefaults.exclude, ".scratch/**"] },
});

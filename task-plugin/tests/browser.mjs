// Isolate synthetic pairing state, including Firefox's startup profile lookup.
import { createRequire } from "node:module";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { warnWebKitTestEnvironment } from "../../client/scripts/playwright-keychain-guard.mjs";

export async function launchTaskBrowser(directory) {
  const name = process.env.QA_BROWSER || "chromium";
  if (!["chromium", "firefox", "webkit"].includes(name)) throw new Error("Unknown QA_BROWSER");
  const engine = createRequire(import.meta.url)(
    process.env.PLAYWRIGHT_PACKAGE || "../../client/node_modules/playwright",
  )[name];
  warnWebKitTestEnvironment(name);
  const options = { headless: true };
  if (name === "chromium") options.executablePath = process.env.CHROME;
  if (name === "firefox" && process.platform === "darwin") {
    const root = join(directory, "firefox");
    await mkdir(root, { recursive: true });
    options.env = { ...process.env, MOZ_APP_DATA: root, MOZ_LOCAL_APP_DATA: root };
  }
  return engine.launch(options);
}

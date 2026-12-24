// Measure a real first pairing and return visit using only disposable loopback Hosts.
// QA_REFERENCE_DIST can point at a second trusted production build for an A/B run.
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HubServer } from "../../dist/src/hub/server.js";
import { anyReadmeLabel } from "../../scripts/readme-appearance.mjs";
import { prepareReadmePairing } from "../../scripts/readme-pairing.mjs";
import { launchTaskBrowser } from "./browser.mjs";

const limited = process.env.QA_LIMITED === "1";
const rounds = Number(process.env.QA_SAMPLES ?? 1);
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 30, "QA_SAMPLES must be 1–30");
const builds = [["current", resolve("client/dist")]];
if (process.env.QA_REFERENCE_DIST) builds.unshift(["reference", resolve(process.env.QA_REFERENCE_DIST)]);
for (const [, dir] of builds) await access(join(dir, "index.html"));
const locales = limited ? ["zh-CN"] : ["zh-CN", "en-US", "ja-JP"];
const rows = [];

async function measure(browser, stateDir, clientDir, locale) {
  const hub = await HubServer.start({ stateDir, clientDir, host: "127.0.0.1", port: 0 });
  let context;
  try {
    await hub.profile.update({ name: "Polaris Lab", revision: (await hub.profile.read()).revision });
    context = await browser.newContext({
      locale,
      viewport: { width: 1200, height: 830 },
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(55000);
    if (limited) {
      assert.equal(browser.browserType().name(), "chromium", "QA_LIMITED requires Chromium");
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 80,
        downloadThroughput: 8_000_000 / 8,
        uploadThroughput: 2_000_000 / 8,
        connectionType: "cellular4g",
      });
    }
    let requests = 0;
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.name));
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/pair") requests++;
    });
    const submit = page.getByRole("button", { name: anyReadmeLabel("配对此设备") });
    const code = page.getByLabel(anyReadmeLabel("配对码"));
    const tasks = page.getByRole("button", { name: /^(?:任务|Task|Tasks|タスク)$/ }).first();
    const started = Date.now();
    await page.goto(hub.url);
    await submit.waitFor();
    const cold = await page.evaluate(() => {
      const scripts = performance
        .getEntriesByType("resource")
        .filter((entry) => new URL(entry.name).pathname.endsWith(".js"));
      return {
        firstMs: Math.round(performance.now()),
        scripts: scripts.length,
        decodedBytes: scripts.reduce((sum, script) => sum + script.decodedBodySize, 0),
        encodedBytes: scripts.reduce((sum, script) => sum + script.encodedBodySize, 0),
      };
    });
    await prepareReadmePairing(page, hub);
    const click = Date.now();
    await submit.click();
    await code.waitFor();
    const codeMs = Date.now() - click;
    assert.equal(await tasks.isVisible(), false);
    const approved = Date.now();
    await hub.auth.approve(await code.innerText(), "local-owner");
    await code.waitFor({ state: "hidden" });
    await tasks.waitFor();
    const approvedMs = Date.now() - approved;
    await tasks.click();
    await page.locator(".tt-add").waitFor();
    const firstUseMs = Date.now() - started;
    const reload = Date.now();
    await page.reload();
    await tasks.waitFor();
    const reloadMs = Date.now() - reload;
    await tasks.click();
    await page.locator(".tt-add").waitFor();
    const returnMs = Date.now() - reload;
    assert.equal(requests, 1);
    assert.deepEqual(errors, []);
    return { ...cold, codeMs, approvedMs, firstUseMs, reloadMs, returnMs };
  } finally {
    try {
      await context?.close();
    } finally {
      await hub.close();
    }
  }
}

function median(numbers) {
  const sorted = numbers.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const root = await mkdtemp(join(tmpdir(), "polaris-startup-"));
let browser;
try {
  browser = await launchTaskBrowser(root);
  for (let n = 0; n < rounds; n++) {
    for (const locale of locales) {
      for (const [build, dir] of n % 2 ? builds.toReversed() : builds) {
        const sample = await measure(browser, join(root, String(rows.length)), dir, locale);
        console.log(JSON.stringify({ build, locale, limited, sample }));
        rows.push({ build, sample });
      }
    }
  }
  for (const [build] of builds) {
    const samples = rows.filter((row) => row.build === build).map((row) => row.sample);
    const values = Object.fromEntries(
      Object.keys(samples[0]).map((key) => [key, median(samples.map((row) => row[key]))]),
    );
    console.log(JSON.stringify({ build, count: samples.length, limited, median: values }));
  }
} finally {
  try {
    await browser?.close();
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TAILSCALE_STATUS_ARGS, tailscaleDiagnostic } from "../src/host-cli/tailscale-status.js";

const status = {
  BackendState: "Running", Version: "1.80.0",
  Self: { Online: true, HostName: "private-host-name", DNSName: "host.example.invalid.", TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::7"] },
  Peer: { "nodekey:fixture": { HostName: "someone-else", TailscaleIPs: ["198.51.100.99"] } },
};

let directory: string;
let command: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "tailscale-status-"));
  command = path.join(directory, "tailscale");
  // Reuse a fixed executable. Starting a newly written script for each
  // response can exhaust the diagnostic timeout before it even runs.
  await writeFile(command, `#!/bin/sh
case "$TEST_RESPONSE" in
  slow) exec sleep 5 ;;
  fail) exit 1 ;;
  running) printf '%s ' "$@" > "$TEST_DIR/argv.txt" ;;
esac
exec cat "$TEST_DIR/$TEST_RESPONSE"
`, { mode: 0o700 });
  await Promise.all(Object.entries({
    running: JSON.stringify(status),
    stopped: JSON.stringify({ BackendState: "Stopped", Self: null }),
    signedOut: JSON.stringify({ BackendState: "NeedsLogin", Self: { Online: false, TailscaleIPs: null }, AuthURL: "https://login.invalid/private", Peer: null }),
    malformed: "not-json",
    oversized: JSON.stringify({ BackendState: "Running", Pad: "a".repeat(300_000) }),
  }).map(([name, value]) => writeFile(path.join(directory, name), value)));
});
afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

function fixture(response: string) {
  return { commands: [command], env: { PATH: process.env.PATH, TEST_DIR: directory, TEST_RESPONSE: response } };
}

it("runs a fixed argv and reports only this node's sanitized state", async () => {
  const result = await tailscaleDiagnostic(["100.64.0.1", "192.0.2.8"], fixture("running"));
  expect(result).toEqual({ available: true, backendState: "Running", online: true, addresses: [{ address: "100.64.0.1", held: true }, { address: "192.0.2.8", held: false }] });
  expect((await readFile(path.join(directory, "argv.txt"), "utf8")).trim()).toBe(TAILSCALE_STATUS_ARGS.join(" "));
  expect(JSON.stringify(result)).not.toMatch(/private-host|someone-else|198\.51\.100\.99|example\.invalid|ts\.net|Peer|fd7a/);
});

it("tries the next command when one is missing", async () => {
  const absent = path.join(directory, "absent");
  expect(await tailscaleDiagnostic([], { commands: [absent] })).toEqual({ available: false, reason: "missing" });
  expect(await tailscaleDiagnostic([], { ...fixture("stopped"), commands: [absent, command] })).toEqual({ available: true, backendState: "Stopped", addresses: [] });
});

it("bounds slow tailscale status checks", async () => {
  const started = performance.now();
  expect(await tailscaleDiagnostic([], { ...fixture("slow"), timeoutMs: 200 })).toEqual({ available: false, reason: "timeout" });
  expect(performance.now() - started).toBeLessThan(3000);
});

it.each([["fail", "failed"], ["malformed", "invalid"], ["oversized", "invalid"]])("rejects %s tailscale output", async (response, reason) => {
  expect(await tailscaleDiagnostic([], fixture(response))).toEqual({ available: false, reason });
});

it("reports a signed-out node whose real CLI response has null TailscaleIPs", async () => {
  expect(await tailscaleDiagnostic(["100.64.0.1"], fixture("signedOut"))).toEqual({
    available: true, backendState: "NeedsLogin", online: false, addresses: [{ address: "100.64.0.1", held: false }],
  });
});

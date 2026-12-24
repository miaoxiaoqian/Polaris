import { generateKeyPairSync, sign, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubServer } from "../../src/hub/server.ts";
import { deviceProof } from "../../src/hub/auth.ts";
export async function host() {
  const stateDir = await mkdtemp(join(tmpdir(), "tb-local-"));
  const hub = await HubServer.start({
    stateDir,
    clientDir: join(process.cwd(), "client/dist"),
    host: "127.0.0.1",
    port: 0,
  });
  const close = async () => {
    await hub.close();
    await rm(stateDir, { force: true, recursive: true });
  };
  try {
    const keys = generateKeyPairSync("ed25519"),
      deviceId = "board_test_device",
      ip = "127.0.0.1";
    const p = await hub.auth.pair(
      {
        deviceId,
        name: "Board QA",
        platform: "web",
        publicKey: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      },
      ip,
    );
    await hub.auth.approve(p.code, "local-owner");
    const authenticate = async () => {
      const nonce = randomBytes(32).toString("base64url");
      const c = await hub.auth.challenge("board_qa", deviceId, nonce, ip);
      return hub.auth.authenticate(
        "board_qa",
        sign(null, deviceProof(deviceId, c.nonce, nonce), keys.privateKey).toString("base64"),
      );
    };
    const session = await authenticate();
    const renew = async () => Object.assign(session, await authenticate());
    const url = hub.url + "/api/task-panel";
    const request = (data, params = {}) =>
      fetch(url + "?" + new URLSearchParams(params), {
        method: data ? "POST" : "GET",
        headers: { authorization: `Bearer ${session.token}`, "content-type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      });
    return { hub, request, url, close, session, renew, stateDir };
  } catch (e) {
    await close();
    throw e;
  }
}

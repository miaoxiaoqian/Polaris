import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sqlite3 from "sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSuperAgentCommand } from "../src/host-cli/superagent.js";

const run = promisify(execFile);

function queryDb(file: string, sql: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, err => {
      if (err) return reject(err);
      db.all(sql, (e, rows) => db.close(() => e ? reject(e) : resolve(rows)));
    });
  });
}

describe("SuperAgent 独立数据库迁移/备份/回滚 CLI 脚本", () => {
  let dir: string, dbFile: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "polaris-sa-cli-db-"));
    dbFile = path.join(dir, "standalone.sqlite");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function cli(...args: string[]) {
    const { stdout } = await run(process.execPath, ["--import", "tsx", "scripts/superagent-db.mjs", ...args], { cwd: process.cwd(), timeout: 30_000 });
    return JSON.parse(stdout);
  }

  it("status → migrate → backup → export → rollback（无 --backup 拒绝执行）全链路", async () => {
    // Pre-create a non-superagent marker table to verify migration/rollback isolation.
    const s0 = await cli("status", "--db", dbFile);
    expect(s0.currentVersion).toBe(0);

    const m1 = await cli("migrate", "--db", dbFile);
    expect(m1.applied).toEqual([1, 2, 3]);
    const m2 = await cli("migrate", "--db", dbFile);
    expect(m2.applied).toEqual([]); // idempotent

    const s1 = await cli("status", "--db", dbFile);
    expect(s1.currentVersion).toBe(3);

    await new Promise<void>((resolve, reject) => {
      const db = new sqlite3.Database(dbFile, e => {
        if (e) return reject(e);
        db.run("CREATE TABLE user_keep(id TEXT PRIMARY KEY, v TEXT)", e2 => {
          if (e2) return reject(e2);
          db.run("INSERT INTO user_keep VALUES('a','keep-me')", e3 => {
            db.run("INSERT INTO sa_memories(id,owner_id,scope,kind,content,pinned,created_at,updated_at) VALUES('m1','owner','global','decision','重要决策内容',0,1,1)", e4 => db.close(() => e4 ? reject(e4) : resolve()));
          });
        });
      });
    });

    const exportOut = path.join(dir, "export.json");
    await cli("export", "--db", dbFile, "--out", exportOut);
    const exported = JSON.parse(await import("node:fs/promises").then(fs => fs.readFile(exportOut, "utf8")));
    expect(exported.tables.sa_memories).toHaveLength(1);

    const backupPath = path.join(dir, "safety-backup.sqlite");
    await expect(run(process.execPath, ["--import", "tsx", "scripts/superagent-db.mjs", "rollback", "--db", dbFile, "--to", "0"], { cwd: process.cwd(), timeout: 30_000 })).rejects.toBeDefined();

    const rb = await cli("rollback", "--db", dbFile, "--to", "0", "--backup", backupPath);
    expect(rb.rolledBack).toEqual([3, 2, 1]);
    expect(await queryDb(dbFile, "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'sa_*'")).toEqual([]);
    expect(await queryDb(dbFile, "SELECT v FROM user_keep")).toEqual([{ v: "keep-me" }]);
    expect(await queryDb(backupPath, "SELECT content FROM sa_memories")).toEqual([{ content: "重要决策内容" }]);
  });
});

describe("Host CLI superagent 命令入口", () => {
  it("create 复用 --request-id 幂等键并请求正确路由；无 --yes 拒绝危险 retry", async () => {
    const calls: Array<{ route: string; method?: string; body?: unknown }> = [];
    const fakeClient = {
      request: async <T>(route: string, method = "GET", body?: unknown) => {
        calls.push({ route, method, body });
        return { ok: true } as T;
      },
    };
    const receipts: string[] = [];
    await runSuperAgentCommand(fakeClient, "create", undefined, { text: "任务内容", "request-id": "fixed-req-id", bot: "bot1" }, id => receipts.push(id));
    expect(receipts).toEqual(["fixed-req-id"]);
    expect(calls[0]).toMatchObject({ route: "/api/superagent/tasks", method: "POST", body: { requestId: "fixed-req-id", prompt: "任务内容", targetBotId: "bot1", autoStart: false } });

    await runSuperAgentCommand(fakeClient, "detail", "task_abc123", {}, undefined);
    expect(calls[1]).toMatchObject({ route: "/api/superagent/tasks/task_abc123" });

    await runSuperAgentCommand(fakeClient, "create", undefined, {text:"project test", "project-id":"p1", decompose:true, "independent-review":true});
    expect(calls[2]?.body).toMatchObject({projectId:"p1", decompose:true, independentReview:true,autoStart:false});
    await runSuperAgentCommand(fakeClient,"memories",undefined,{"project-id":"p1"});
    expect(calls[3]?.route).toBe("/api/superagent/memories?scope=project&scopeId=p1");
    await runSuperAgentCommand(fakeClient, "dispatch", "task_abc123", { "request-id": "dispatch-once", "expected-version": "7" });
    expect(calls[4]).toEqual({
      route: "/api/superagent/tasks/task_abc123/dispatch", method: "POST",
      body: { dispatchRequestId: "dispatch-once", expectedVersion: 7 },
    });
    await expect(runSuperAgentCommand(fakeClient, "retry", "task_abc123", {}, undefined)).rejects.toThrow("--yes");
  });
});

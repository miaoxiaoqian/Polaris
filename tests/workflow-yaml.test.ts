import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

describe("GitHub workflow YAML contracts", () => {
  const dir = path.resolve(import.meta.dirname, "../.github/workflows");
  const files = readdirSync(dir).filter(file => /\.ya?ml$/.test(file));

  it("discovers workflow definitions", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  for (const file of files) {
    it(`${file} parses cleanly with a defined trigger`, () => {
      const doc = parse(readFileSync(path.join(dir, file), "utf8"));
      expect(doc).toBeTruthy();
      const trigger = doc.on ?? doc["true"];
      expect(trigger).toBeTruthy();
    });
  }

  it("keeps node:test task-plugin tests out of Vitest collection and in npm test lifecycle", async () => {
    const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"));
    expect(pkg.scripts.posttest).toContain("test:node:task-plugin");
    const vitestConfig = readFileSync(path.resolve(import.meta.dirname, "../vitest.config.ts"), "utf8");
    expect(vitestConfig).toContain("task-plugin/tests/**");
    const ci = readFileSync(path.join(dir, "ci.yml"), "utf8");
    expect(ci).toContain("test:node:task-plugin");
  });
});

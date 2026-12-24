import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { UI_CATALOGS } from "../src/locales/ui-catalogs.js";
import { packedUiCatalogModule, startupTranslationKeys } from "../ui-catalog-assets.js";

async function load(english: Record<string, string>, japanese: Record<string, string>) {
  const module = packedUiCatalogModule(english, japanese);
  const url = "data:text/javascript;base64," + Buffer.from(module).toString("base64");
  return (await import(/* @vite-ignore */ url)).UI_CATALOGS as typeof UI_CATALOGS;
}

it("preserves every translation from both production dictionaries", async () => {
  const { en, ja } = UI_CATALOGS;
  const packed = await load(en, ja);
  expect({ ...packed.en }).toEqual(en);
  expect({ ...packed.ja }).toEqual(ja);
});

it("preserves empty translations, missing keys, and independent values", async () => {
  const packed = await load({ shared: "English", onlyEnglish: "" }, { shared: "Japanese", onlyJapanese: "unique" });
  expect({ ...packed.en }).toEqual({ shared: "English", onlyEnglish: "" });
  expect({ ...packed.ja }).toEqual({ shared: "Japanese", onlyJapanese: "unique" });
});

it("includes pairing and retry labels up front and leaves workspace translations for later", async () => {
  const keys = startupTranslationKeys(fileURLToPath(new URL("../src", import.meta.url)));
  const select = (catalog: Record<string, string>) =>
    Object.fromEntries(Object.entries(catalog).filter(([key]) => keys.has(key)));
  const packed = await load(select(UI_CATALOGS.en), select(UI_CATALOGS.ja));
  for (const key of ["配对此设备", "配对码", "聊天界面未能加载，请重试。", "无法加载所选语言，请重新打开 Polaris。"]) {
    for (const locale of ["en", "ja"]) {
      expect(packed[locale][key]).toBeTruthy();
      expect(packed[locale][key]).toBe(UI_CATALOGS[locale][key]);
    }
  }
  expect(packed.en["补充到当前任务"]).toBeUndefined();
  expect(UI_CATALOGS.en["补充到当前任务"]).toBeTruthy();
});

it("keeps full translations available without loading the other language for fallback", () => {
  expect(Object.keys(UI_CATALOGS.en).sort()).toEqual(Object.keys(UI_CATALOGS.ja).sort());
  for (const catalog of Object.values(UI_CATALOGS)) {
    expect(Object.keys(catalog).filter(key => !catalog[key]?.trim())).toEqual([]);
  }
});

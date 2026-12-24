import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript-api";
import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite";

type Catalog = Record<string, string>;

export function packedUiCatalogModule(english: Catalog, japanese: Catalog): string {
  const keys = new Set([...Object.keys(english), ...Object.keys(japanese)]);
  const rows = [...keys].map(key => [key,
    Object.hasOwn(english, key) ? english[key] : null,
    Object.hasOwn(japanese, key) ? japanese[key] : null,
  ]);
  // Keep first-view labels synchronous and share source-language keys.
  // Null distinguishes a missing translation from an empty string.
  return `export const UI_CATALOGS = (() => {
    const en = Object.create(null);
    const ja = Object.create(null);
    for (const [key, english, japanese] of ${JSON.stringify(rows)}) {
      if (english !== null) en[key] = english;
      if (japanese !== null) ja[key] = japanese;
    }
    return { en, ja };
  })();`;
}

// Discover literal translations for the initial shell and the pairing dialogs
// that can open before a Host is registered. Ignore type-only dependencies.
export function startupTranslationKeys(root: string): Set<string> {
  const keys = new Set<string>();
  const visited = new Set<string>();
  const scan = (file: string) => {
    if (visited.has(file)) return;
    visited.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const follow = (name: string) => {
      if (!name.startsWith(".") || !name.endsWith(".js")) return;
      const base = resolve(dirname(file), name.slice(0, -3));
      for (const ext of [".ts", ".tsx"]) if (existsSync(base + ext)) { scan(base + ext); break; }
    };
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node)) keys.add(node.text);
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        follow(node.moduleSpecifier.text);
      }
      if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        follow(node.moduleSpecifier.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  };
  for (const entry of ["main", "PairingCode", "PairingRouteOptions"]) scan(resolve(root, entry + ".tsx"));
  return keys;
}

export function uiCatalogAssets(): Plugin {
  const module = normalizePath(fileURLToPath(new URL("./src/locales/ui-catalogs.ts", import.meta.url)));
  const parse = (name: "en" | "ja"): Catalog => JSON.parse(readFileSync(new URL(`./src/locales/${name}.json`, import.meta.url), "utf8"));
  return {
    name: "polaris-pack-ui-catalogs",
    enforce: "pre",
    apply: "build",
    load(id) {
      if (id === module) {
        const keys = startupTranslationKeys(dirname(dirname(module)));
        const subset = (catalog: Catalog) => Object.fromEntries(Object.entries(catalog).filter(([key]) => keys.has(key)));
        return packedUiCatalogModule(subset(parse("en")), subset(parse("ja")));
      }
    },
  };
}

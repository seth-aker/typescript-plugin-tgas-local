import fs from "node:fs";
import path from "node:path";
import { gasRequire } from "tgas-local";
import { describe, expect, test } from "vitest";
import { createGasProject } from "./helpers/gasProject";
import { generateVirtualFile } from "./helpers/virtualFile";

const DEFAULT_MOCKS = ["Logger", "console", "MimeType"];

/** The names in GasGlobals, which aren't mixed up with the default mocks or esbuild's helpers. */
function hintedNames(gasDir: string) {
  const { manager } = generateVirtualFile(gasDir);
  const globals = manager
    .getVirtualDTSFileContents()
    .split("interface GasGlobals")[1]!
    .split("The services tgas-local")[0]!;
  return [...globals.matchAll(/^\s*(\w+):/gm)].map((match) => match[1]!).sort();
}
function runtimeNames(gasDir: string) {
  const gLib = gasRequire(gasDir, undefined, { fileOrder: "filesystem" });
  return Object.keys(gLib)
    .filter((name) => !name.startsWith("__") && !DEFAULT_MOCKS.includes(name))
    .sort();
}
function fn(name: string) {
  return `function ${name}() {}`;
}

describe("the files that are read", () => {
  test.each<[string, Record<string, string>, string[]]>([
    [
      ".ts, .js and .gs files",
      { "a.ts": fn("fromTs"), "b.js": fn("fromJs"), "c.gs": fn("fromGs") },
      ["fromGs", "fromJs", "fromTs"],
    ],
    ["nested directories", { "a/b/c/d.ts": fn("deep"), "e.ts": fn("shallow") }, ["deep", "shallow"]],
    [
      "not other extensions",
      {
        "a.ts": fn("kept"),
        "b.txt": fn("text"),
        "c.json": "{}",
        "d.html": "<p></p>",
        "e.tsx": fn("tsx"),
        "f.mjs": fn("mjs"),
      },
      ["kept"],
    ],
    [
      "not extensions in a different case",
      { "a.ts": fn("kept"), "b.TS": fn("upper"), "c.GS": fn("upperGs") },
      ["kept"],
    ],
    ["paths with spaces", { "my gas files/a b.ts": fn("spaced") }, ["spaced"]],
    ["paths with unicode", { "café/ñandú.ts": fn("unicode") }, ["unicode"]],
    ["not hidden directories", { ".hidden/a.ts": fn("hidden"), "b.ts": fn("kept") }, ["kept"]],
    ["not hidden files", { ".a.ts": fn("hidden"), "b.ts": fn("kept") }, ["kept"]],
    ["not node_modules", { "node_modules/dep/index.js": fn("fromDep"), "a.ts": fn("kept") }, ["kept"]],
    ["not nested node_modules", { "lib/node_modules/dep/index.js": fn("fromDep"), "a.ts": fn("kept") }, ["kept"]],
    [
      "declaration files, with no effect",
      { "a.d.ts": "declare function ambient(): void", "b.ts": fn("kept") },
      ["kept"],
    ],
  ])("%s, the same as gasRequire", (_name, files, expected) => {
    const gasDir = createGasProject(files);

    expect(hintedNames(gasDir)).toEqual(expected);
    expect(runtimeNames(gasDir)).toEqual(expected);
  });
});

describe("symbolic links", () => {
  test("to a file are read, the same as gasRequire", () => {
    const elsewhere = createGasProject({ "linked.ts": fn("viaFileLink") });
    const gasDir = createGasProject({ "a.ts": fn("kept") });
    fs.symlinkSync(path.join(elsewhere, "linked.ts"), path.join(gasDir, "link.ts"));

    expect(hintedNames(gasDir)).toEqual(["kept", "viaFileLink"]);
    expect(runtimeNames(gasDir)).toEqual(["kept", "viaFileLink"]);
  });

  test("to a directory are treated the same as gasRequire", () => {
    const elsewhere = createGasProject({ "linked.ts": fn("viaDirLink"), "deeper/more.ts": fn("deeperInLink") });
    const gasDir = createGasProject({ "a.ts": fn("kept") });
    fs.symlinkSync(elsewhere, path.join(gasDir, "link"));

    expect(hintedNames(gasDir)).toEqual(runtimeNames(gasDir));
  });

  test("that loop back on themselves do not hang", () => {
    const gasDir = createGasProject({ "a.ts": fn("kept") });
    fs.symlinkSync(gasDir, path.join(gasDir, "loop"));

    expect(hintedNames(gasDir)).toContain("kept");
  });

  test("that are broken are skipped", () => {
    const gasDir = createGasProject({ "a.ts": fn("kept") });
    fs.symlinkSync(path.join(gasDir, "nothing-here.ts"), path.join(gasDir, "broken.ts"));

    expect(hintedNames(gasDir)).toEqual(["kept"]);
  });
});

describe("problems reading", () => {
  test("a file given instead of a directory gives no hints, and is logged", () => {
    const gasDir = createGasProject({ "a.ts": fn("inFile") });
    const { contents, messages } = generateVirtualFile(path.join(gasDir, "a.ts"));

    expect(contents).toContain("interface GasGlobals");
    expect(messages).toContainEqual(expect.stringContaining("An error occured accessing directory"));
  });

  // Permissions don't apply to root, and work differently on Windows.
  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "a directory that cannot be read is skipped, and is logged",
    () => {
      const gasDir = createGasProject({ "a.ts": fn("kept"), "locked/b.ts": fn("locked") });
      const locked = path.join(gasDir, "locked");
      fs.chmodSync(locked, 0o000);
      try {
        const { messages } = generateVirtualFile(gasDir);

        expect(hintedNames(gasDir)).toEqual(["kept"]);
        expect(messages).toContainEqual(expect.stringContaining(locked));
      } finally {
        fs.chmodSync(locked, 0o755);
      }
    },
  );
});

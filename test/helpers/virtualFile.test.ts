import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createGasProject, fixturePath, REPO_ROOT } from "./gasProject";
import { compileVirtualFile, createTestLogger, generateVirtualFile } from "./virtualFile";

function virtualFile(globals: string) {
  return `import type { IGlobalMocksObject } from 'tgas-local';
declare module 'tgas-local' {
  interface GasGlobals {
    ${globals}
  }
  function gasRequire(directory: string, globalMocks?: IGlobalMocksObject): GasGlobals
}
`;
}

describe("compileVirtualFile", () => {
  test("reports no errors and the member types for a valid file", () => {
    const result = compileVirtualFile(virtualFile('add: (a: number) => number\n    NAME: "x"'));

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.consumerDiagnostics).toEqual([]);
    expect(result.gLibType).toBe("GasGlobals");
    expect(result.members).toEqual(["add", "NAME"]);
    expect(result.typeOf("add")).toBe("(a: number) => number");
    expect(result.typeOf("NAME")).toBe('"x"');
    expect(result.typeOf("missing")).toBeUndefined();
  });

  test("reports a type that was shortened and cannot be parsed", () => {
    const result = compileVirtualFile(
      virtualFile("big: { a: number; ... 42 more ...; z: number; }\n    add: () => number"),
    );

    expect(result.virtualDiagnostics.length).toBeGreaterThan(0);
    expect(result.typeOf("add")).not.toBe("() => number");
  });

  test("reports a type name that cannot be resolved, which otherwise acts as any", () => {
    const consumer = `import { gasRequire } from 'tgas-local'
export const gLib = gasRequire('./gas_files')
gLib.sheet().anythingAtAll
`;
    const result = compileVirtualFile(virtualFile("sheet: () => Spreadsheet"), { consumer });

    expect(result.virtualDiagnostics).toEqual([expect.stringContaining("Cannot find name 'Spreadsheet'")]);
    expect(result.consumerDiagnostics).toEqual([]);
    expect(result.typeOf("sheet")).toBe("() => Spreadsheet");
  });

  test("reports errors in the file using gasRequire", () => {
    const consumer = `import { gasRequire } from 'tgas-local'
export const gLib = gasRequire('./gas_files')
gLib.missing
`;
    const result = compileVirtualFile(virtualFile("add: () => number"), { consumer });

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.consumerDiagnostics).toEqual([expect.stringContaining("Property 'missing' does not exist")]);
  });

  test("resolves types from GAS files only when they are part of the project", () => {
    const gasDir = createGasProject({ "types.ts": "interface FromGasFile { id: number }" });
    const contents = virtualFile("get: () => FromGasFile");

    expect(compileVirtualFile(contents, { gasDir }).virtualDiagnostics).toEqual([]);
    expect(compileVirtualFile(contents).virtualDiagnostics).toEqual([
      expect.stringContaining("Cannot find name 'FromGasFile'"),
    ]);
  });

  test("keeps results separate between compiles", () => {
    expect(compileVirtualFile(virtualFile("first: 1")).members).toEqual(["first"]);
    expect(compileVirtualFile(virtualFile("second: 2")).members).toEqual(["second"]);
  });

  test("writes nothing to disk", () => {
    compileVirtualFile(virtualFile("add: () => number"));

    expect(fs.existsSync(path.join(REPO_ROOT, "__tgas-virtual.d.ts"))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, "__consumer.ts"))).toBe(false);
  });
});

describe("generateVirtualFile", () => {
  test("produces a file that compiles and types gLib from the GAS source", () => {
    const gasDir = fixturePath("basic");
    const result = compileVirtualFile(generateVirtualFile(gasDir).contents, { gasDir });

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.consumerDiagnostics).toEqual([]);
    expect(result.typeOf("add")).toBe("(a: number, b: number) => number");
    expect(result.typeOf("GREETING")).toBe('"hello"');
  });

  test("includes .gs files, as it does under tsserver", () => {
    const gasDir = fixturePath("file-types");
    const result = compileVirtualFile(generateVirtualFile(gasDir).contents, { gasDir });

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.members).toEqual(expect.arrayContaining(["fromTs", "fromJs", "fromGs", "fromNested"]));
    expect(result.members).not.toContain("fromText");
    expect(result.members).not.toContain("fromJson");
  });

  test("records what the plugin logs", () => {
    const { messages } = generateVirtualFile(fixturePath("basic"));

    expect(messages).toContainEqual(expect.stringContaining("Virtual file updated to version 1"));
  });
});

describe("createTestLogger", () => {
  test("applies the same prefix as the plugin", () => {
    const { logger, messages } = createTestLogger();

    logger.info("hello");

    expect(messages).toEqual(["[TGAS-LOCAL-PLUGIN] hello"]);
  });
});

describe("createGasProject", () => {
  let createdDir: string;

  test("writes files, including into nested directories", () => {
    createdDir = createGasProject({ "a.ts": "one", "nested/deep/b.ts": "two" });

    expect(fs.readFileSync(path.join(createdDir, "a.ts"), "utf-8")).toBe("one");
    expect(fs.readFileSync(path.join(createdDir, "nested/deep/b.ts"), "utf-8")).toBe("two");
  });

  test("removes the directory when the test ends", () => {
    expect(fs.existsSync(createdDir)).toBe(false);
  });
});

describe("fixturePath", () => {
  test("throws for a fixture that does not exist, rather than testing nothing", () => {
    expect(() => fixturePath("does-not-exist")).toThrow("No such fixture");
  });
});

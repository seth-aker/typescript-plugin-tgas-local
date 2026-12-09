import { gasRequire } from "tgas-local";
import { describe, expect, test, vi } from "vitest";
import { createGasProject, fixturePath, listFixtures } from "./helpers/gasProject";
import { compileVirtualFile, generateVirtualFile } from "./helpers/virtualFile";

const DEFAULT_MOCKS = ["Logger", "console", "MimeType"];
const MOCKS = { SpreadsheetApp: { getUi: vi.fn() }, UrlFetchApp: { fetch: vi.fn() } };
// Added to the loaded code by esbuild, to support class fields. They aren't part of the user's code.
const isEsbuildHelper = (name: string) => name.startsWith("__");

// esbuild can't load this one at all, as it has a syntax error.
const LOADABLE_FIXTURES = listFixtures().filter((name) => name !== "syntax-error");

function hintedNames(gasDir: string) {
  const { members } = compileVirtualFile(generateVirtualFile(gasDir).contents, { gasDir });
  return members.filter((name) => !DEFAULT_MOCKS.includes(name)).sort();
}

function runtimeNames(gasDir: string) {
  const gLib = gasRequire(gasDir, MOCKS, { fileOrder: "filesystem" });
  return Object.keys(gLib)
    .filter((name) => !isEsbuildHelper(name) && !DEFAULT_MOCKS.includes(name) && !(name in MOCKS))
    .sort();
}

describe("hints match what gasRequire returns", () => {
  test.each(LOADABLE_FIXTURES)("%s", (name) => {
    const gasDir = fixturePath(name);

    expect(hintedNames(gasDir)).toEqual(runtimeNames(gasDir));
  });

  test("for var declared inside a block, which is also a global at runtime", () => {
    const gasDir = createGasProject({
      "a.ts": `if (true) { var fromBlock = 1; let notGlobal = 1 }
for (var fromLoop = 0; fromLoop < 1; fromLoop++) {}
try { var fromTry = 1 } catch {}
function notThisOne() { var insideFunction = 1 }
const fromArrow = () => { var insideArrow = 1 }`,
    });

    expect(hintedNames(gasDir)).toEqual(["fromArrow", "fromBlock", "fromLoop", "fromTry", "notThisOne"]);
    expect(hintedNames(gasDir)).toEqual(runtimeNames(gasDir));
  });
});

describe("at runtime", () => {
  // The vm only adds a variable to the context when it is assigned, so this isn't comparing names.
  test("a variable that was hinted but never assigned reads as undefined", () => {
    const gasDir = createGasProject({
      "a.ts": "let notAssignedYet: string | undefined\ntry { } catch { var neverReached = 1 }",
    });
    const gLib = gasRequire(gasDir, undefined, { fileOrder: "filesystem" });

    expect(hintedNames(gasDir)).toEqual(["neverReached", "notAssignedYet"]);
    expect(gLib.notAssignedYet).toBeUndefined();
    expect(gLib.neverReached).toBeUndefined();
  });

  test("classes, enums and namespaces behave as their hints say", () => {
    const gLib = gasRequire(fixturePath("declarations"), MOCKS, { fileOrder: "filesystem" });

    expect(new gLib.Greeter().greet()).toBe("hi");
    expect(gLib.Color.Green).toBe(1);
    expect(gLib.ConstColor.Blue).toBe(0);
    expect(gLib.WithValue.inside).toBe(1);
  });

  test("destructured variables have the values their hints say", () => {
    const gLib = gasRequire(fixturePath("declarations"), MOCKS, { fileOrder: "filesystem" });

    expect(gLib).toMatchObject({
      first: 1,
      second: 2,
      fromObject: 1,
      toNewName: 2,
      deep: 3,
      others: { extra: 4 },
      fromArray: 2,
      afterGap: 4,
      remaining: [5],
    });
  });

  test("the default mocks are there without being passed", () => {
    const gLib = gasRequire(fixturePath("basic"), undefined, { fileOrder: "filesystem" });

    expect(Object.keys(gLib)).toEqual(expect.arrayContaining(DEFAULT_MOCKS));
  });

  test("a service that is not mocked is not there, as its hint says", () => {
    const gLib = gasRequire(fixturePath("basic"), undefined, { fileOrder: "filesystem" });

    expect(gLib.UrlFetchApp).toBeUndefined();
  });
});

describe("overloads in one file", () => {
  test("are all kept", () => {
    const gasDir = createGasProject({
      "a.ts": "function over(x: string): string\nfunction over(x: number): number\nfunction over(x: any) { return x }",
    });
    const { contents } = generateVirtualFile(gasDir);

    expect(compileVirtualFile(contents, { gasDir }).typeOf("over")).toBe(
      "{ (x: string): string; (x: number): number; }",
    );
  });
});

describe("when a name is declared in two files", () => {
  test("the hint matches the definition that wins at runtime", () => {
    const gasDir = createGasProject({
      "a.ts": 'function shared() { return "from a" }',
      "b.ts": "function shared() { return 2 }",
    });
    const gLib = gasRequire(gasDir, undefined, { fileOrder: "filesystem" });
    const { contents } = generateVirtualFile(gasDir);

    expect(gLib.shared()).toBe(2);
    expect(compileVirtualFile(contents, { gasDir }).typeOf("shared")).toBe("() => number");
  });
});

import fs from "node:fs";
import { describe, expect, test } from "vitest";
import { openNavigationProject, useSharedTsServer } from "../helpers/tsserver";

const tsserver = useSharedTsServer();

describe.each([
  ["in the project", {}],
  ["left out of the project", { include: ["tests"] }],
])("types after unsaved edits to GAS files, with GAS files %s", (_name, tsconfig) => {
  test("a rename from a test leaves no errors in the test before anything is saved", async () => {
    const { server, file, gasFile, otherGasFile } = openNavigationProject(tsserver(), tsconfig);
    server.open(gasFile);
    server.open(otherGasFile);
    const saved = fs.readFileSync(gasFile, "utf-8");

    await server.applyRename(file, "gLib.add", "sum");

    expect(await server.diagnostics(file)).toEqual([]);
    // The helper finds positions in the saved file, where 'add' is in the same place 'sum' is now.
    expect(await server.hover(file, "gLib.add")).toContain("sum: (a: number, b: number) => number");
    expect(fs.readFileSync(gasFile, "utf-8")).toBe(saved);
  });

  test("a new function typed into a GAS file is offered in tests before it is saved", async () => {
    const { server, file, gasFile } = openNavigationProject(tsserver(), tsconfig);
    server.open(gasFile);
    await server.hover(file, "gLib.add");

    server.insertAtStart(gasFile, "function typedIn(s: string) { return s }\n");

    expect(await server.completions(file, "gLib.")).toContain("typedIn");
    expect(await server.hover(file, "gLib.add")).toContain("add: (a: number, b: number) => number");
  });
});

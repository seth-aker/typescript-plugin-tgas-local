import path from "node:path";
import { describe, expect, test } from "vitest";
import { openNavigationProject, sorted, useSharedTsServer } from "../helpers/tsserver";

const tsserver = useSharedTsServer();

describe("navigation from a GAS file, with GAS files in the project", () => {
  test("a rename leaves no errors in the tests before anything is saved", async () => {
    const { server, file, gasFile, otherGasFile } = openNavigationProject(tsserver());
    server.open(gasFile);
    server.open(otherGasFile);

    const changed = await server.applyRename(gasFile, "add(a", "sum");

    expect(changed).toContain(file);
    expect(await server.diagnostics(file)).toEqual([]);
    expect(await server.diagnostics(otherGasFile)).toEqual([]);
  });

  test.each([
    ["its declaration", "gas_files/a.ts", "add(a"],
    ["a use in another GAS file", "gas_files/b.ts", "add(1, 2)"],
  ])("Find All References from %s lists the uses in tests", async (_name, gasPath, text) => {
    const { server, file, dir, gasFile, otherGasFile } = openNavigationProject(tsserver());
    server.open(path.join(dir, gasPath));

    const references = await server.references(path.join(dir, gasPath), text);

    expect(sorted(references)).toEqual(
      sorted([
        { file: gasFile, text: "add" },
        { file: otherGasFile, text: "add" },
        { file, text: "add" },
        { file, text: "add" },
      ]),
    );
  });

  test("Rename from a GAS file changes the uses in tests", async () => {
    const { server, file, gasFile, otherGasFile } = openNavigationProject(tsserver());
    server.open(gasFile);

    const { canRename, locations } = await server.rename(gasFile, "add(a");

    expect(canRename).toBe(true);
    expect(sorted(locations)).toEqual(
      sorted([
        { file: gasFile, text: "add" },
        { file: otherGasFile, text: "add" },
        { file, text: "add" },
        { file, text: "add" },
      ]),
    );
  });

  test("Rename of a local variable with a global's name leaves the global and the tests alone", async () => {
    const { server, otherGasFile } = openNavigationProject(tsserver());
    server.open(otherGasFile);

    const { locations } = await server.rename(otherGasFile, "add = 1");

    expect(locations).toEqual([
      { file: otherGasFile, text: "add" },
      { file: otherGasFile, text: "add" },
    ]);
  });
});

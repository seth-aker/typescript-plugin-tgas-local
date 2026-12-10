import { describe, expect, test, vi } from "vitest";
import {
  createUserProject,
  GAS_AND_TEST,
  openProject,
  TEST_FILE,
  usingGasRequire,
  useSharedTsServer,
} from "../helpers/tsserver";

const tsserver = useSharedTsServer();

describe("errors", () => {
  test("are shown for services that are not mocked, and things that do not exist", async () => {
    const { server, file } = openProject(
      createUserProject({
        files: {
          ...GAS_AND_TEST,
          [TEST_FILE]: usingGasRequire(
            `const gLib = gasRequire('./gas_files')`,
            "gLib.UrlFetchApp",
            "gLib.notDeclared",
            `gLib.add(1, 'two')`,
          ),
        },
      }),
      { server: tsserver() },
    );

    expect(await server.diagnostics(file)).toEqual([
      expect.stringContaining(`Property 'UrlFetchApp' does not exist`),
      expect.stringContaining(`Property 'notDeclared' does not exist`),
      expect.stringContaining(`'string' is not assignable to parameter of type 'number'`),
    ]);
  });

  test("are shown for mocks the real service would not have, and gLib keeps its hints", async () => {
    const { server, file } = openProject(
      createUserProject({
        files: {
          ...GAS_AND_TEST,
          [TEST_FILE]: usingGasRequire(
            `const gLib = gasRequire('./gas_files', { UrlFetchApp: { fetch: vi.fn(), fetchh: vi.fn() } })`,
            "gLib.add",
          ),
        },
      }),
      { server: tsserver() },
    );

    expect(await server.diagnostics(file)).toEqual([expect.stringContaining("fetchh")]);
    expect(await server.hover(file, "gLib.add")).toContain("(a: number, b: number) => number");
  });

  test("are not shown for valid mocks, which are then available", async () => {
    const { server, file } = openProject(
      createUserProject({
        files: {
          ...GAS_AND_TEST,
          [TEST_FILE]: usingGasRequire(
            `const gLib = gasRequire('./gas_files', { UrlFetchApp: { fetch: vi.fn() } })`,
            "gLib.UrlFetchApp.fetch.mockReturnValue({})",
          ),
        },
      }),
      { server: tsserver() },
    );

    expect(await server.diagnostics(file)).toEqual([]);
  });
});

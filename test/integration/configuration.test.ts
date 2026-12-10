import path from "node:path";
import { describe, expect, test } from "vitest";
import { createGasProject } from "../helpers/gasProject";
import {
  createUserProject,
  GAS_AND_TEST,
  openProject,
  TEST_FILE,
  usingGasRequire,
  useSharedTsServer,
} from "../helpers/tsserver";

const tsserver = useSharedTsServer();

describe("configuration", () => {
  test("accepts the older spelling of the setting", async () => {
    const { server, file } = openProject(
      createUserProject({ files: GAS_AND_TEST, pluginConfig: { apps_script_directory: "./gas_files" } }),
      { server: tsserver() },
    );

    expect(await server.hover(file, "gLib.add")).toContain("(a: number, b: number) => number");
  });

  test("accepts an absolute path, outside the project", async () => {
    const gasDir = createGasProject({ "a.ts": "function fromElsewhere() { return 1 }" });
    const { server, file } = openProject(
      createUserProject({
        files: { [TEST_FILE]: usingGasRequire(`const gLib = gasRequire('./gas')`, "gLib.fromElsewhere") },
        pluginConfig: { "apps-script-directory": gasDir },
      }),
      { server: tsserver() },
    );

    expect(await server.hover(file, "gLib.fromElsewhere")).toContain("() => number");
  });

  test("without the setting, turns the plugin off and says why, but tsserver carries on", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST, pluginConfig: {} }), {
      server: tsserver(),
    });

    expect(await server.hover(file, "gLib")).toContain("Context");
    expect(await server.diagnostics(file)).toEqual([]);
    expect(server.log()).toContain("Plugin disabled");
  });

  test("with a directory that does not exist, gives a usable gLib", async () => {
    const { server, file } = openProject(
      createUserProject({
        files: { [TEST_FILE]: usingGasRequire(`const gLib = gasRequire('./missing')`, "gLib.Logger") },
        pluginConfig: { "apps-script-directory": "./missing" },
      }),
      { server: tsserver() },
    );

    expect(await server.hover(file, "gLib.Logger")).toContain("Logger");
    expect(await server.diagnostics(file)).toEqual([]);
  });
});

describe("with GAS files left out of the project", () => {
  test("GAS code without its own types still has hints", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST, tsconfig: { include: ["tests"] } }), {
      server: tsserver(),
    });

    expect(await server.hover(file, "gLib.add")).toContain("(a: number, b: number) => number");
  });

  test("calling GAS code directly is an error, as it is at runtime", async () => {
    const { server, file } = openProject(
      createUserProject({
        files: { ...GAS_AND_TEST, [TEST_FILE]: usingGasRequire("add(1, 2)") },
        tsconfig: { include: ["tests"] },
      }),
      { server: tsserver() },
    );

    expect(await server.diagnostics(file)).toEqual([expect.stringContaining(`Cannot find name 'add'`)]);
  });
});

describe("with GAS files in the project", () => {
  test("calling GAS code directly is not an error, which is why the README warns about it", async () => {
    const { server, file } = openProject(
      createUserProject({ files: { ...GAS_AND_TEST, [TEST_FILE]: usingGasRequire("add(1, 2)") } }),
      { server: tsserver() },
    );

    expect(await server.diagnostics(file)).toEqual([]);
  });
});

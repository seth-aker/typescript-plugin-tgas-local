import path from "node:path";
import { describe, expect, test } from "vitest";
import { REPO_ROOT } from "../helpers/gasProject";
import {
  createUserProject,
  EDITOR_ARGS,
  GAS_AND_TEST,
  openProject,
  PLUGIN_NOT_FOUND,
  startTsServer,
} from "../helpers/tsserver";

describe("in this repo, with an editor's arguments", () => {
  // This is how the sample is used in development. If the plugin can't be found,
  // gLib quietly becomes a Context, and the rest of the test suite can't tell.
  test.each([
    ["no extra arguments", []],
    ["the arguments an editor uses", EDITOR_ARGS],
  ])("the sample finds the plugin with %s", async (_name, args) => {
    const sample = path.join(REPO_ROOT, "sample");
    const file = path.join(sample, "tests/helloGAS.test.ts");
    const server = startTsServer({ cwd: sample, args });
    server.open(file);

    expect(await server.hover(file, "gLib")).toContain("IGasRequireReturn");
    expect(await server.diagnostics(file)).toEqual([]);
    expect(server.log()).not.toContain(PLUGIN_NOT_FOUND);
    expect(server.log()).toContain("[TGAS-LOCAL-PLUGIN] Plugin initializing!");
  });
});

describe("the second server an editor runs for quick answers while a project loads", () => {
  test("stays up with the plugin configured", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }), [
      "--serverMode",
      "partialSemantic",
      ...EDITOR_ARGS,
    ]);

    await server.hover(file, "gLib.add");

    expect(server.hasExited()).toBe(false);
    expect(await server.ping()).toBe(true);
  });
});

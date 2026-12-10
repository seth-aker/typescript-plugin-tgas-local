import path from "node:path";
import { describe, expect, test } from "vitest";
import { REPO_ROOT } from "../helpers/gasProject";
import {
  copyTypeScript,
  createUserProject,
  GAS_AND_TEST,
  PLUGIN_NOT_FOUND,
  startTsServer,
  TEST_FILE,
} from "../helpers/tsserver";

describe("a TypeScript outside the project", () => {
  test("cannot find the plugin, and carries on without it", async () => {
    const dir = createUserProject({ files: GAS_AND_TEST });
    const file = path.join(dir, TEST_FILE);
    const server = startTsServer({ cwd: dir, tsserverPath: copyTypeScript() });
    server.open(file);

    expect(await server.hover(file, "gLib")).toContain("Context");
    expect(server.log()).toContain(PLUGIN_NOT_FOUND);
    expect(await server.ping()).toBe(true);
  });

  test("uses the plugin when it can find it, and the plugin uses that TypeScript", async () => {
    const dir = createUserProject({ files: GAS_AND_TEST });
    const file = path.join(dir, TEST_FILE);
    const server = startTsServer({
      cwd: dir,
      tsserverPath: copyTypeScript(),
      args: ["--pluginProbeLocations", REPO_ROOT],
    });
    server.open(file);

    expect(await server.hover(file, "gLib.add")).toContain("(a: number, b: number) => number");
  });
});

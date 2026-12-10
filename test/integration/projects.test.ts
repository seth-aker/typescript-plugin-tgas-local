import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  createUserProject,
  GAS_AND_TEST,
  openProject,
  startTsServer,
  TEST_FILE,
  usingGasRequire,
} from "../helpers/tsserver";

describe("closing a project", () => {
  test("stops its watcher", async () => {
    const first = createUserProject({ files: GAS_AND_TEST });
    const second = createUserProject({ files: GAS_AND_TEST });
    const { server, file } = openProject(first);
    await server.hover(file, "gLib.add");
    expect(server.log()).not.toContain("Stopped watching");

    // tsserver closes a project with no open files when the next file is opened.
    const otherFile = path.join(second, TEST_FILE);
    server.close(file);
    server.open(otherFile, second);
    await server.hover(otherFile, "gLib.add");

    expect(server.log()).toContain(`Stopped watching ${path.join(first, "gas_files")}`);
    expect(server.log()).not.toContain(`Stopped watching ${path.join(second, "gas_files")}`);
  });

  test("still gives hints when it is opened again", async () => {
    const first = createUserProject({ files: GAS_AND_TEST });
    const second = createUserProject({ files: GAS_AND_TEST });
    const { server, file } = openProject(first);
    const otherFile = path.join(second, TEST_FILE);
    await server.hover(file, "gLib.add");

    server.close(file);
    server.open(otherFile, second);
    await server.hover(otherFile, "gLib.add");
    server.close(otherFile);
    server.open(file, first);

    expect(await server.hover(file, "gLib.add")).toContain("(a: number, b: number) => number");
    expect(await server.ping()).toBe(true);
  });
});

describe("two projects in one tsserver", () => {
  test("have separate hints", async () => {
    const first = createUserProject({
      files: {
        "gas_files/a.ts": "function fromFirst() {}",
        [TEST_FILE]: usingGasRequire(`const gLib = gasRequire('./gas_files')`, "gLib.fromFirst", "gLib.fromSecond"),
      },
    });
    const second = createUserProject({
      files: {
        "gas_files/a.ts": "function fromSecond() {}",
        [TEST_FILE]: usingGasRequire(`const gLib = gasRequire('./gas_files')`, "gLib.fromFirst", "gLib.fromSecond"),
      },
    });
    const server = startTsServer({ cwd: first });
    const firstFile = path.join(first, TEST_FILE);
    const secondFile = path.join(second, TEST_FILE);

    server.open(firstFile, first);
    server.open(secondFile, second);

    expect(await server.hover(firstFile, "gLib.fromFirst")).toContain("fromFirst");
    expect(await server.diagnostics(firstFile)).toEqual([expect.stringContaining("fromSecond")]);
    expect(await server.hover(secondFile, "gLib.fromSecond")).toContain("fromSecond");
    expect(await server.diagnostics(secondFile)).toEqual([expect.stringContaining("fromFirst")]);
  });
});

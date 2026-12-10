import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { fixturePath } from "../helpers/gasProject";
import {
  createUserProject,
  GAS_AND_TEST,
  openProject,
  TEST_FILE,
  usingGasRequire,
  VIRTUAL_FILE,
  useSharedTsServer,
} from "../helpers/tsserver";

const tsserver = useSharedTsServer();

describe("hints", () => {
  test("are shown for GAS code", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }), { server: tsserver() });

    expect(await server.hover(file, "gLib.add")).toContain("add: (a: number, b: number) => number");
    expect(await server.hover(file, "gLib.NAME")).toContain('NAME: "x"');
    expect(await server.documentation(file, "gLib.add")).toBe("Adds two numbers");
  });

  test("use the full names of GAS types", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }), { server: tsserver() });

    expect(await server.hover(file, "gLib.sheet")).toContain("GoogleAppsScript.Spreadsheet.Spreadsheet");
  });

  test("are offered as completions, with the services that are always there", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }), { server: tsserver() });
    const completions = await server.completions(file, "gLib.sheet\ngLib.");

    expect(completions).toEqual(expect.arrayContaining(["add", "NAME", "sheet", "Logger", "console", "MimeType"]));
    expect(completions).not.toContain("UrlFetchApp");
  });

  test("come with no errors in the generated file", async () => {
    const { server, file, dir } = openProject(createUserProject({ files: GAS_AND_TEST }), { server: tsserver() });
    await server.hover(file, "gLib.add");

    expect(await server.diagnostics(path.join(dir, VIRTUAL_FILE))).toEqual([]);
  });

  test.each(["large-types", "unprintable-types", "gas-types", "declarations", "file-types"])(
    "survive the %s fixture",
    async (fixture) => {
      const dir = createUserProject({
        files: { [TEST_FILE]: usingGasRequire(`const gLib = gasRequire('./gas_files')`) },
      });
      fs.cpSync(fixturePath(fixture), path.join(dir, "gas_files"), { recursive: true });
      const { server, file } = openProject(dir, { server: tsserver() });

      expect(await server.hover(file, "gLib")).toContain("IGasRequireReturn");
      expect(await server.diagnostics(path.join(dir, VIRTUAL_FILE))).toEqual([]);
    },
  );
});

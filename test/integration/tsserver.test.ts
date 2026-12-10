import fs from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { createGasProject, fixturePath, REPO_ROOT } from "../helpers/gasProject";
import {
  copyTypeScript,
  createUserProject,
  EDITOR_ARGS,
  startTsServer,
  type TsServer,
  usingGasRequire,
} from "../helpers/tsserver";

const PLUGIN_NOT_FOUND = "Couldn't find typescript-plugin-tgas-local";
const TEST_FILE = "tests/a.test.ts";
const VIRTUAL_FILE = "__tgas-virtual.d.ts";

/** Opens a project's test file in a new tsserver. */
function openProject(dir: string, args: string[] = []) {
  const server = startTsServer({ cwd: dir, args });
  const file = path.join(dir, TEST_FILE);
  server.open(file);
  return { server, file, dir };
}
function untilHover(server: TsServer, file: string, text: string, expected: RegExp) {
  return vi.waitFor(
    async () => {
      expect(await server.hover(file, text)).toMatch(expected);
    },
    { timeout: 15_000, interval: 200 },
  );
}

const GAS_AND_TEST = {
  "gas_files/a.ts":
    '/** Adds two numbers */\nfunction add(a: number, b: number) { return a + b }\nconst NAME = "x"\nfunction sheet() { return SpreadsheetApp.getActiveSpreadsheet() }',
  [TEST_FILE]: usingGasRequire(
    `const gLib = gasRequire('./gas_files')`,
    "gLib.add",
    "gLib.NAME",
    "gLib.sheet",
    "gLib.",
  ),
};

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

describe("hints", () => {
  test("are shown for GAS code", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }));

    expect(await server.hover(file, "gLib.add")).toContain("add: (a: number, b: number) => number");
    expect(await server.hover(file, "gLib.NAME")).toContain('NAME: "x"');
    expect(await server.documentation(file, "gLib.add")).toBe("Adds two numbers");
  });

  test("use the full names of GAS types", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }));

    expect(await server.hover(file, "gLib.sheet")).toContain("GoogleAppsScript.Spreadsheet.Spreadsheet");
  });

  test("are offered as completions, with the services that are always there", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST }));
    const completions = await server.completions(file, "gLib.sheet\ngLib.");

    expect(completions).toEqual(expect.arrayContaining(["add", "NAME", "sheet", "Logger", "console", "MimeType"]));
    expect(completions).not.toContain("UrlFetchApp");
  });

  test("come with no errors in the generated file", async () => {
    const { server, file, dir } = openProject(createUserProject({ files: GAS_AND_TEST }));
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
      const { server, file } = openProject(dir);

      expect(await server.hover(file, "gLib")).toContain("IGasRequireReturn");
      expect(await server.diagnostics(path.join(dir, VIRTUAL_FILE))).toEqual([]);
    },
  );
});

const NAVIGATION_FILES = {
  ...GAS_AND_TEST,
  "gas_files/b.ts": "function useAdd() { return add(1, 2) }\nfunction shadow() { const add = 1; return add }",
  [TEST_FILE]: usingGasRequire(
    `const gLib = gasRequire('./gas_files')`,
    "gLib.add(1, 2)",
    "gLib.NAME",
    "export const sum = gLib.add(3, 4)",
  ),
};
function openNavigationProject(tsconfig: Record<string, unknown> = {}) {
  const project = openProject(createUserProject({ files: NAVIGATION_FILES, tsconfig }));
  return {
    ...project,
    gasFile: path.join(project.dir, "gas_files/a.ts"),
    otherGasFile: path.join(project.dir, "gas_files/b.ts"),
  };
}
/** Sorted, so that lists from tsserver can be compared whatever order it gives them in. */
function sorted<T extends { file: string; text: string }>(targets: T[]) {
  return [...targets].sort((a, b) => a.file.localeCompare(b.file) || a.text.localeCompare(b.text));
}

describe.each([
  ["in the project", {}],
  ["left out of the project", { include: ["tests"] }],
])("navigation, with GAS files %s", (_name, tsconfig) => {
  const openForSetup = () => openNavigationProject(tsconfig);

  test("Go to Definition leads to the GAS declaration", async () => {
    const { server, file, gasFile } = openForSetup();

    expect(await server.definitions(file, "gLib.add")).toEqual([{ file: gasFile, text: "add" }]);
    expect(await server.definitions(file, "gLib.NAME")).toEqual([{ file: gasFile, text: "NAME" }]);
  });

  test.each(["definition", "implementation"] as const)(
    "the '%s' command leads to the GAS declaration",
    async (command) => {
      const { server, file, gasFile } = openForSetup();

      expect(await server.definitions(file, "gLib.add", command)).toEqual([{ file: gasFile, text: "add" }]);
    },
  );

  test("Go to Type Definition doesn't lead into the virtual file", async () => {
    const { server, file } = openForSetup();

    const targets = await server.definitions(file, "gLib.add", "typeDefinition");
    expect(targets.map((target) => path.basename(target.file))).not.toContain(VIRTUAL_FILE);
  });

  test("Find All References lists the GAS declaration and each use, and nothing in the virtual file", async () => {
    const { server, file, gasFile } = openForSetup();

    const references = await server.references(file, "gLib.add");
    expect(references).toEqual(
      expect.arrayContaining([
        { file: gasFile, text: "add" },
        { file, text: "add" },
      ]),
    );
    expect(references.filter((reference) => reference.file === file)).toHaveLength(2);
    expect(references.map((reference) => path.basename(reference.file))).not.toContain(VIRTUAL_FILE);
  });

  test("follows edits to an open GAS file that haven't been saved", async () => {
    const { server, file, gasFile } = openForSetup();
    server.open(gasFile);

    server.insertAtStart(gasFile, "// unsaved\n\n");

    // 'add' is on line 2 of the saved file, so two unsaved lines put it on line 4.
    expect(await server.definitionStarts(file, "gLib.add")).toEqual([{ file: gasFile, line: 4, offset: 10 }]);
  });

  test("follows a GAS declaration that moves", async () => {
    const { server, file, gasFile } = openForSetup();
    await server.hover(file, "gLib.add");

    fs.writeFileSync(gasFile, `// moved down\n\n${GAS_AND_TEST["gas_files/a.ts"]}`);

    await vi.waitFor(
      async () => {
        const [target] = await server.definitions(file, "gLib.add");
        // The old position is now a blank line, so a span that didn't move would select no text.
        expect(target).toEqual({ file: gasFile, text: "add" });
      },
      { timeout: 15_000, interval: 200 },
    );
  });

  test("Find All References from a test also lists the uses in GAS files", async () => {
    const { server, file, otherGasFile } = openForSetup();

    expect(await server.references(file, "gLib.add")).toContainEqual({ file: otherGasFile, text: "add" });
  });

  test("Rename from a test changes the GAS declaration, its uses in GAS files and in tests, and nothing else", async () => {
    const { server, file, gasFile, otherGasFile } = openForSetup();

    const { canRename, locations } = await server.rename(file, "gLib.add");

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
});

describe.each([
  ["in the project", {}],
  ["left out of the project", { include: ["tests"] }],
])("types after unsaved edits to GAS files, with GAS files %s", (_name, tsconfig) => {
  test("a rename from a test leaves no errors in the test before anything is saved", async () => {
    const { server, file, gasFile, otherGasFile } = openNavigationProject(tsconfig);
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
    const { server, file, gasFile } = openNavigationProject(tsconfig);
    server.open(gasFile);
    await server.hover(file, "gLib.add");

    server.insertAtStart(gasFile, "function typedIn(s: string) { return s }\n");

    expect(await server.completions(file, "gLib.")).toContain("typedIn");
    expect(await server.hover(file, "gLib.add")).toContain("add: (a: number, b: number) => number");
  });
});

describe("navigation from a GAS file, with GAS files in the project", () => {
  test("a rename leaves no errors in the tests before anything is saved", async () => {
    const { server, file, gasFile, otherGasFile } = openNavigationProject();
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
    const { server, file, dir, gasFile, otherGasFile } = openNavigationProject();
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
    const { server, file, gasFile, otherGasFile } = openNavigationProject();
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
    const { server, otherGasFile } = openNavigationProject();
    server.open(otherGasFile);

    const { locations } = await server.rename(otherGasFile, "add = 1");

    expect(locations).toEqual([
      { file: otherGasFile, text: "add" },
      { file: otherGasFile, text: "add" },
    ]);
  });
});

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
    );

    expect(await server.diagnostics(file)).toEqual([]);
  });
});

describe.each([
  ["no extra arguments", []],
  ["the arguments an editor uses", EDITOR_ARGS],
])("changes to GAS files, with %s", (_name, args) => {
  function openWatched() {
    const opened = openProject(
      createUserProject({
        files: {
          "gas_files/a.ts": "function editable() { return 1 }\nconst REMOVED = 1",
          [TEST_FILE]: usingGasRequire(
            `const gLib = gasRequire('./gas_files')`,
            "gLib.editable",
            "gLib.REMOVED",
            "gLib.ADDED",
            "gLib.NESTED",
          ),
        },
      }),
      args,
    );
    return { ...opened, gasDir: path.join(opened.dir, "gas_files") };
  }

  test("update hints when a file is edited", async () => {
    const { server, file, gasDir } = openWatched();
    expect(await server.hover(file, "gLib.editable")).toContain("() => number");

    fs.writeFileSync(path.join(gasDir, "a.ts"), `function editable() { return 'text' }`);

    await untilHover(server, file, "gLib.editable", /\(\) => string/);
    await untilHover(server, file, "gLib.REMOVED", /any/);
  });

  test("update hints when a file is added", async () => {
    const { server, file, gasDir } = openWatched();
    await server.hover(file, "gLib.editable");

    fs.writeFileSync(path.join(gasDir, "b.ts"), "const ADDED = 42");

    await untilHover(server, file, "gLib.ADDED", /ADDED: 42/);
  });

  test("update hints when a directory is added", async () => {
    const { server, file, gasDir } = openWatched();
    await server.hover(file, "gLib.editable");

    fs.mkdirSync(path.join(gasDir, "new/deep"), { recursive: true });
    fs.writeFileSync(path.join(gasDir, "new/deep/c.ts"), "const NESTED = 7");

    await untilHover(server, file, "gLib.NESTED", /NESTED: 7/);
  });

  test("update hints when a file is deleted", async () => {
    const { server, file, gasDir } = openWatched();
    fs.writeFileSync(path.join(gasDir, "b.ts"), "const ADDED = 42");
    await untilHover(server, file, "gLib.ADDED", /ADDED: 42/);

    fs.rmSync(path.join(gasDir, "b.ts"));

    await untilHover(server, file, "gLib.ADDED", /any/);
  });

  test("do not stop tsserver if the whole directory is deleted", async () => {
    const { server, file, gasDir } = openWatched();
    await server.hover(file, "gLib.editable");

    fs.rmSync(gasDir, { recursive: true });

    await untilHover(server, file, "gLib.editable", /any/);
    expect(server.hasExited()).toBe(false);
    expect(await server.ping()).toBe(true);
  });
});

describe("configuration", () => {
  test("accepts the older spelling of the setting", async () => {
    const { server, file } = openProject(
      createUserProject({ files: GAS_AND_TEST, pluginConfig: { apps_script_directory: "./gas_files" } }),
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
    );

    expect(await server.hover(file, "gLib.fromElsewhere")).toContain("() => number");
  });

  test("without the setting, turns the plugin off and says why, but tsserver carries on", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST, pluginConfig: {} }));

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
    );

    expect(await server.hover(file, "gLib.Logger")).toContain("Logger");
    expect(await server.diagnostics(file)).toEqual([]);
  });
});

describe("with GAS files left out of the project", () => {
  test("GAS code without its own types still has hints", async () => {
    const { server, file } = openProject(createUserProject({ files: GAS_AND_TEST, tsconfig: { include: ["tests"] } }));

    expect(await server.hover(file, "gLib.add")).toContain("(a: number, b: number) => number");
  });

  test("calling GAS code directly is an error, as it is at runtime", async () => {
    const { server, file } = openProject(
      createUserProject({
        files: { ...GAS_AND_TEST, [TEST_FILE]: usingGasRequire("add(1, 2)") },
        tsconfig: { include: ["tests"] },
      }),
    );

    expect(await server.diagnostics(file)).toEqual([expect.stringContaining(`Cannot find name 'add'`)]);
  });
});

describe("with GAS files in the project", () => {
  test("calling GAS code directly is not an error, which is why the README warns about it", async () => {
    const { server, file } = openProject(
      createUserProject({ files: { ...GAS_AND_TEST, [TEST_FILE]: usingGasRequire("add(1, 2)") } }),
    );

    expect(await server.diagnostics(file)).toEqual([]);
  });
});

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

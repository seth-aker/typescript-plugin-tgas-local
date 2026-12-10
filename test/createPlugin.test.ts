import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript/lib/tsserverlibrary";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { VirtualDTSFileManager } from "../src/virtualDTS";
import { createFakeProject, type FakeProjectOptions } from "./helpers/fakeProject";
import { createGasProject } from "./helpers/gasProject";

const GAS_FILES = { "gas_files/a.ts": "function fromGas() { return 1 }" };

function setUp(
  config: Record<string, unknown> = { "apps-script-directory": "./gas_files" },
  options: Partial<FakeProjectOptions> = {},
) {
  const projectDir = createGasProject(GAS_FILES);
  return createFakeProject({ projectDir, config, ...options });
}

describe("apps-script-directory", () => {
  const generated = (fake: ReturnType<typeof createFakeProject>) =>
    fake.languageServiceHost.readFile(fake.virtualFilePath);

  test("can be a relative path", () => {
    const fake = setUp({ "apps-script-directory": "./gas_files" });
    fake.create();

    expect(generated(fake)).toContain("fromGas");
  });

  test("can use the older spelling", () => {
    const fake = setUp({ apps_script_directory: "./gas_files" });
    fake.create();

    expect(generated(fake)).toContain("fromGas");
  });

  test("uses the current spelling if both are set", () => {
    const projectDir = createGasProject({ ...GAS_FILES, "other/b.ts": "function fromOther() {}" });
    const fake = createFakeProject({
      projectDir,
      config: { "apps-script-directory": "./gas_files", apps_script_directory: "./other" },
    });
    fake.create();

    expect(generated(fake)).toContain("fromGas");
    expect(generated(fake)).not.toContain("fromOther");
  });

  test("can be an absolute path", () => {
    const gasDir = createGasProject({ "a.ts": "function fromAbsolute() {}" });
    const fake = createFakeProject({ projectDir: createGasProject(), config: { "apps-script-directory": gasDir } });
    fake.create();

    expect(generated(fake)).toContain("fromAbsolute");
  });

  test("can be outside the project", () => {
    const parent = createGasProject({ "project/tsconfig.json": "{}", "shared/a.ts": "function fromShared() {}" });
    const fake = createFakeProject({
      projectDir: path.join(parent, "project"),
      config: { "apps-script-directory": "../shared" },
    });
    fake.create();

    expect(generated(fake)).toContain("fromShared");
  });

  test("can have a trailing slash", () => {
    const fake = setUp({ "apps-script-directory": "./gas_files/" });
    fake.create();

    expect(generated(fake)).toContain("fromGas");
  });

  test("that does not exist still gives a working plugin", () => {
    const fake = setUp({ "apps-script-directory": "./missing" });

    expect(() => fake.create()).not.toThrow();
    expect(generated(fake)).toContain("interface GasGlobals");
    expect(fake.logs.join("\n")).toContain("missing");
  });

  test.each<[string, Record<string, unknown>]>([
    ["missing", {}],
    ["empty", { "apps-script-directory": "" }],
    ["a number", { "apps-script-directory": 5 }],
    ["null", { "apps-script-directory": null }],
    ["a list", { "apps-script-directory": ["./gas_files"] }],
  ])("that is %s disables the plugin and says why", (_name, config) => {
    const fake = setUp(config);
    const originalReadFile = fake.languageServiceHost.readFile;

    expect(fake.create()).toBe(fake.languageService);
    expect(fake.languageServiceHost.readFile).toBe(originalReadFile);
    expect(fake.getExternalFiles()).toEqual([]);
    expect(fake.logs).toContainEqual(expect.stringContaining("Plugin disabled"));
  });
});

describe("the language service host", () => {
  function setUpHost() {
    const fake = setUp();
    const originals = { ...fake.languageServiceHost };
    fake.create();
    return { fake, host: fake.languageServiceHost, originals };
  }

  test("supplies the generated file", () => {
    const { fake, host } = setUpHost();
    const contents = host.readFile(fake.virtualFilePath)!;
    const snapshot = host.getScriptSnapshot(fake.virtualFilePath) as ts.IScriptSnapshot;

    expect(contents).toContain("fromGas");
    expect(snapshot.getText(0, snapshot.getLength())).toBe(contents);
    expect(host.fileExists(fake.virtualFilePath)).toBe(true);
    expect(host.getScriptVersion(fake.virtualFilePath)).toBe("1");
  });

  test.each(["readFile", "fileExists", "getScriptVersion", "getScriptSnapshot"] as const)(
    "%s passes other files to the original",
    (method) => {
      const { host, originals } = setUpHost();
      const original = originals[method];
      const expected = original.getMockImplementation()!("/project/a.ts");

      expect(host[method]("/project/a.ts")).toBe(expected);
      expect(original).toHaveBeenCalledWith("/project/a.ts");
    },
  );

  test("getScriptFileNames adds the generated file once", () => {
    const { fake, host } = setUpHost();

    expect(host.getScriptFileNames()).toEqual(["/project/a.ts", fake.virtualFilePath]);
    expect(host.getScriptFileNames()).toEqual(["/project/a.ts", fake.virtualFilePath]);
  });

  test("getScriptFileNames does not add the generated file if it is there already", () => {
    const { fake, host, originals } = setUpHost();
    originals.getScriptFileNames.mockReturnValue([fake.virtualFilePath]);

    expect(host.getScriptFileNames()).toEqual([fake.virtualFilePath]);
  });

  test("getScriptFileNames does not change the list belonging to the original", () => {
    const { host, originals } = setUpHost();
    const original = ["/project/a.ts"];
    originals.getScriptFileNames.mockReturnValue(original);

    host.getScriptFileNames();

    expect(original).toEqual(["/project/a.ts"]);
  });
});

describe("the language service", () => {
  test("forwards calls to the original, with its arguments and this", () => {
    const fake = setUp();
    const proxy = fake.create();

    const result = proxy.getQuickInfoAtPosition("a.ts", 1);

    expect(fake.languageService.getQuickInfoAtPosition).toHaveBeenCalledWith("a.ts", 1);
    expect(result).toBe(fake.languageService);
  });
});

describe("getExternalFiles", () => {
  test("returns the generated file and adds it to the project", () => {
    const fake = setUp();
    fake.create();

    expect(fake.getExternalFiles()).toEqual([fake.virtualFilePath]);
    expect(fake.projectService.getOrCreateScriptInfoForNormalizedPath).toHaveBeenCalledWith(
      fake.virtualFilePath,
      true,
      "file contents",
      ts.ScriptKind.TS,
    );
    expect(fake.project.addRoot).toHaveBeenCalledWith(fake.scriptInfo);
  });

  test("does nothing more if the project has the file already", () => {
    const fake = setUp(undefined, { containsVirtualFile: true });
    fake.create();

    expect(fake.getExternalFiles()).toEqual([fake.virtualFilePath]);
    expect(fake.projectService.getOrCreateScriptInfoForNormalizedPath).not.toHaveBeenCalled();
  });

  test("does not add a root to a project with none", () => {
    const fake = setUp(undefined, { rootFiles: [] });
    fake.create();

    fake.getExternalFiles();

    expect(fake.project.addRoot).not.toHaveBeenCalled();
  });

  test("copes with tsserver not creating the file", () => {
    const fake = setUp();
    fake.create();
    fake.projectService.getOrCreateScriptInfoForNormalizedPath.mockReturnValue(undefined);

    expect(() => fake.getExternalFiles()).not.toThrow();
    expect(fake.project.addRoot).not.toHaveBeenCalled();
    expect(fake.logs).toContainEqual(expect.stringContaining("FAILED"));
  });

  test("returns nothing for a project the plugin has not seen", () => {
    const fake = setUp();

    expect(fake.getExternalFiles()).toEqual([]);
  });
});

describe("two projects", () => {
  test("keep their own generated files, from their own directories", () => {
    const first = createFakeProject({
      projectDir: createGasProject({ "gas/a.ts": "function fromFirst() {}" }),
      config: { "apps-script-directory": "./gas" },
    });
    const second = createFakeProject({
      projectDir: createGasProject({ "gas/a.ts": "function fromSecond() {}" }),
      config: { "apps-script-directory": "./gas" },
    });
    first.create();
    second.create();

    expect(first.languageServiceHost.readFile(first.virtualFilePath)).toContain("fromFirst");
    expect(first.languageServiceHost.readFile(first.virtualFilePath)).not.toContain("fromSecond");
    expect(second.languageServiceHost.readFile(second.virtualFilePath)).toContain("fromSecond");
  });

  test("sharing one plugin only enable the one with a directory", () => {
    const enabled = setUp();
    const plugin = enabled.plugin;
    plugin.create({
      project: enabled.project,
      languageService: enabled.languageService,
      languageServiceHost: enabled.languageServiceHost,
      config: { "apps-script-directory": "./gas_files" },
    } as unknown as ts.server.PluginCreateInfo);
    const other = setUp({});
    plugin.create({
      project: other.project,
      languageService: other.languageService,
      languageServiceHost: other.languageServiceHost,
      config: {},
    } as unknown as ts.server.PluginCreateInfo);

    expect(plugin.getExternalFiles!(enabled.asProject, 0 as ts.ProgramUpdateLevel)).toHaveLength(1);
    expect(plugin.getExternalFiles!(other.asProject, 0 as ts.ProgramUpdateLevel)).toEqual([]);
  });
});

describe("the TypeScript it is given", () => {
  test("is the one it uses, so that it works with whichever version is running it", () => {
    const typescript = { ...ts, createProgram: vi.fn(ts.createProgram) } as unknown as typeof ts;
    setUp(undefined, { typescript }).create();

    expect(typescript.createProgram).toHaveBeenCalled();
  });
});

describe("watching for changes", () => {
  class FakeWatcher extends EventEmitter {
    close = vi.fn();
  }
  let watcher: FakeWatcher;
  let onChange: (eventType: string, fileName: string | null) => void;
  const DEBOUNCE_MS = 500;

  beforeEach(() => {
    vi.useFakeTimers();
    watcher = new FakeWatcher();
    vi.spyOn(fs, "watch").mockImplementation(((_dir: string, _options: unknown, listener: typeof onChange) => {
      onChange = listener;
      return watcher;
    }) as never);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The GAS file in GAS_FILES, in the project setUp makes. */
  const gasFile = (fake: ReturnType<typeof createFakeProject>) =>
    path.join(fake.project.getCurrentDirectory(), "gas_files/a.ts");

  function setUpWatched() {
    const fake = setUp();
    const proxy = fake.create();
    const update = vi.spyOn(VirtualDTSFileManager.prototype, "updateFile");
    return { fake, proxy, update };
  }

  test("watches the GAS directory, including its subdirectories", () => {
    const { fake } = setUpWatched();

    expect(fs.watch).toHaveBeenCalledWith(
      path.join(fake.project.getCurrentDirectory(), "gas_files"),
      { recursive: true },
      expect.any(Function),
    );
  });

  test("rebuilds after a change, and gives tsserver the new file", () => {
    const { fake, update } = setUpWatched();
    fs.writeFileSync(gasFile(fake), "function changedOnDisk() {}");

    onChange("change", "a.ts");
    expect(update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DEBOUNCE_MS);

    expect(update).toHaveBeenCalledTimes(1);
    const contents = fake.languageServiceHost.readFile(fake.virtualFilePath)!;
    expect(contents).toContain("changedOnDisk");
    // Replacing all of tsserver's copy, which also tells tsserver that the project needs updating.
    expect(fake.scriptInfo.editContent).toHaveBeenCalledWith(0, "tsserver's copy".length, contents);
    expect(fake.languageServiceHost.getScriptVersion(fake.virtualFilePath)).toBe("2");
  });

  test("gives tsserver the file again after each change, not just the first", () => {
    const { fake } = setUpWatched();

    for (const name of ["first", "second"]) {
      fs.writeFileSync(gasFile(fake), `function ${name}() {}`);
      onChange("change", "a.ts");
      vi.advanceTimersByTime(DEBOUNCE_MS);
    }

    expect(fake.scriptInfo.editContent).toHaveBeenCalledTimes(2);
    expect(fake.scriptInfo.editContent).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.stringContaining("second"),
    );
  });

  test("leaves tsserver alone after a change that changes no types", () => {
    const { fake, update } = setUpWatched();

    onChange("change", "a.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS);

    expect(update).toHaveBeenCalledTimes(1);
    expect(fake.scriptInfo.editContent).not.toHaveBeenCalled();
    expect(fake.languageServiceHost.getScriptVersion(fake.virtualFilePath)).toBe("1");
  });

  test("rebuilds once for several changes close together", () => {
    const { update } = setUpWatched();

    onChange("change", "a.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS - 1);
    onChange("change", "b.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS - 1);
    onChange("rename", "c.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS);

    expect(update).toHaveBeenCalledTimes(1);
  });

  test("rebuilds again for a later change", () => {
    const { update } = setUpWatched();

    onChange("change", "a.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS);
    onChange("change", "a.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS);

    expect(update).toHaveBeenCalledTimes(2);
  });

  test("ignores an event with no file name", () => {
    const { update } = setUpWatched();

    onChange("change", null);
    vi.advanceTimersByTime(DEBOUNCE_MS);

    expect(update).not.toHaveBeenCalled();
  });

  test("copes with tsserver not knowing the file yet", () => {
    const { fake, update } = setUpWatched();
    fake.projectService.getScriptInfo.mockReturnValue(undefined as never);

    onChange("change", "a.ts");

    expect(() => vi.advanceTimersByTime(DEBOUNCE_MS)).not.toThrow();
    expect(update).toHaveBeenCalledTimes(1);
  });

  test("still gives a working plugin if the watcher cannot start", () => {
    vi.mocked(fs.watch).mockImplementation(() => {
      throw new Error("ENOSPC: no more watchers");
    });
    const fake = setUp();

    expect(() => fake.create()).not.toThrow();
    expect(fake.languageServiceHost.readFile(fake.virtualFilePath)).toContain("fromGas");
    expect(fake.logs).toContainEqual(expect.stringContaining("ENOSPC"));
  });

  // These run on their own, outside of anything tsserver can catch, so they would crash it.
  test("survives a rebuild that fails, and logs it", () => {
    const { fake, update } = setUpWatched();
    update.mockImplementation(() => {
      throw new Error("rebuild failed");
    });

    onChange("change", "a.ts");

    expect(() => vi.advanceTimersByTime(DEBOUNCE_MS)).not.toThrow();
    expect(fake.logs).toContainEqual(expect.stringContaining("rebuild failed"));
  });

  test("keeps working after a rebuild that fails", () => {
    const { update } = setUpWatched();
    update.mockImplementationOnce(() => {
      throw new Error("rebuild failed");
    });

    onChange("change", "a.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS);
    onChange("change", "a.ts");
    vi.advanceTimersByTime(DEBOUNCE_MS);

    expect(update).toHaveBeenCalledTimes(2);
  });

  test("survives the watcher failing, and logs it", () => {
    const { fake } = setUpWatched();

    expect(() => watcher.emit("error", new Error("watcher failed"))).not.toThrow();
    expect(fake.logs).toContainEqual(expect.stringContaining("watcher failed"));
  });

  describe("when the project closes", () => {
    test("stops watching, and disposes of the original language service", () => {
      const { fake, proxy } = setUpWatched();

      proxy.dispose();

      expect(watcher.close).toHaveBeenCalledTimes(1);
      expect(fake.languageService.dispose).toHaveBeenCalledTimes(1);
    });

    test("cancels a rebuild that has not started", () => {
      const { proxy, update } = setUpWatched();

      onChange("change", "a.ts");
      proxy.dispose();
      vi.advanceTimersByTime(DEBOUNCE_MS);

      expect(update).not.toHaveBeenCalled();
    });

    test("copes with a watcher that never started", () => {
      vi.mocked(fs.watch).mockImplementation(() => {
        throw new Error("no watcher");
      });
      const fake = setUp();
      const proxy = fake.create();

      expect(() => proxy.dispose()).not.toThrow();
      expect(fake.languageService.dispose).toHaveBeenCalledTimes(1);
    });
  });
});

import path from "node:path";
import * as ts from "typescript/lib/tsserverlibrary";
import { vi } from "vitest";
import { createLanguageServicePlugin } from "../../src/createPlugin";
import { DEFAULT_COMPILER_OPTIONS } from "./virtualFile";

export const VIRTUAL_FILE_NAME = "__tgas-virtual.d.ts";

export interface FakeProjectOptions {
  projectDir: string;
  /** The plugin's entry in tsconfig.json. */
  config?: Record<string, unknown>;
  rootFiles?: string[];
  containsVirtualFile?: boolean;
  typescript?: typeof ts;
}

/** The parts of tsserver that the plugin uses, with the calls to them recorded. */
export function createFakeProject(options: FakeProjectOptions) {
  const {
    projectDir,
    config = {},
    rootFiles = ["/project/a.ts"],
    containsVirtualFile = false,
    typescript = ts,
  } = options;
  const logs: string[] = [];
  const log = (message: string) => {
    logs.push(message);
  };
  // Closed, so the plugin reads GAS files from disk.
  const scriptInfo = {
    fileName: "scriptInfo",
    reloadFromFile: vi.fn(),
    isScriptOpen: vi.fn(() => false),
    getSnapshot: vi.fn((): ts.IScriptSnapshot => ts.ScriptSnapshot.fromString("tsserver's copy")),
    editContent: vi.fn((_start: number, _end: number, _newText: string) => {}),
  };

  const projectService = {
    logger: {
      info: log,
      msg: log,
      perftrc: log,
      hasLevel: () => true,
      loggingEnabled: () => true,
      startGroup() {},
      endGroup() {},
      close() {},
      getLogFileName: () => undefined,
    },
    getScriptInfo: vi.fn(() => scriptInfo),
    getOrCreateScriptInfoForNormalizedPath: vi.fn((): unknown => scriptInfo),
  };
  const project = {
    projectService,
    getCurrentDirectory: () => projectDir,
    containsFile: vi.fn(() => containsVirtualFile),
    readFile: vi.fn(() => "file contents"),
    getRootFiles: () => rootFiles,
    addRoot: vi.fn(),
  };
  const languageServiceHost = {
    getCompilationSettings: () => DEFAULT_COMPILER_OPTIONS,
    getScriptSnapshot: vi.fn((_fileName: string): unknown => "original snapshot"),
    readFile: vi.fn((_fileName: string): string | undefined => "original contents"),
    fileExists: vi.fn((_fileName: string) => false),
    getScriptVersion: vi.fn((_fileName: string) => "original version"),
    getScriptFileNames: vi.fn((): string[] => ["/project/a.ts"]),
  };
  const languageService = {
    dispose: vi.fn(),
    getQuickInfoAtPosition: vi.fn(function (this: unknown, ..._args: unknown[]) {
      return this;
    }),
  };
  const plugin = createLanguageServicePlugin()({ typescript });
  const asProject = project as unknown as ts.server.Project;
  const create = () =>
    plugin.create({ project, languageService, languageServiceHost, config } as unknown as ts.server.PluginCreateInfo);

  return {
    create,
    plugin,
    project,
    asProject,
    projectService,
    scriptInfo,
    languageService,
    languageServiceHost,
    logs,
    virtualFilePath: path.join(projectDir, VIRTUAL_FILE_NAME),
    getExternalFiles: () => plugin.getExternalFiles!(asProject, 0 as ts.ProgramUpdateLevel),
  };
}

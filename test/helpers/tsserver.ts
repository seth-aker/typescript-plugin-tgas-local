import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, vi } from "vitest";
import { createGasProject, createTempDir, REPO_ROOT } from "./gasProject";

export const REPO_TSSERVER = path.join(REPO_ROOT, "node_modules/typescript/lib/tsserver.js");

/**
 * A copy of TypeScript in a directory of its own, like the one an editor comes with. tsserver looks for
 * plugins next to itself first, so this is how to stop it finding the one linked into this repo.
 * @returns The path of its tsserver.
 */
export function copyTypeScript() {
  const copy = path.join(createGasProject(), "typescript");
  fs.cpSync(path.join(REPO_ROOT, "node_modules/typescript"), copy, { recursive: true, dereference: true });
  return path.join(copy, "lib/tsserver.js");
}

/** The arguments an editor starts tsserver with. None of them help it find the plugin, which has to work without help. */
export const EDITOR_ARGS = [
  "--useInferredProjectPerProjectRoot",
  "--noGetErrOnBackgroundUpdate",
  "--canUseWatchEvents",
  "--validateDefaultNpmLocation",
  "--locale",
  "en",
];

export interface TsServerOptions {
  cwd: string;
  tsserverPath?: string;
  args?: string[];
  /**
   * Whether the server outlives the test that starts it, to be shared by the tests in a file.
   * See useSharedTsServer, which is the way to start one.
   */
  shared?: boolean;
}

export type TsServer = ReturnType<typeof startTsServer>;

interface FileSpan {
  file: string;
  start: { line: number; offset: number };
  end: { line: number; offset: number };
}
/** A place navigation leads to: the file, and the text it selects there. */
export interface NavigationTarget {
  file: string;
  text: string;
}
function toNavigationTarget({ file, start, end }: FileSpan): NavigationTarget {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf-8").split("\n") : [];
  // Spans the virtual file, which only exists in memory, show up with no text.
  const text = start.line === end.line ? (lines[start.line - 1]?.slice(start.offset - 1, end.offset - 1) ?? "") : "";
  return { file, text };
}

/** Runs a real tsserver, which is stopped when the test ends, unless it is shared. */
export function startTsServer({ cwd, tsserverPath = REPO_TSSERVER, args = [], shared = false }: TsServerOptions) {
  const logDir = shared ? createTempDir() : createGasProject();
  const logFile = path.join(logDir, "tsserver.log");
  const server: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    [tsserverPath, ...args, "--logVerbosity", "verbose", "--logFile", logFile],
    // A short debounce, so tests of changes on disk don't wait out the one meant for editors.
    { cwd, env: { ...process.env, TGAS_PLUGIN_DEBOUNCE_MS: "50" } },
  );
  const stop = () => {
    server.kill();
    if (shared) fs.rmSync(logDir, { recursive: true, force: true });
  };
  if (!shared) onTestFinished(stop);

  let exited = false;
  let buffer = Buffer.alloc(0);
  let seq = 0;
  const pending = new Map<
    number,
    { resolve: (response: any) => void; reject: (error: Error) => void; command: string }
  >();
  server.on("exit", () => {
    exited = true;
    pending.forEach(({ reject, command }) => reject(new Error(`tsserver exited during '${command}'`)));
    pending.clear();
  });

  server.stdout.on("data", (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    for (;;) {
      const header = buffer.toString("latin1").match(/Content-Length: (\d+)\r?\n\r?\n/);
      if (!header) return;
      const start = header.index! + header[0].length;
      const end = start + Number(header[1]);
      if (buffer.length < end) return;
      const message = JSON.parse(buffer.subarray(start, end).toString());
      buffer = buffer.subarray(end);
      if (message.type === "response" && pending.has(message.request_seq)) {
        pending.get(message.request_seq)!.resolve(message);
        pending.delete(message.request_seq);
      }
    }
  });

  const write = (command: string, args: unknown) => {
    server.stdin.write(`${JSON.stringify({ seq: ++seq, type: "request", command, arguments: args })}\n`);
    return seq;
  };
  const request = (command: string, args: unknown) =>
    new Promise<any>((resolve, reject) => {
      if (exited) {
        reject(new Error(`tsserver has exited, so it can't answer '${command}'`));
        return;
      }
      pending.set(write(command, args), { resolve, reject, command });
    });
  /** The line and offset of the last part of some text, like 'add' for 'gLib.add'. */
  const locate = (file: string, text: string) => {
    const contents = fs.readFileSync(file, "utf-8");
    const index = contents.indexOf(text);
    if (index === -1) throw new Error(`'${text}' is not in ${file}`);
    const before = contents.slice(0, index + text.lastIndexOf(".") + 1).split("\n");
    return { file, line: before.length, offset: before.at(-1)!.length + 1 };
  };

  const readLog = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf-8") : "");
  /** Where the current test's part of the log starts, so that a shared server's log only shows this test. */
  let logStart = 0;
  /** The files the current test has open, which a shared server closes when the test ends. */
  const openFiles = new Set<string>();
  /**
   * Closes the test's files, which drops their unsaved edits, and lets tsserver close their projects
   * when the next test opens a file. This runs before the test's directories are removed,
   * as the callbacks of onTestFinished run in reverse.
   */
  const closeOpenFiles = async () => {
    openFiles.forEach((file) => write("close", { file }));
    openFiles.clear();
    if (!exited) await request("status", {});
  };

  return {
    open(file: string, projectRootPath = cwd) {
      if (shared && openFiles.size === 0) onTestFinished(closeOpenFiles);
      openFiles.add(file);
      write("open", { file, projectRootPath });
    },
    close(file: string) {
      openFiles.delete(file);
      write("close", { file });
    },
    /** Inserts text at the start of an open file, the way an editor sends typing, without saving it. */
    insertAtStart(file: string, newText: string) {
      const start = { line: 1, offset: 1 };
      write("updateOpen", { changedFiles: [{ fileName: file, textChanges: [{ start, end: start, newText }] }] });
    },
    /** The text an editor would show when hovering over the text, with spaces tidied up. */
    async hover(file: string, text: string): Promise<string | undefined> {
      const { body } = await request("quickinfo", locate(file, text));
      return body?.displayString.replace(/\s+/g, " ");
    },
    async documentation(file: string, text: string): Promise<string | undefined> {
      return (await request("quickinfo", locate(file, text))).body?.documentation;
    },
    /** What an editor would suggest after the end of the text, which should end in a dot. */
    async completions(file: string, text: string): Promise<string[]> {
      const { line, offset } = locate(file, text);
      const { body } = await request("completionInfo", { file, line, offset });
      return (body?.entries ?? []).map((entry: { name: string }) => entry.name);
    },
    /** Where Go to Definition, or another navigation command, on the text leads. */
    async definitions(
      file: string,
      text: string,
      command: "definitionAndBoundSpan" | "definition" | "typeDefinition" | "implementation" = "definitionAndBoundSpan",
    ): Promise<NavigationTarget[]> {
      const { body } = await request(command, locate(file, text));
      const definitions: FileSpan[] = (command === "definitionAndBoundSpan" ? body?.definitions : body) ?? [];
      return definitions.map(toNavigationTarget);
    },
    /** Where Go to Definition on the text leads, as positions, for when the text there isn't saved. */
    async definitionStarts(file: string, text: string): Promise<{ file: string; line: number; offset: number }[]> {
      const { body } = await request("definitionAndBoundSpan", locate(file, text));
      return (body?.definitions ?? []).map(({ file, start }: FileSpan) => ({ file, ...start }));
    },
    /** Whether the text can be renamed, and every place renaming it would change. */
    async rename(file: string, text: string): Promise<{ canRename: boolean; locations: NavigationTarget[] }> {
      const { body } = await request("rename", { ...locate(file, text), findInStrings: false, findInComments: false });
      const locations = (body?.locs ?? []).flatMap((group: { file: string; locs: Omit<FileSpan, "file">[] }) =>
        group.locs.map((loc) => toNavigationTarget({ ...loc, file: group.file })),
      );
      return { canRename: body?.info?.canRename ?? false, locations };
    },
    /**
     * Renames the text and applies the edits without saving, the way an editor does.
     * Every file the rename changes has to be open already.
     * @returns The files it changed.
     */
    async applyRename(file: string, text: string, newName: string): Promise<string[]> {
      const { body } = await request("rename", { ...locate(file, text), findInStrings: false, findInComments: false });
      const groups: { file: string; locs: Omit<FileSpan, "file">[] }[] = body?.locs ?? [];
      const byPosition = (a: { start: FileSpan["start"] }, b: { start: FileSpan["start"] }) =>
        b.start.line - a.start.line || b.start.offset - a.start.offset;
      write("updateOpen", {
        changedFiles: groups.map((group) => ({
          fileName: group.file,
          // From the end backwards, so that each edit leaves the positions of the ones still to come alone.
          textChanges: [...group.locs].sort(byPosition).map(({ start, end }) => ({ start, end, newText: newName })),
        })),
      });
      return groups.map((group) => group.file);
    },
    /** What Find All References on the text lists. */
    async references(file: string, text: string): Promise<NavigationTarget[]> {
      const { body } = await request("references", locate(file, text));
      return (body?.refs ?? []).map(toNavigationTarget);
    },
    async diagnostics(file: string): Promise<string[]> {
      const { body } = await request("semanticDiagnosticsSync", { file });
      return (body ?? []).map(
        (diagnostic: { text: string; start: { line: number } }) => `${diagnostic.start.line}: ${diagnostic.text}`,
      );
    },
    /** Answers once tsserver has dealt with everything so far, and shows that it is still running. */
    async ping() {
      return (await request("status", {})).success as boolean;
    },
    /** What tsserver has logged during the current test. */
    log() {
      return readLog().slice(logStart);
    },
    /** Starts a new test on a shared server, which only shows the log from here on. */
    startTest() {
      logStart = readLog().length;
    },
    hasExited: () => exited,
    stop,
  };
}

const PROJECT_TSCONFIG = {
  target: "es2022",
  module: "esnext",
  moduleResolution: "bundler",
  strict: true,
  noEmit: true,
  lib: ["es2022"],
  types: ["node", "google-apps-script"],
};

export interface UserProjectOptions {
  /** Files to write, keyed by path relative to the project. */
  files: Record<string, string>;
  /** The plugin's entry in tsconfig.json, apart from its name. */
  pluginConfig?: Record<string, unknown>;
  /** Fields of tsconfig.json other than compilerOptions. */
  tsconfig?: Record<string, unknown>;
}

/** A project set up the way the README describes. Packages come from this repo, and it can use the plugin by way of them. */
export function createUserProject({
  files,
  pluginConfig = { "apps-script-directory": "./gas_files" },
  tsconfig = {},
}: UserProjectOptions) {
  const dir = createGasProject({
    ...files,
    "tsconfig.json": JSON.stringify({
      compilerOptions: { ...PROJECT_TSCONFIG, plugins: [{ name: "typescript-plugin-tgas-local", ...pluginConfig }] },
      ...tsconfig,
    }),
  });
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"));
  return dir;
}

export function usingGasRequire(...lines: string[]) {
  return ["import { gasRequire } from 'tgas-local'", "import { vi } from 'vitest'", ...lines, ""].join("\n");
}

export const PLUGIN_NOT_FOUND = "Couldn't find typescript-plugin-tgas-local";
export const TEST_FILE = "tests/a.test.ts";
export const VIRTUAL_FILE = "__tgas-virtual.d.ts";

/**
 * A tsserver for the tests in a file to share, as starting one takes most of the time of a test.
 * Each test sees only its own part of the log, and the files it opens are closed when it ends.
 * Tests of tsserver itself staying up, or of projects closing, should have servers of their own.
 * @returns A function giving the server, as it starts before the first test.
 */
export function useSharedTsServer(args: string[] = []): () => TsServer {
  let server: TsServer | undefined;
  const start = () => {
    server = startTsServer({ cwd: os.tmpdir(), args, shared: true });
  };
  beforeAll(start);
  beforeEach(() => {
    // The test that was running when it exited has failed already. The rest shouldn't fail with it.
    if (server!.hasExited()) {
      server!.stop();
      start();
    }
    server!.startTest();
  });
  afterAll(() => server?.stop());
  return () => server!;
}

export interface OpenProjectOptions {
  /** The tsserver to open it in, which is a new one by default. */
  server?: TsServer;
  /** The arguments to start a new tsserver with. */
  args?: string[];
}
/** Opens a project's test file in a tsserver. */
export function openProject(dir: string, { server, args = [] }: OpenProjectOptions = {}) {
  server ??= startTsServer({ cwd: dir, args });
  const file = path.join(dir, TEST_FILE);
  server.open(file, dir);
  return { server, file, dir };
}
export function untilHover(server: TsServer, file: string, text: string, expected: RegExp) {
  return vi.waitFor(
    async () => {
      expect(await server.hover(file, text)).toMatch(expected);
    },
    { timeout: 15_000, interval: 50 },
  );
}

export const GAS_AND_TEST = {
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
export function openNavigationProject(server: TsServer, tsconfig: Record<string, unknown> = {}) {
  const project = openProject(createUserProject({ files: NAVIGATION_FILES, tsconfig }), { server });
  return {
    ...project,
    gasFile: path.join(project.dir, "gas_files/a.ts"),
    otherGasFile: path.join(project.dir, "gas_files/b.ts"),
  };
}
/** Sorted, so that lists from tsserver can be compared whatever order it gives them in. */
export function sorted<T extends { file: string; text: string }>(targets: T[]) {
  return [...targets].sort((a, b) => a.file.localeCompare(b.file) || a.text.localeCompare(b.text));
}

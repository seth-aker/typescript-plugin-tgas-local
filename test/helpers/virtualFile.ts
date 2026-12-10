import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript/lib/tsserverlibrary";
import type { OpenFileProvider } from "../../src/gasLanguageServiceHost";
import { Logger } from "../../src/logger";
import { VirtualDTSFileManager } from "../../src/virtualDTS";
import { REPO_ROOT } from "./gasProject";

// These paths are only ever in memory. They sit in the repo root so that imports of
// 'tgas-local' and the @types packages resolve the same way they do in a real project.
const VIRTUAL_FILE_PATH = path.join(REPO_ROOT, "__tgas-virtual.d.ts");
const CONSUMER_FILE_PATH = path.join(REPO_ROOT, "__consumer.ts");

const DEFAULT_CONSUMER = `import { gasRequire } from 'tgas-local'
export const gLib = gasRequire('./gas_files')
`;

/** Matches a project set up as the README describes, using TypeScript's default of checking .d.ts files. */
export const DEFAULT_COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts"],
  types: ["node", "google-apps-script"],
  strict: true,
  noEmit: true,
  // tsserver sets this on every project. Without it, TypeScript leaves out .gs files.
  allowNonTsExtensions: true,
};

// Parsing the lib and @types files takes most of the time, and they never change during a run.
const sourceFileCache = new Map<string, ts.SourceFile | undefined>();

function createHost(options: ts.CompilerOptions, overlay: Map<string, string>): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  const optionsKey = JSON.stringify(options);

  host.getCurrentDirectory = () => REPO_ROOT;
  host.fileExists = (fileName) => overlay.has(path.normalize(fileName)) || fileExists.call(host, fileName);
  host.readFile = (fileName) => overlay.get(path.normalize(fileName)) ?? readFile.call(host, fileName);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const overlaid = overlay.get(path.normalize(fileName));
    if (overlaid !== undefined) {
      return ts.createSourceFile(fileName, overlaid, languageVersion);
    }
    if (!fileName.includes("/node_modules/")) {
      return getSourceFile.call(host, fileName, languageVersion, ...rest);
    }
    const key = `${optionsKey}:${fileName}`;
    if (!sourceFileCache.has(key)) {
      sourceFileCache.set(key, getSourceFile.call(host, fileName, languageVersion, ...rest));
    }
    return sourceFileCache.get(key);
  };
  return host;
}

function formatDiagnostics(diagnostics: readonly ts.Diagnostic[]): string[] {
  return diagnostics.map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    if (diagnostic.file && diagnostic.start !== undefined) {
      const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      return `${path.basename(diagnostic.file.fileName)}:${line + 1}: ${message}`;
    }
    return message;
  });
}

function fileDiagnostics(program: ts.Program, sourceFile: ts.SourceFile): string[] {
  return formatDiagnostics([
    ...program.getSyntacticDiagnostics(sourceFile),
    ...program.getSemanticDiagnostics(sourceFile),
  ]);
}

/** A Logger like the one the plugin uses, which also records what was logged. */
export function createTestLogger(): { logger: Logger; messages: string[] } {
  const messages: string[] = [];
  const serverLogger = {
    close() {},
    hasLevel: () => true,
    loggingEnabled: () => true,
    perftrc(message: string) {
      messages.push(message);
    },
    info(message: string) {
      messages.push(message);
    },
    startGroup() {},
    endGroup() {},
    msg(message: string) {
      messages.push(message);
    },
    getLogFileName: () => undefined,
  } satisfies ts.server.Logger;
  return { logger: new Logger(serverLogger), messages };
}

/** Runs the plugin's generator over a directory of GAS files. */
export function generateVirtualFile(
  gasDir: string,
  compilerOptions: ts.CompilerOptions = DEFAULT_COMPILER_OPTIONS,
  getOpenFile?: OpenFileProvider,
) {
  const { logger, messages } = createTestLogger();
  const manager = new VirtualDTSFileManager(ts, compilerOptions, gasDir, logger, getOpenFile);
  return { contents: manager.getVirtualDTSFileContents(), manager, messages };
}

export interface CompileOptions {
  /**
   * Compile these GAS files as part of the project, as happens when the tsconfig.json includes them.
   * Leave out for a project that only includes its tests.
   */
  gasDir?: string;
  /** Source of the file using gasRequire(). It must export the result as `gLib` to use the member helpers. */
  consumer?: string;
  compilerOptions?: ts.CompilerOptions;
}

export interface CompileResult {
  /** Errors in the generated file. Any of these can silently turn hints into `any`, so this should be empty. */
  virtualDiagnostics: string[];
  /** Errors in the file using gasRequire(). */
  consumerDiagnostics: string[];
  /** The type of `gLib`, as a string. */
  gLibType: string | undefined;
  /** The names of everything available on `gLib`. */
  members: string[];
  /**
   * The type of a member of `gLib` as a string, or undefined if there is no such member.
   * A type name that can't be resolved still prints as that name, even though it acts as `any`.
   * Check virtualDiagnostics as well: a correct-looking string doesn't show that the type works.
   */
  typeOf(member: string): string | undefined;
  /** The documentation an editor would show for a member of `gLib`, including its tags. */
  documentationOf(member: string): string;
}

function listGasFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|js|gs)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/**
 * Compiles generated contents with the real tgas-local and GAS types, the way an editor would once
 * the plugin has supplied the file. tsc ignores language service plugins, so this can't be tested with it.
 */
export function compileVirtualFile(contents: string, options: CompileOptions = {}): CompileResult {
  const { gasDir, consumer = DEFAULT_CONSUMER, compilerOptions = DEFAULT_COMPILER_OPTIONS } = options;
  const overlay = new Map([
    [path.normalize(VIRTUAL_FILE_PATH), contents],
    [path.normalize(CONSUMER_FILE_PATH), consumer],
  ]);
  const gasFiles = gasDir ? listGasFiles(gasDir) : [];
  const allOptions = gasFiles.length > 0 ? { ...compilerOptions, allowJs: true } : compilerOptions;
  const program = ts.createProgram({
    rootNames: [VIRTUAL_FILE_PATH, CONSUMER_FILE_PATH, ...gasFiles],
    options: allOptions,
    host: createHost(allOptions, overlay),
  });
  const checker = program.getTypeChecker();
  const virtualFile = program.getSourceFile(VIRTUAL_FILE_PATH)!;
  const consumerFile = program.getSourceFile(CONSUMER_FILE_PATH)!;

  const moduleSymbol = checker.getSymbolAtLocation(consumerFile);
  const gLibSymbol = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find((symbol) => symbol.name === "gLib");
  const gLibType = gLibSymbol && checker.getTypeOfSymbolAtLocation(gLibSymbol, consumerFile);
  const print = (type: ts.Type) => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);

  return {
    virtualDiagnostics: fileDiagnostics(program, virtualFile),
    consumerDiagnostics: fileDiagnostics(program, consumerFile),
    gLibType: gLibType && print(gLibType),
    members: gLibType ? checker.getPropertiesOfType(gLibType).map((symbol) => symbol.name) : [],
    typeOf(member) {
      const symbol = gLibType && checker.getPropertyOfType(gLibType, member);
      return (
        symbol &&
        checker.typeToString(
          checker.getTypeOfSymbolAtLocation(symbol, consumerFile),
          undefined,
          ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType,
        )
      );
    },
    documentationOf(member) {
      const symbol = gLibType && checker.getPropertyOfType(gLibType, member);
      if (!symbol) return "";
      const tags = symbol.getJsDocTags(checker).map((tag) => `@${tag.name} ${ts.displayPartsToString(tag.text)}`);
      return [ts.displayPartsToString(symbol.getDocumentationComment(checker)), ...tags].join("\n").trim();
    },
  };
}

/** Compiles GAS files on their own, without the plugin. Used to check that fixtures are what they claim to be. */
export function compileGasFiles(gasDir: string): { diagnostics: string[]; isScript: boolean } {
  const options = { ...DEFAULT_COMPILER_OPTIONS, allowJs: true };
  const gasFiles = listGasFiles(gasDir);
  const program = ts.createProgram({ rootNames: gasFiles, options, host: createHost(options, new Map()) });
  const sourceFiles = gasFiles.map((file) => {
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) {
      throw new Error(`TypeScript left this file out of the program: ${file}`);
    }
    return sourceFile;
  });
  return {
    diagnostics: sourceFiles.flatMap((sourceFile) => fileDiagnostics(program, sourceFile)),
    // GAS has no modules: everything has to be a global script.
    isScript: sourceFiles.every((sourceFile) => !ts.isExternalModule(sourceFile)),
  };
}

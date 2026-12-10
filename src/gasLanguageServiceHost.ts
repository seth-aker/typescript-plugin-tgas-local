import fs from "node:fs";
import type * as ts from "typescript/lib/tsserverlibrary";

/** Gives the text of a file the editor has open, which can be ahead of what is saved. */
export type OpenFileProvider = (fileName: string) => ts.IScriptSnapshot | undefined;

interface IFileEntry {
  /** Goes up each time the text changes, which is how the language service knows to parse the file again. */
  version: number;
  snapshot: ts.IScriptSnapshot | undefined;
  /** The size and modified time of the file on disk, or undefined when the text came from the editor. */
  diskStamp?: string;
  /** Which call to invalidateDiskFiles the stamp was last checked after. */
  checkedAt?: number;
}

const MISSING = "missing";

// Shared by every project in a tsserver, so that the lib and @types files are parsed once rather than once each.
const documentRegistries = new WeakMap<typeof ts, ts.DocumentRegistry>();

/**
 * A language service host for the GAS files. An open file's text comes from the editor, so positions match
 * what the user sees, even before saving. Any other file is read from disk, and only read again after
 * invalidateDiskFiles, which the plugin calls when its watcher sees a change.
 */
export class GasLanguageServiceHost implements ts.LanguageServiceHost {
  private _ts: typeof ts;
  private _options: ts.CompilerOptions;
  private _rootFileNames: string[] = [];
  private _getOpenFile: OpenFileProvider | undefined;
  private _files = new Map<string, IFileEntry>();
  private _diskGeneration = 0;

  constructor(typescript: typeof ts, options: ts.CompilerOptions, getOpenFile?: OpenFileProvider) {
    this._ts = typescript;
    this._options = options;
    this._getOpenFile = getOpenFile;
  }

  createLanguageService(): ts.LanguageService {
    let registry = documentRegistries.get(this._ts);
    if (!registry) {
      registry = this._ts.createDocumentRegistry(this.useCaseSensitiveFileNames(), this.getCurrentDirectory());
      documentRegistries.set(this._ts, registry);
    }
    return this._ts.createLanguageService(this, registry);
  }
  setRootFileNames(fileNames: string[]) {
    this._rootFileNames = fileNames;
  }
  /** Makes the next use of each file check whether it changed on disk. */
  invalidateDiskFiles() {
    this._diskGeneration++;
  }

  getCompilationSettings() {
    return this._options;
  }
  getScriptFileNames() {
    return this._rootFileNames;
  }
  getScriptVersion(fileName: string) {
    return String(this.getEntry(fileName).version);
  }
  getScriptSnapshot(fileName: string) {
    return this.getEntry(fileName).snapshot;
  }
  getCurrentDirectory() {
    return this._ts.sys.getCurrentDirectory();
  }
  getDefaultLibFileName(options: ts.CompilerOptions) {
    return this._ts.getDefaultLibFilePath(options);
  }
  fileExists(fileName: string) {
    return this._getOpenFile?.(fileName) !== undefined || this._ts.sys.fileExists(fileName);
  }
  readFile(fileName: string, encoding?: string) {
    const open = this._getOpenFile?.(fileName);
    return open ? open.getText(0, open.getLength()) : this._ts.sys.readFile(fileName, encoding);
  }
  readDirectory(...args: Parameters<ts.System["readDirectory"]>) {
    return this._ts.sys.readDirectory(...args);
  }
  directoryExists(directoryName: string) {
    return this._ts.sys.directoryExists(directoryName);
  }
  getDirectories(directoryName: string) {
    return this._ts.sys.getDirectories(directoryName);
  }
  realpath(fileName: string) {
    return this._ts.sys.realpath?.(fileName) ?? fileName;
  }
  useCaseSensitiveFileNames() {
    return this._ts.sys.useCaseSensitiveFileNames;
  }

  private getEntry(fileName: string): IFileEntry {
    const entry = this._files.get(fileName);
    const open = this._getOpenFile?.(fileName);
    if (open) {
      // tsserver keeps the same snapshot until the text changes, so a new one means a new version.
      if (entry?.snapshot === open) return entry;
      return this.setEntry(fileName, { version: (entry?.version ?? 0) + 1, snapshot: open });
    }
    if (entry?.diskStamp !== undefined && entry.checkedAt === this._diskGeneration) return entry;

    const diskStamp = this.statFile(fileName);
    if (entry?.diskStamp === diskStamp) {
      entry.checkedAt = this._diskGeneration;
      return entry;
    }
    const text = diskStamp === MISSING ? undefined : this._ts.sys.readFile(fileName);
    return this.setEntry(fileName, {
      version: (entry?.version ?? 0) + 1,
      snapshot: text === undefined ? undefined : this._ts.ScriptSnapshot.fromString(text),
      diskStamp,
      checkedAt: this._diskGeneration,
    });
  }
  private setEntry(fileName: string, entry: IFileEntry) {
    this._files.set(fileName, entry);
    return entry;
  }
  private statFile(fileName: string) {
    try {
      const stats = fs.statSync(fileName, { throwIfNoEntry: false });
      return stats ? `${stats.mtimeMs}:${stats.size}` : MISSING;
    } catch {
      return MISSING;
    }
  }
}

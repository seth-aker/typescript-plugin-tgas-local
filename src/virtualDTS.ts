import fs from "node:fs";
import path from "node:path";
import type * as ts from "typescript/lib/tsserverlibrary";
import { GasLanguageServiceHost, type OpenFileProvider } from "./gasLanguageServiceHost";
import { Logger } from "./logger";
export interface ISymbolInfo {
  name: string;
  typeString: string;
  documentation: string;
}
/** A place in a GAS file, in the form the language service uses for navigation results. */
export interface ISourceLocation {
  fileName: string;
  /** The declaration's name. */
  textSpan: ts.TextSpan;
  /** The whole declaration. */
  contextSpan: ts.TextSpan;
}
/** Called with the name and the declaration of each global the GAS files declare. */
type DeclarationCallback = (nameNode: ts.Identifier, declaration: ts.Node) => void;
/** Where a member of GasGlobals sits in the virtual file. */
interface IVirtualMember {
  start: number;
  end: number;
  symbolInfo: ISymbolInfo;
}

const TYPE_CHECK_FILE_NAME = "__tgas-type-check.d.ts";

function declarationKey(fileName: string, nameStart: number) {
  return `${fileName}:${nameStart}`;
}

export class VirtualDTSFileManager {
  private _ts: typeof ts;
  private _typeFormatFlags: ts.TypeFormatFlags;
  private _compilerOptions: ts.CompilerOptions;
  private _host: GasLanguageServiceHost;
  private _languageService: ts.LanguageService;
  private _gasFileNames = new Set<string>();
  private _gasProgram!: ts.Program;
  private _checker!: ts.TypeChecker;
  private _logger: Logger;
  private _gasFilesDir: string;
  private _symbolMap: Map<string, ISymbolInfo>;
  private _virtualFileVersion: number = 0;
  private _virtualFileContents: string = "";
  private _virtualFileSnapshot!: ts.IScriptSnapshot;
  private _virtualMembers: IVirtualMember[] = [];
  private _declarations?: {
    program: ts.Program;
    /** The last declaration of each global, which is the one GAS keeps. */
    locations: Map<string, ISourceLocation>;
    /** The name of every declaration of a global, keyed by declarationKey. */
    names: Map<string, string>;
  };

  /**
   * @param getOpenFile Gives the editor's text for an open file, so that the generated types and navigation
   * match it before it is saved.
   */
  constructor(
    typescript: typeof ts,
    compilerOptions: ts.CompilerOptions,
    gasFilesDir: string,
    logger: Logger,
    getOpenFile?: OpenFileProvider,
  ) {
    this._ts = typescript;
    // Written out in full so that the result can be used outside the file it came from. By default,
    // long types are cut short with "... more ...", and namespaces are left out of the names of types.
    this._typeFormatFlags = typescript.TypeFormatFlags.NoTruncation | typescript.TypeFormatFlags.UseFullyQualifiedType;
    this._compilerOptions = {
      ...compilerOptions,
      allowJs: true,
      // TypeScript leaves out .gs files without this.
      allowNonTsExtensions: true,
      // GAS files are global scripts that can all see each other, whatever the project uses for its own files.
      moduleDetection: typescript.ModuleDetectionKind.Legacy,
    };
    this._gasFilesDir = gasFilesDir;
    this._logger = logger;
    this._symbolMap = new Map<string, ISymbolInfo>();
    this._host = new GasLanguageServiceHost(typescript, this._compilerOptions, getOpenFile);
    this._languageService = this._host.createLanguageService();
    this.updateFile();
  }
  /**
   * Finds the GAS files again and reads any that changed on disk, then regenerates the types.
   * @returns Whether the generated file changed.
   */
  updateFile() {
    const files = this.getDirFileNames(this._gasFilesDir);
    this._logger.info(`GAS file found: ${files.join("\n")}`);
    this._gasFileNames = new Set(files);
    this._host.setRootFileNames(files);
    this._host.invalidateDiskFiles();
    return this.generate();
  }
  /**
   * Regenerates the types if the GAS files changed in the editor since they were last generated, such as after
   * a rename or while typing. This is cheap when nothing changed.
   * @returns Whether the generated file changed.
   */
  refresh() {
    if (this._languageService.getProgram() === this._gasProgram) return false;
    return this.generate();
  }
  /** Whether a file is one of the GAS files. */
  isGasFile(fileName: string) {
    return this._gasFileNames.has(path.resolve(fileName));
  }
  private generate() {
    // Only the files that changed are parsed again.
    this._gasProgram = this._languageService.getProgram()!;
    this._checker = this._gasProgram.getTypeChecker();

    this.populateSymbolMap();
    this.replaceUnusableTypes([...this._gasFileNames]);

    const contents = this.generateVirtualFileContents();
    // An edit that changes no types, like most typing inside a function, leaves the version alone,
    // so that the files using gasRequire aren't checked again for nothing.
    if (contents === this._virtualFileContents) return false;
    this._virtualFileContents = contents;
    this._virtualFileSnapshot = this._ts.ScriptSnapshot.fromString(contents);
    this._virtualFileVersion++;
    this._logger.info(`Virtual file updated to version ${this._virtualFileVersion}`);
    return true;
  }
  getVirtualDTSFileContents() {
    return this._virtualFileContents;
  }
  getVirtualFileVersion() {
    return this._virtualFileVersion.toString();
  }
  getScriptSnapshot() {
    return this._virtualFileSnapshot;
  }
  /**
   * Finds the GAS declaration behind a position in the virtual file, as the GAS files are now,
   * including edits that haven't been saved.
   * @returns undefined unless the position is on a member of GasGlobals whose declaration still exists.
   */
  getSourceLocation(virtualPosition: number): ISourceLocation | undefined {
    const name = this.getMemberName(virtualPosition);
    return name === undefined ? undefined : this.getDeclarations().locations.get(name);
  }
  /** The name of the member of GasGlobals at a position in the virtual file. */
  getMemberName(virtualPosition: number): string | undefined {
    return this._virtualMembers.find(({ start, end }) => start <= virtualPosition && virtualPosition <= end)?.symbolInfo
      .name;
  }
  /** Where a global's member of GasGlobals starts in the virtual file. */
  getMemberPosition(name: string): number | undefined {
    return this._virtualMembers.find((member) => member.symbolInfo.name === name)?.start;
  }
  /**
   * The global that something at a position in a GAS file refers to, whether that is its declaration or a use of it.
   * @returns undefined for anything else, such as a local variable with the same name as a global.
   */
  getGlobalNameAt(fileName: string, position: number): string | undefined {
    if (!this.isGasFile(fileName)) return undefined;
    const { names } = this.getDeclarations();
    for (const definition of this._languageService.getDefinitionAtPosition(fileName, position) ?? []) {
      const name = names.get(declarationKey(definition.fileName, definition.textSpan.start));
      if (name !== undefined) return name;
    }
    return undefined;
  }
  /**
   * Every use of a global in the GAS files, including its declarations. Uses anywhere else are left out, like a
   * `{@link}` in a library's documentation that TypeScript resolves to the global because nothing closer has its name.
   */
  findReferences(name: string): ts.ReferencedSymbol[] {
    const location = this.getDeclarations().locations.get(name);
    if (!location) return [];
    return (this._languageService.findReferences(location.fileName, location.textSpan.start) ?? []).map(
      (referencedSymbol) => ({
        ...referencedSymbol,
        references: referencedSymbol.references.filter((reference) => this.isGasFile(reference.fileName)),
      }),
    );
  }
  /** What renaming a global changes in the GAS files, and nowhere else, as findReferences explains. */
  findRenameLocations(
    name: string,
    findInStrings: boolean,
    findInComments: boolean,
    preferences: ts.UserPreferences,
  ): readonly ts.RenameLocation[] {
    const location = this.getDeclarations().locations.get(name);
    if (!location) return [];
    return (
      this._languageService.findRenameLocations(
        location.fileName,
        location.textSpan.start,
        findInStrings,
        findInComments,
        preferences,
      ) ?? []
    ).filter((renameLocation) => this.isGasFile(renameLocation.fileName));
  }
  dispose() {
    this._languageService.dispose();
  }
  /** Where each global is declared in the language service's current program, worked out again only when that changes. */
  private getDeclarations() {
    const program = this._languageService.getProgram()!;
    if (this._declarations?.program !== program) {
      const locations = new Map<string, ISourceLocation>();
      const names = new Map<string, string>();
      // In file order, so that the last declaration of a name wins, as it does in addSymbol and in GAS.
      this.forEachGasDeclaration(program, (nameNode, declaration) => {
        const sourceFile = nameNode.getSourceFile();
        const nameStart = nameNode.getStart(sourceFile);
        const declarationStart = declaration.getStart(sourceFile);
        names.set(declarationKey(sourceFile.fileName, nameStart), nameNode.text);
        locations.set(nameNode.text, {
          fileName: sourceFile.fileName,
          textSpan: { start: nameStart, length: nameNode.getEnd() - nameStart },
          contextSpan: { start: declarationStart, length: declaration.getEnd() - declarationStart },
        });
      });
      this._declarations = { program, locations, names };
    }
    return this._declarations;
  }
  private populateSymbolMap() {
    this._symbolMap.clear();
    this.forEachGasDeclaration(this._gasProgram, (nameNode, declaration) => this.addSymbol(nameNode, declaration));
  }
  private forEachGasDeclaration(program: ts.Program, callback: DeclarationCallback) {
    for (const sourceFile of program.getSourceFiles()) {
      if (sourceFile.isDeclarationFile || !this.isGasFile(sourceFile.fileName)) continue;
      this._ts.forEachChild(sourceFile, (node) => this.visit(node, callback));
    }
  }
  /**
   * Replaces any type that can't be used in the generated file with `any`. A type that doesn't
   * parse would otherwise break the whole file, and take the hints of everything else with it.
   */
  private replaceUnusableTypes(files: string[]) {
    const replace = (symbolInfo: ISymbolInfo, reason: string) => {
      this._logger.info(
        `Using 'any' for '${symbolInfo.name}', as its type '${symbolInfo.typeString}' cannot be used: ${reason}`,
      );
      symbolInfo.typeString = "any";
    };
    // Checked one at a time, because after a parse error TypeScript can report errors on the lines that follow.
    this._symbolMap.forEach((symbolInfo) => {
      const syntaxError = this.findSyntaxError(symbolInfo.typeString);
      if (syntaxError) {
        replace(symbolInfo, syntaxError);
      }
    });
    if (this._symbolMap.size === 0) return;

    const symbols = Array.from(this._symbolMap.values());
    const host = this._ts.createCompilerHost(this._compilerOptions);
    const checkFilePath = path.join(this._gasFilesDir, TYPE_CHECK_FILE_NAME);
    const checkFileContents = `interface __TgasTypeCheck {\n${symbols.map(({ name, typeString }) => `${name}: ${typeString}`).join("\n")}\n}`;
    const program = this._ts.createProgram(
      [...files, checkFilePath],
      this._compilerOptions,
      {
        ...host,
        fileExists: (fileName) => path.normalize(fileName) === checkFilePath || host.fileExists(fileName),
        readFile: (fileName) =>
          path.normalize(fileName) === checkFilePath ? checkFileContents : host.readFile(fileName),
        getSourceFile: (fileName, languageVersion, ...rest) =>
          path.normalize(fileName) === checkFilePath ?
            this._ts.createSourceFile(fileName, checkFileContents, languageVersion)
            // Files that have already been parsed are reused, as this runs each time a GAS file changes.
          : (this._gasProgram.getSourceFile(fileName) ?? host.getSourceFile(fileName, languageVersion, ...rest)),
      },
      this._gasProgram,
    );

    const checkFile = program.getSourceFile(checkFilePath)!;
    for (const diagnostic of program.getSemanticDiagnostics(checkFile)) {
      const line = checkFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line;
      const symbolInfo = symbols[line - 1];
      if (symbolInfo && symbolInfo.typeString !== "any") {
        replace(symbolInfo, this._ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
      }
    }
  }
  private findSyntaxError(typeString: string): string | undefined {
    const { diagnostics } = this._ts.transpileModule(`interface __TgasTypeCheck { member: ${typeString} }`, {
      reportDiagnostics: true,
    });
    const [diagnostic] = diagnostics ?? [];
    return diagnostic && this._ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
  }
  private generateVirtualFileContents() {
    // The offset of each member is recorded as the lines are joined, so that navigation can find its symbol.
    const props: string[] = [];
    const members: IVirtualMember[] = [];
    let propsLength = 0;
    const pushLine = (line: string) => {
      if (props.length > 0) propsLength += "\n".length;
      props.push(line);
      propsLength += line.length;
    };
    this._symbolMap.forEach((symbolInfo) => {
      pushLine(symbolInfo.documentation);
      const start = propsLength + "\n  ".length;
      pushLine(`  ${symbolInfo.name}: ${symbolInfo.typeString}`);
      members.push({ start, end: propsLength, symbolInfo });
    });
    const beforeProps = `
// [tgas-local-plugin] This is a virtual file generated in-memory.
// It contains all top-level symbols from your Google Apps Script directory.

import type { GasValidMocks, IGasOptions } from 'tgas-local';

/**
 * Augments the 'tgas-local' module to provide static types
 * for the dynamically constructed VM context.
 */
declare module 'tgas-local' {
  interface GasGlobals {
  `;
    const afterProps = `
  }
  /** The services tgas-local always provides, whether or not they are mocked. */
  interface GasDefaultMocks {
    Logger: GoogleAppsScript.Base.Logger
    console: Console
    MimeType: GoogleAppsScript.Base.MimeType
  }
  /** Your GAS globals, the default mocks, and only the services passed in as mocks. */
  type IGasRequireReturn<TMocks = {}> = GasGlobals & Omit<GasDefaultMocks, keyof TMocks> & TMocks
  /**
   * Overrides the default 'gasRequire' function signature.
   * Instead of returning 'any', it now returns the strongly-typed
   * 'IGasRequireReturn' interface, enabling full autocompletion and type-checking.
   *
   * @param directory The path to the directory of GAS files.
   * @param globalMocks The services to mock. Only these are available on the returned object, and they can only have properties that the real services have.
   */
  function gasRequire(directory: string, globalMocks?: undefined, options?: IGasOptions): IGasRequireReturn
  function gasRequire<TMocks>(directory: string, globalMocks?: TMocks & GasValidMocks<TMocks>, options?: IGasOptions): IGasRequireReturn<TMocks>
}
`;
    const fileContent = beforeProps + props.join("\n") + afterProps;
    this._virtualMembers = members.map((member) => ({
      ...member,
      start: member.start + beforeProps.length,
      end: member.end + beforeProps.length,
    }));
    this._logger.info(`Generated virtual file content: \n${fileContent}`);
    return fileContent;
  }

  /** Finds each top-level declaration that exists when the GAS files run, which is what gasRequire returns. */
  private visit(node: ts.Node, callback: DeclarationCallback) {
    // 'declare' only describes a type. Nothing exists at runtime.
    if (
      this._ts.canHaveModifiers(node) &&
      this._ts.getModifiers(node)?.some((modifier) => modifier.kind === this._ts.SyntaxKind.DeclareKeyword)
    )
      return;

    if (this._ts.isVariableStatement(node)) {
      node.declarationList.declarations.forEach((declaration) => this.visitBindingName(declaration.name, callback));
    } else if ((this._ts.isFunctionDeclaration(node) || this._ts.isClassDeclaration(node)) && node.name) {
      callback(node.name, node);
    } else if (
      this._ts.isEnumDeclaration(node) ||
      (this._ts.isModuleDeclaration(node) && this._ts.isIdentifier(node.name))
    ) {
      callback(node.name as ts.Identifier, node);
    } else {
      this.visitVarsInsideStatement(node, callback);
    }
  }
  /** A var inside a block, like an if statement or a for loop, is still a global. Anything inside a function isn't. */
  private visitVarsInsideStatement(node: ts.Node, callback: DeclarationCallback) {
    if (this._ts.isFunctionLike(node) || this._ts.isClassLike(node)) return;

    if (this._ts.isVariableDeclarationList(node) && !(node.flags & this._ts.NodeFlags.BlockScoped)) {
      node.declarations.forEach((declaration) => this.visitBindingName(declaration.name, callback));
      return;
    }
    this._ts.forEachChild(node, (child) => this.visitVarsInsideStatement(child, callback));
  }
  private getTypeString(symbol: ts.Symbol, declaration: ts.Node) {
    const implementations =
      symbol.declarations?.filter((each) => this._ts.isFunctionDeclaration(each) && each.body) ?? [];
    // A function declared in several files acts as overloads to TypeScript, but when GAS runs, the last one replaces the others.
    if (implementations.length > 1 && implementations.includes(declaration as ts.Declaration)) {
      const signature = this._checker.getSignatureFromDeclaration(declaration as ts.FunctionDeclaration);
      if (signature) {
        return this._checker.signatureToString(
          signature,
          undefined,
          this._typeFormatFlags | this._ts.TypeFormatFlags.WriteArrowStyleSignature,
        );
      }
    }
    const type = this._checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration!);
    return this._checker.typeToString(type, undefined, this._typeFormatFlags);
  }
  /** A variable's name can be a destructuring pattern, which declares a variable for each name inside it. */
  private visitBindingName(name: ts.BindingName, callback: DeclarationCallback) {
    if (this._ts.isIdentifier(name)) {
      callback(name, name.parent);
      return;
    }
    for (const element of name.elements) {
      if (this._ts.isBindingElement(element)) {
        this.visitBindingName(element.name, callback);
      }
    }
  }
  private addSymbol(nameNode: ts.Identifier, declaration: ts.Node) {
    const symbol = this._checker.getSymbolAtLocation(nameNode);
    // Namespaces containing only types have no value, and nothing exists at runtime.
    if (!symbol?.valueDeclaration || !(symbol.flags & this._ts.SymbolFlags.Value)) return;

    const name = symbol.getName();
    const typeString = this.getTypeString(symbol, declaration);
    const documentation = this.generateJsDocString(symbol);

    this._symbolMap.set(name, { name, typeString, documentation });
  }
  private generateJsDocString(symbol: ts.Symbol) {
    const tags = symbol.getJsDocTags(this._checker);
    const content = symbol.getDocumentationComment(this._checker);
    if (tags.length < 1 && content.length < 1) return "";

    let jsDocString = "\/**\n";
    if (content.length > 0) {
      jsDocString += ` * ${this._ts.displayPartsToString(content)} \n`;
    }
    for (const tag of tags) {
      let tagString = ` * @${tag.name} `;
      if (tag.text) {
        tagString += this._ts.displayPartsToString(tag.text);
      }
      jsDocString += `${tagString}\n`;
    }
    jsDocString += " *\/";
    return jsDocString;
  }
  /** Finds the same files as gasRequire, so that the hints match what it loads. */
  private getDirFileNames(dir: string, followLinks = true): string[] {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name.startsWith(".") || entry.name === "node_modules") return [];

        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          return this.getDirFileNames(fullPath, followLinks);
        }
        if (entry.isSymbolicLink() && this.isLinkToDirectory(fullPath)) {
          // Only the files directly inside a linked directory, which also stops links that loop from going on forever.
          return followLinks ?
              this.getDirFileNames(fullPath, false).filter((file) => path.dirname(file) === fullPath)
            : [];
        }
        return this.hasGasExtension(fullPath) ? [fullPath] : [];
      });
    } catch (err) {
      this._logger.info(`An error occured accessing directory: ${dir}. Error: ${err}`);
      return [];
    }
  }
  private hasGasExtension(filePath: string) {
    const extension = path.extname(filePath);
    return (extension === ".ts" || extension === ".js" || extension === ".gs") && fs.existsSync(filePath);
  }
  private isLinkToDirectory(linkPath: string) {
    try {
      return fs.statSync(linkPath).isDirectory();
    } catch {
      return false;
    }
  }
}

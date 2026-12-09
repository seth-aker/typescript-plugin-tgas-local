import fs from "node:fs";
import path from "node:path";
import type * as ts from "typescript/lib/tsserverlibrary";
import { Logger } from "./logger";
export interface ISymbolInfo {
  name: string;
  typeString: string;
  documentation: string;
}

const TYPE_CHECK_FILE_NAME = "__tgas-type-check.d.ts";

export class VirtualDTSFileManager {
  private _ts: typeof ts;
  private _typeFormatFlags: ts.TypeFormatFlags;
  private _compilerOptions: ts.CompilerOptions;
  private _gasProgram!: ts.Program;
  private _checker!: ts.TypeChecker;
  private _logger: Logger;
  private _gasFilesDir: string;
  private _symbolMap: Map<string, ISymbolInfo>;
  private _virtualFileVersion: number = 0;
  private _virtualFileContents: string = "";
  private _virtualFileSnapshot!: ts.IScriptSnapshot;

  constructor(typescript: typeof ts, compilerOptions: ts.CompilerOptions, gasFilesDir: string, logger: Logger) {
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
    this.updateFile();
  }
  updateFile() {
    const host = this._ts.createCompilerHost(this._compilerOptions);
    const files = this.getDirFileNames(this._gasFilesDir);
    this._logger.info(`GAS file found: ${files.join("\n")}`);
    this._gasProgram = this._ts.createProgram(files, this._compilerOptions, host);
    this._checker = this._gasProgram.getTypeChecker();

    this.populateSymbolMap();
    this.replaceUnusableTypes(files, host);

    this._virtualFileContents = this.generateVirtualFileContents();
    this._virtualFileSnapshot = this._ts.ScriptSnapshot.fromString(this._virtualFileContents);
    this._virtualFileVersion++;
    this._logger.info(`Virtual file updated to version ${this._virtualFileVersion}`);

    return this._virtualFileSnapshot;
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
  private populateSymbolMap() {
    this._symbolMap.clear();
    const programFiles = this._gasProgram.getSourceFiles();
    // TODO: Figure out how to get this caching so this isn't as expensive
    const files = this.getDirFileNames(this._gasFilesDir);
    for (const sourceFile of programFiles) {
      const fileName = path.resolve(sourceFile.fileName);
      if (files.includes(fileName)) {
        this._logger.info(`Reading sourceFile: ${sourceFile.fileName}`);
        if (!sourceFile.isDeclarationFile) {
          this._ts.forEachChild(sourceFile, (node) => this.visit(node));
        }
      }
    }
  }
  /**
   * Replaces any type that can't be used in the generated file with `any`. A type that doesn't
   * parse would otherwise break the whole file, and take the hints of everything else with it.
   */
  private replaceUnusableTypes(files: string[], host: ts.CompilerHost) {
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
    const props: string[] = [];
    this._symbolMap.forEach((symbolInfo) => {
      props.push(symbolInfo.documentation);
      props.push(`  ${symbolInfo.name}: ${symbolInfo.typeString}`);
    });
    const fileContent = `
// [tgas-local-plugin] This is a virtual file generated in-memory.
// It contains all top-level symbols from your Google Apps Script directory.

import type { GasValidMocks, IGasOptions } from 'tgas-local';

/**
 * Augments the 'tgas-local' module to provide static types
 * for the dynamically constructed VM context.
 */
declare module 'tgas-local' {
  interface GasGlobals {
  ${props.join("\n")}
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
    this._logger.info(`Generated virtual file content: \n${fileContent}`);
    return fileContent;
  }

  /** Adds each top-level declaration that exists when the GAS files run, which is what gasRequire returns. */
  private visit(node: ts.Node) {
    // 'declare' only describes a type. Nothing exists at runtime.
    if (
      this._ts.canHaveModifiers(node) &&
      this._ts.getModifiers(node)?.some((modifier) => modifier.kind === this._ts.SyntaxKind.DeclareKeyword)
    )
      return;

    if (this._ts.isVariableStatement(node)) {
      node.declarationList.declarations.forEach((declaration) => this.addBindingName(declaration.name));
    } else if ((this._ts.isFunctionDeclaration(node) || this._ts.isClassDeclaration(node)) && node.name) {
      this.addSymbol(node.name, node);
    } else if (
      this._ts.isEnumDeclaration(node) ||
      (this._ts.isModuleDeclaration(node) && this._ts.isIdentifier(node.name))
    ) {
      this.addSymbol(node.name as ts.Identifier, node);
    } else {
      this.addVarsInsideStatement(node);
    }
  }
  /** A var inside a block, like an if statement or a for loop, is still a global. Anything inside a function isn't. */
  private addVarsInsideStatement(node: ts.Node) {
    if (this._ts.isFunctionLike(node) || this._ts.isClassLike(node)) return;

    if (this._ts.isVariableDeclarationList(node) && !(node.flags & this._ts.NodeFlags.BlockScoped)) {
      node.declarations.forEach((declaration) => this.addBindingName(declaration.name));
      return;
    }
    this._ts.forEachChild(node, (child) => this.addVarsInsideStatement(child));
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
  private addBindingName(name: ts.BindingName) {
    if (this._ts.isIdentifier(name)) {
      this.addSymbol(name, name.parent);
      return;
    }
    for (const element of name.elements) {
      if (this._ts.isBindingElement(element)) {
        this.addBindingName(element.name);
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
        return this.isGasFile(fullPath) ? [fullPath] : [];
      });
    } catch (err) {
      this._logger.info(`An error occured accessing directory: ${dir}. Error: ${err}`);
      return [];
    }
  }
  private isGasFile(filePath: string) {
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

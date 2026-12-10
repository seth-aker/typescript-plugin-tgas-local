import path from "node:path";
import type * as ts from "typescript/lib/tsserverlibrary";
import { VirtualDTSFileManager } from "./virtualDTS";
import { Logger } from "./logger";
import { watchDirectory } from "./watcher";

const VIRTUAL_FILE_NAME = "__tgas-virtual.d.ts";

function getGasDirectory(config: Record<string, unknown>, projectDir: string): string | undefined {
  // "apps_script_directory" is the older spelling, kept so that existing configs still work.
  const directory = config["apps-script-directory"] ?? config.apps_script_directory;
  if (typeof directory !== "string" || directory.length === 0) return undefined;
  return path.resolve(projectDir, directory);
}

export function createLanguageServicePlugin(): ts.server.PluginModuleFactory {
  return function init(modules: { typescript: typeof ts }) {
    // Using the TypeScript that is running the plugin means that it matches, whichever version that is.
    const { typescript: ts } = modules;
    // getExternalFiles has no access to the plugin config, so remember which projects were set up.
    const enabledProjects = new WeakSet<ts.server.Project>();

    function getVirtualFilePath(project: ts.server.Project) {
      return ts.server.toNormalizedPath(path.resolve(project.getCurrentDirectory(), VIRTUAL_FILE_NAME));
    }
    const plugin: ts.server.PluginModule = {
      create(info) {
        const logger = new Logger(info.project.projectService.logger);
        logger.info("Plugin initializing!");
        const { project, languageService, languageServiceHost, config } = info;
        const gasDir = getGasDirectory(config, project.getCurrentDirectory());
        if (!gasDir) {
          logger.info(
            `Plugin disabled: set "apps-script-directory" in the plugin's tsconfig.json entry to the path of your GAS files.`,
          );
          return languageService;
        }
        enabledProjects.add(project);
        const compilerOptions = languageServiceHost.getCompilationSettings();
        const proxy: ts.LanguageService = Object.create(null);

        // setup a wrapper for the language service so that we can modify it.
        for (let key of Object.keys(languageService) as Array<keyof ts.LanguageService>) {
          const x = languageService[key]!;
          // @ts-expect-error
          proxy[key] = (...args: Array<{}>) => x.apply(languageService, args);
        }
        const virtualDTSFilePath = getVirtualFilePath(project);
        const virtualFileManager = new VirtualDTSFileManager(ts, compilerOptions, gasDir, logger, (fileName) => {
          const scriptInfo = project.projectService.getScriptInfo(fileName);
          return scriptInfo?.isScriptOpen() ? scriptInfo.getSnapshot() : undefined;
        });
        const isVirtualFile = (fileName: string) => ts.server.toNormalizedPath(fileName) === virtualDTSFilePath;

        const origGetScriptSnapshot = languageServiceHost.getScriptSnapshot.bind(languageServiceHost);
        const origReadFile = languageServiceHost.readFile.bind(languageServiceHost);
        const origFileExists = languageServiceHost.fileExists.bind(languageServiceHost);
        const origGetScriptVersion = languageServiceHost.getScriptVersion.bind(languageServiceHost);
        const origGetScriptFileNames = languageServiceHost.getScriptFileNames.bind(languageServiceHost);

        languageServiceHost.getScriptSnapshot = (fileName) => {
          return isVirtualFile(fileName) ? virtualFileManager.getScriptSnapshot() : origGetScriptSnapshot(fileName);
        };
        languageServiceHost.readFile = (fileName) => {
          return isVirtualFile(fileName) ? virtualFileManager.getVirtualDTSFileContents() : origReadFile(fileName);
        };
        languageServiceHost.fileExists = (fileName: string) => {
          return isVirtualFile(fileName) || origFileExists(fileName);
        };
        languageServiceHost.getScriptVersion = (fileName) => {
          return isVirtualFile(fileName) ? virtualFileManager.getVirtualFileVersion() : origGetScriptVersion(fileName);
        };
        languageServiceHost.getScriptFileNames = () => {
          const fileNames = origGetScriptFileNames();
          return fileNames.some(isVirtualFile) ? fileNames : [...fileNames, virtualDTSFilePath];
        };

        // Navigation would otherwise end in the virtual file, which the editor can't show. A result on
        // a member of GasGlobals is sent to the GAS declaration it came from instead.
        const toSource = <T extends ts.DocumentSpan>(span: T): T => {
          if (!isVirtualFile(span.fileName)) return span;
          const source = virtualFileManager.getSourceLocation(span.textSpan.start);
          return source ? { ...span, ...source } : span;
        };
        /** Removes results that lead to the same place, as several in the virtual file can. */
        const unique = <T extends ts.DocumentSpan>(spans: readonly T[]): T[] => {
          const seen = new Set<string>();
          return spans.filter(({ fileName, textSpan }) => {
            const key = `${fileName}:${textSpan.start}:${textSpan.length}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        };
        /** Makes sure tsserver can show each result, including ones in GAS files that are outside this project. */
        const prepareFiles = <T extends ts.DocumentSpan>(spans: T[]): T[] => {
          for (const fileName of new Set(spans.map((span) => ts.server.toNormalizedPath(span.fileName)))) {
            if (isVirtualFile(fileName) || project.containsFile(fileName)) continue;
            // tsserver reads each result's text from its ScriptInfo, which a file outside the project may not have yet.
            const scriptInfo = project.projectService.getOrCreateScriptInfoForNormalizedPath(fileName, false);
            // And it works out lines from the copy the file's own project last parsed, which is out of date after
            // unsaved edits until something asks that project for something.
            for (const other of scriptInfo?.containingProjects ?? []) {
              if (other !== project) other.updateGraph();
            }
          }
          return spans;
        };
        function toSources<T extends ts.DocumentSpan>(spans: readonly T[]): T[];
        function toSources<T extends ts.DocumentSpan>(spans: readonly T[] | undefined): T[] | undefined;
        function toSources<T extends ts.DocumentSpan>(spans: readonly T[] | undefined): T[] | undefined {
          return spans && prepareFiles(unique(spans.map(toSource)));
        }

        /**
         * The GAS global a request is about, if it is about one: either something in a GAS file that refers to it,
         * or a use of gasRequire's result, which the language service ties to the global's member of GasGlobals.
         * The type checker sees those as two unrelated symbols, so finding everything means searching for both.
         */
        const getLinkedGlobal = (fileName: string, position: number, results: readonly ts.DocumentSpan[] = []) => {
          const inGasFile = virtualFileManager.getGlobalNameAt(fileName, position);
          if (inGasFile !== undefined) return inGasFile;
          for (const { fileName, textSpan } of results) {
            const member = isVirtualFile(fileName) ? virtualFileManager.getMemberName(textSpan.start) : undefined;
            if (member !== undefined) return member;
          }
          return undefined;
        };
        /** Puts together what both searches found, leaving out the virtual file, which the editor can't show or change. */
        const mergeLinked = <T extends ts.DocumentSpan>(gasSide: readonly T[], testSide: readonly T[]): T[] =>
          prepareFiles(unique([...gasSide, ...testSide]).filter((span) => !isVirtualFile(span.fileName)));

        const findLinkedReferences = (name: string): ts.ReferencedSymbol[] => {
          const memberPosition = virtualFileManager.getMemberPosition(name);
          const testSide =
            memberPosition === undefined ?
              []
            : (languageService.findReferences(virtualDTSFilePath, memberPosition) ?? []);
          const gasSide = virtualFileManager.findReferences(name);
          const definition = gasSide[0]?.definition ?? (testSide[0] && toSource(testSide[0].definition));
          if (!definition) return [];
          const references = mergeLinked(
            gasSide.flatMap((symbol) => symbol.references),
            testSide.flatMap((symbol) => symbol.references),
          );
          return [{ definition: prepareFiles([definition])[0]!, references }];
        };

        proxy.getDefinitionAtPosition = (fileName, position) =>
          toSources(languageService.getDefinitionAtPosition(fileName, position));
        proxy.getDefinitionAndBoundSpan = (fileName, position) => {
          const result = languageService.getDefinitionAndBoundSpan(fileName, position);
          return result?.definitions ? { ...result, definitions: toSources(result.definitions) } : result;
        };
        proxy.getTypeDefinitionAtPosition = (fileName, position) =>
          toSources(languageService.getTypeDefinitionAtPosition(fileName, position));
        proxy.getImplementationAtPosition = (fileName, position) =>
          toSources(languageService.getImplementationAtPosition(fileName, position));
        proxy.findReferences = (fileName, position) => {
          const referencedSymbols = languageService.findReferences(fileName, position);
          const name = getLinkedGlobal(
            fileName,
            position,
            referencedSymbols?.map((symbol) => symbol.definition),
          );
          if (name !== undefined) return findLinkedReferences(name);
          return referencedSymbols?.map((referencedSymbol) => ({
            definition: toSources([referencedSymbol.definition])[0]!,
            references: toSources(referencedSymbol.references),
          }));
        };
        proxy.getReferencesAtPosition = (fileName, position) =>
          proxy.findReferences(fileName, position)?.flatMap((referencedSymbol) => referencedSymbol.references);
        proxy.findRenameLocations = (
          fileName: string,
          position: number,
          findInStrings: boolean,
          findInComments: boolean,
          preferences?: ts.UserPreferences | boolean,
        ) => {
          // The boolean is an older form of the same preference.
          const userPreferences: ts.UserPreferences =
            typeof preferences === "object" ? preferences : { providePrefixAndSuffixTextForRename: !!preferences };
          const locations = languageService.findRenameLocations(
            fileName,
            position,
            findInStrings,
            findInComments,
            userPreferences,
          );
          const name = getLinkedGlobal(fileName, position, locations);
          if (name === undefined) return locations;

          // Renaming only one side would leave the tests using a name that GAS no longer has, or the other way round.
          const memberPosition = virtualFileManager.getMemberPosition(name);
          const testSide =
            memberPosition === undefined ?
              []
            : (languageService.findRenameLocations(
                virtualDTSFilePath,
                memberPosition,
                findInStrings,
                findInComments,
                userPreferences,
              ) ?? []);
          const gasSide = virtualFileManager.findRenameLocations(name, findInStrings, findInComments, userPreferences);
          return mergeLinked(gasSide, testSide);
        };

        /** Gives tsserver the newly generated file, which also marks the project as needing an update. */
        const pushVirtualFile = () => {
          const scriptInfo = project.projectService.getScriptInfo(virtualDTSFilePath);
          if (!scriptInfo) return;
          logger.info(`Reloading script: ${scriptInfo.fileName}`);
          // Not reloadFromFile, which reads the file from disk. It isn't there, so tsserver would only see a change once.
          const contents = virtualFileManager.getVirtualDTSFileContents();
          scriptInfo.editContent(0, scriptInfo.getSnapshot().getLength(), contents);
        };
        const refreshVirtualFile = () => {
          try {
            if (virtualFileManager.refresh()) pushVirtualFile();
          } catch (err) {
            // A request should still get an answer, even if one with the types from before.
            logger.info(`Failed to update the generated types: ${err}`);
          }
        };

        const watcher = watchDirectory(
          gasDir,
          () => {
            logger.info("Reloading project...");
            if (virtualFileManager.updateFile()) pushVirtualFile();
            logger.info("Project reloaded");
          },
          logger,
        );

        // tsserver calls this when it closes the project.
        proxy.dispose = () => {
          watcher.dispose();
          virtualFileManager.dispose();
          languageService.dispose();
        };

        // A request about any other file, such as a test, gets types that include unsaved edits to the GAS files,
        // like the ones a rename makes. A request about a GAS file doesn't need them, and skipping it keeps typing
        // there quick. When the types do change, the request already sees them, as pushVirtualFile marks the project.
        for (const key of Object.keys(proxy) as Array<keyof ts.LanguageService>) {
          if (key === "dispose") continue;
          const method = proxy[key] as (...args: unknown[]) => unknown;
          // @ts-expect-error
          proxy[key] = (...args: unknown[]) => {
            const [fileName] = args;
            if (typeof fileName === "string" && !isVirtualFile(fileName) && !virtualFileManager.isGasFile(fileName)) {
              refreshVirtualFile();
            }
            return method(...args);
          };
        }
        return proxy;
      },
      getExternalFiles(project: ts.server.Project) {
        if (!enabledProjects.has(project)) return [];

        const virtualDTSFile = getVirtualFilePath(project);
        loadFile(project, virtualDTSFile);

        return [virtualDTSFile];
      },
    };
    function loadFile(project: ts.server.Project, fileName: ts.server.NormalizedPath) {
      const logger = new Logger(project.projectService.logger);
      if (project.containsFile(fileName)) {
        logger.info(`Virtual file is already in project.`);
        return;
      }
      const scriptInfo = project.projectService.getOrCreateScriptInfoForNormalizedPath(
        fileName,
        true,
        project.readFile(fileName),
        ts.ScriptKind.TS,
      );
      if (!scriptInfo) {
        logger.info(`FAILED to get or create ScriptInfo for virtual file.`);
        return;
      }
      if (project.getRootFiles().length > 0) {
        project.addRoot(scriptInfo);
        logger.info(`Successfully added virtual file as project root.`);
      } else {
        logger.info(`Project has no projectRootPath, skipping addRoot.`);
      }
    }
    return plugin;
  };
}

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

        /** Gives tsserver the newly generated file, which also marks the project as needing an update. */
        const pushVirtualFile = () => {
          const scriptInfo = project.projectService.getScriptInfo(virtualDTSFilePath);
          if (!scriptInfo) return;
          logger.info(`Reloading script: ${scriptInfo.fileName}`);
          // Not reloadFromFile, which reads the file from disk. It isn't there, so tsserver would only see a change once.
          const contents = virtualFileManager.getVirtualDTSFileContents();
          scriptInfo.editContent(0, scriptInfo.getSnapshot().getLength(), contents);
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

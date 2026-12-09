import path from "node:path"
import fs from 'node:fs'
import * as ts from "typescript/lib/tsserverlibrary"
import { VirtualDTSFileManager } from "./virtualDTS"
import { Logger } from "./logger"

const VIRTUAL_FILE_NAME = '__tgas-virtual.d.ts'
const DEBOUNCE_MS = 500
export function createLanguageServicePlugin(): ts.server.PluginModuleFactory {
  return function init(modules: {typescript: typeof ts}) {
    const { typescript: _ts } = modules
    // getExternalFiles has no access to the plugin config, so remember which projects were set up.
    const enabledProjects = new WeakSet<ts.server.Project>()
    const plugin: ts.server.PluginModule = {
      create(info) {
        const logger = new Logger(info.project.projectService.logger)
        logger.info("Plugin initializing!")
        const { project, languageService, languageServiceHost, config } = info;
        // "apps_script_directory" is the older spelling, kept so that existing configs still work.
        const appsScriptDirectory: unknown = config["apps-script-directory"] ?? config.apps_script_directory
        if(typeof appsScriptDirectory !== "string" || appsScriptDirectory.length === 0) {
          logger.info(`Plugin disabled: set "apps-script-directory" in the plugin's tsconfig.json entry to the path of your GAS files.`)
          return languageService
        }
        enabledProjects.add(project)
        const compilerOptions = languageServiceHost.getCompilationSettings()
        const proxy: ts.LanguageService = Object.create(null);

        // setup a wrapper for the language service so that we can modify it.
        for(let key of Object.keys(languageService) as Array<keyof ts.LanguageService>) {
          const x = languageService[key]!
          // @ts-expect-error 
          proxy[key] = (...args: Array<{}>) => x.apply(languageService, args)
        }
        // logger.info(`config: ${JSON.stringify(config)}`)
        const gasDir = path.join(project.getCurrentDirectory(), appsScriptDirectory)
        const virtualDTSFilePath = ts.server.toNormalizedPath(path.join(project.getCurrentDirectory(), VIRTUAL_FILE_NAME))
        const virtualFileManager = new VirtualDTSFileManager(compilerOptions, gasDir, virtualDTSFilePath, logger)
        
        const origGetScriptSnapshot = languageServiceHost.getScriptSnapshot.bind(languageServiceHost);
        const origReadFile = languageServiceHost.readFile.bind(languageServiceHost);
        const origFileExists = languageServiceHost.fileExists.bind(languageServiceHost)
        const origGetScriptVersion = languageServiceHost.getScriptVersion.bind(languageServiceHost);
        const origGetScriptFileNames = languageServiceHost.getScriptFileNames.bind(languageServiceHost)

        languageServiceHost.getScriptSnapshot = (fileName) => {
          if(ts.server.toNormalizedPath(fileName) === virtualDTSFilePath) {
            logger.info(`getScriptSnapshot: matched fileName: ${fileName} to virtualFileName: ${virtualDTSFilePath}`)
            return virtualFileManager.getScriptSnapshot()
          } 
          return origGetScriptSnapshot(fileName)
        }
        languageServiceHost.readFile = (fileName) => {
          if(ts.server.toNormalizedPath(fileName) === virtualDTSFilePath) {
            logger.info(`readFile: matched fileName: ${fileName} to virtualFileName: ${virtualDTSFilePath}`)
            return virtualFileManager.getVirtualDTSFileContents()
          } 
          return origReadFile(fileName)
        }
        languageServiceHost.fileExists = (fileName: string) => {
          if(ts.server.toNormalizedPath(fileName) === virtualDTSFilePath) {
            logger.info(`fileExists matched, returning true, file: ${ts.server.toNormalizedPath(fileName)}, virtual: ${virtualDTSFilePath}`)
            return true
          } else {
            return origFileExists(fileName)
          }
        }
        languageServiceHost.getScriptVersion = (fileName) => {
          if(ts.server.toNormalizedPath(fileName) === virtualDTSFilePath) {
            const version = virtualFileManager.getVirtualFileVersion()
            logger.info(`sending script version for virtualDTSFile: ${version}`)
            return version
          }
          return origGetScriptVersion(fileName)
        }
        languageServiceHost.getScriptFileNames = () => {
          const fileNames = origGetScriptFileNames()
          if(!fileNames.map(fileName => ts.server.toNormalizedPath(fileName)).includes(virtualDTSFilePath)) {
            logger.info(`virtualFile added to getScriptFileNames`)
            fileNames.push(virtualDTSFilePath)
          }
          return fileNames
        }

        let debounceTimer: NodeJS.Timeout | null = null
        try {
          fs.watch(gasDir, { recursive: true }, (eventType, fileName) => {
            if(!fileName) return
            
            logger.info(`Change detected in ${gasDir}: ${eventType} on ${fileName}`)
            if(debounceTimer) {
              clearTimeout(debounceTimer)
            }
            debounceTimer = setTimeout(() => {
              logger.info('Reloading project...')
              virtualFileManager.updateFile()
              const scriptInfo = project.projectService.getScriptInfo(virtualDTSFilePath)
              if(scriptInfo) {
                logger.info(`Reloading script: ${scriptInfo.fileName}`)
                scriptInfo.reloadFromFile()
              }
              logger.info('Project reloaded')
            }, DEBOUNCE_MS)  
          })  
        } catch (err: any) {
          logger.info(`Failed to start file watcher on ${gasDir}: ${err.message}`);
        }

        return proxy
      },
      getExternalFiles(project: ts.server.Project) {
        if(!enabledProjects.has(project)) return []

        const virtualDTSFile = ts.server.toNormalizedPath(path.resolve(project.getCurrentDirectory(), VIRTUAL_FILE_NAME))
        
        loadFile(project, virtualDTSFile)

        return [virtualDTSFile]
      }
    }
    function loadFile(project: ts.server.Project, fileName: ts.server.NormalizedPath) {
      const logger = new Logger(project.projectService.logger)
      if(project.containsFile(fileName)) {
        logger.info(`Virtual file is already in project.`);
        return
      }
      const scriptInfo = project.projectService.getOrCreateScriptInfoForNormalizedPath(
        fileName,
        true,
        project.readFile(fileName),
        ts.ScriptKind.TS
      );
      if(!scriptInfo) {
        logger.info(`FAILED to get or create ScriptInfo for virtual file.`);
        return;
      }
      if(project.getRootFiles().length > 0) {
        project.addRoot(scriptInfo)
        logger.info(`Successfully added virtual file as project root.`);
      } else {
        logger.info(`Project has no projectRootPath, skipping addRoot.`);
      }
    }
    return plugin
  }
}

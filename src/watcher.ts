import fs from "node:fs";
import { Logger } from "./logger";

const DEBOUNCE_MS = 500;

export interface IDirectoryWatcher {
  dispose(): void;
}

/**
 * Calls onChange once changes in a directory have settled.
 * The callbacks here run outside of anything tsserver can catch, so an error
 * that gets out of one of them would crash tsserver and every plugin running in it.
 */
export function watchDirectory(dir: string, onChange: () => void, logger: Logger): IDirectoryWatcher {
  let watcher: fs.FSWatcher | undefined;
  let debounceTimer: NodeJS.Timeout | undefined;

  const stop = () => {
    clearTimeout(debounceTimer);
    watcher?.close();
    watcher = undefined;
  };
  try {
    watcher = fs.watch(dir, { recursive: true }, (eventType, fileName) => {
      if (!fileName) return;

      logger.info(`Change detected in ${dir}: ${eventType} on ${fileName}`);
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        try {
          onChange();
        } catch (err) {
          logger.info(`Failed to update after a change in ${dir}: ${err}`);
        }
      }, DEBOUNCE_MS);
    });
    watcher.on("error", (err) => {
      logger.info(`Stopped watching ${dir}, so hints will not update until the TS server restarts: ${err}`);
      stop();
    });
  } catch (err) {
    logger.info(`Failed to start file watcher on ${dir}: ${err}`);
  }
  return {
    dispose() {
      logger.info(`Stopped watching ${dir}`);
      stop();
    },
  };
}

import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  createUserProject,
  type OpenProjectOptions,
  openProject,
  TEST_FILE,
  untilHover,
  usingGasRequire,
  useSharedTsServer,
} from "../helpers/tsserver";

/** Updates after changes on disk, run in a file per set of arguments so that the two can run in parallel. */
export function describeWatching(name: string, args: string[]) {
  describe(`changes to GAS files, with ${name}`, () => {
    const tsserver = useSharedTsServer(args);
    function openWatched(options: OpenProjectOptions = { server: tsserver() }) {
      const opened = openProject(
        createUserProject({
          files: {
            "gas_files/a.ts": "function editable() { return 1 }\nconst REMOVED = 1",
            [TEST_FILE]: usingGasRequire(
              `const gLib = gasRequire('./gas_files')`,
              "gLib.editable",
              "gLib.REMOVED",
              "gLib.ADDED",
              "gLib.NESTED",
            ),
          },
        }),
        options,
      );
      return { ...opened, gasDir: path.join(opened.dir, "gas_files") };
    }

    test("update hints when a file is edited", async () => {
      const { server, file, gasDir } = openWatched();
      expect(await server.hover(file, "gLib.editable")).toContain("() => number");

      fs.writeFileSync(path.join(gasDir, "a.ts"), `function editable() { return 'text' }`);

      await untilHover(server, file, "gLib.editable", /\(\) => string/);
      await untilHover(server, file, "gLib.REMOVED", /any/);
    });

    test("update hints when a file is added", async () => {
      const { server, file, gasDir } = openWatched();
      await server.hover(file, "gLib.editable");

      fs.writeFileSync(path.join(gasDir, "b.ts"), "const ADDED = 42");

      await untilHover(server, file, "gLib.ADDED", /ADDED: 42/);
    });

    test("update hints when a directory is added", async () => {
      const { server, file, gasDir } = openWatched();
      await server.hover(file, "gLib.editable");

      fs.mkdirSync(path.join(gasDir, "new/deep"), { recursive: true });
      fs.writeFileSync(path.join(gasDir, "new/deep/c.ts"), "const NESTED = 7");

      await untilHover(server, file, "gLib.NESTED", /NESTED: 7/);
    });

    test("update hints when a file is deleted", async () => {
      const { server, file, gasDir } = openWatched();
      fs.writeFileSync(path.join(gasDir, "b.ts"), "const ADDED = 42");
      await untilHover(server, file, "gLib.ADDED", /ADDED: 42/);

      fs.rmSync(path.join(gasDir, "b.ts"));

      await untilHover(server, file, "gLib.ADDED", /any/);
    });

    test("do not stop tsserver if the whole directory is deleted", async () => {
      // A server of its own, as this checks that the server stays up.
      const { server, file, gasDir } = openWatched({ args });
      await server.hover(file, "gLib.editable");

      fs.rmSync(gasDir, { recursive: true });

      await untilHover(server, file, "gLib.editable", /any/);
      expect(server.hasExited()).toBe(false);
      expect(await server.ping()).toBe(true);
    });
  });
}

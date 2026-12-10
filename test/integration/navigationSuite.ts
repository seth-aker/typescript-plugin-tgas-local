import fs from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { GAS_AND_TEST, openNavigationProject, sorted, VIRTUAL_FILE, useSharedTsServer } from "../helpers/tsserver";

/** Navigation from a test, run in a file per tsconfig so that the two can run in parallel. */
export function describeNavigation(name: string, tsconfig: Record<string, unknown>) {
  describe(`navigation, with GAS files ${name}`, () => {
    const tsserver = useSharedTsServer();
    const openForSetup = () => openNavigationProject(tsserver(), tsconfig);

    test("Go to Definition leads to the GAS declaration", async () => {
      const { server, file, gasFile } = openForSetup();

      expect(await server.definitions(file, "gLib.add")).toEqual([{ file: gasFile, text: "add" }]);
      expect(await server.definitions(file, "gLib.NAME")).toEqual([{ file: gasFile, text: "NAME" }]);
    });

    test.each(["definition", "implementation"] as const)(
      "the '%s' command leads to the GAS declaration",
      async (command) => {
        const { server, file, gasFile } = openForSetup();

        expect(await server.definitions(file, "gLib.add", command)).toEqual([{ file: gasFile, text: "add" }]);
      },
    );

    test("Go to Type Definition doesn't lead into the virtual file", async () => {
      const { server, file } = openForSetup();

      const targets = await server.definitions(file, "gLib.add", "typeDefinition");
      expect(targets.map((target) => path.basename(target.file))).not.toContain(VIRTUAL_FILE);
    });

    test("Find All References lists the GAS declaration and each use, and nothing in the virtual file", async () => {
      const { server, file, gasFile } = openForSetup();

      const references = await server.references(file, "gLib.add");
      expect(references).toEqual(
        expect.arrayContaining([
          { file: gasFile, text: "add" },
          { file, text: "add" },
        ]),
      );
      expect(references.filter((reference) => reference.file === file)).toHaveLength(2);
      expect(references.map((reference) => path.basename(reference.file))).not.toContain(VIRTUAL_FILE);
    });

    test("follows edits to an open GAS file that haven't been saved", async () => {
      const { server, file, gasFile } = openForSetup();
      server.open(gasFile);

      server.insertAtStart(gasFile, "// unsaved\n\n");

      // 'add' is on line 2 of the saved file, so two unsaved lines put it on line 4.
      expect(await server.definitionStarts(file, "gLib.add")).toEqual([{ file: gasFile, line: 4, offset: 10 }]);
    });

    test("follows a GAS declaration that moves", async () => {
      const { server, file, gasFile } = openForSetup();
      await server.hover(file, "gLib.add");

      fs.writeFileSync(gasFile, `// moved down\n\n${GAS_AND_TEST["gas_files/a.ts"]}`);

      await vi.waitFor(
        async () => {
          const [target] = await server.definitions(file, "gLib.add");
          // The old position is now a blank line, so a span that didn't move would select no text.
          expect(target).toEqual({ file: gasFile, text: "add" });
        },
        { timeout: 15_000, interval: 50 },
      );
    });

    test("Find All References from a test also lists the uses in GAS files", async () => {
      const { server, file, otherGasFile } = openForSetup();

      expect(await server.references(file, "gLib.add")).toContainEqual({ file: otherGasFile, text: "add" });
    });

    test("Rename from a test changes the GAS declaration, its uses in GAS files and in tests, and nothing else", async () => {
      const { server, file, gasFile, otherGasFile } = openForSetup();

      const { canRename, locations } = await server.rename(file, "gLib.add");

      expect(canRename).toBe(true);
      expect(sorted(locations)).toEqual(
        sorted([
          { file: gasFile, text: "add" },
          { file: otherGasFile, text: "add" },
          { file, text: "add" },
          { file, text: "add" },
        ]),
      );
    });
  });
}

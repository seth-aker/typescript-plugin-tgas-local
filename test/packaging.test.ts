import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import * as ts from "typescript/lib/tsserverlibrary";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { REPO_ROOT } from "./helpers/gasProject";
import { copyTypeScript, createUserProject, startTsServer, usingGasRequire } from "./helpers/tsserver";

let workDir: string;
let packageDir: string;
let packedFiles: string[];
let packedManifest: Record<string, any>;

beforeAll(() => {
  workDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tgas-plugin-pack-")));
  // Not running the prepack script, as other tests are using lib, which it would delete.
  execSync(`pnpm pack --ignore-scripts --pack-destination "${workDir}"`, { cwd: REPO_ROOT, stdio: "pipe" });
  const tarball = fs.readdirSync(workDir).find((name) => name.endsWith(".tgz"))!;
  execFileSync("tar", ["xzf", tarball], { cwd: workDir });
  packageDir = path.join(workDir, "package");
  packedFiles = (fs.readdirSync(packageDir, { recursive: true }) as string[]).map((file) =>
    file.split(path.sep).join("/"),
  );
  packedManifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf-8"));
});
afterAll(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe("the package", () => {
  test("has the entry point it names", () => {
    expect(packedManifest.main).toBe("lib/index.js");
    expect(packedFiles).toContain("lib/index.js");
  });

  test("has one built file for each source file, and no leftovers", () => {
    const sources = fs
      .readdirSync(path.join(REPO_ROOT, "src"))
      .map((file) => file.replace(/\.ts$/, ".js"))
      .sort();
    const built = packedFiles
      .filter((file) => /^lib\/[^/]+\.js$/.test(file))
      .map((file) => file.replace("lib/", ""))
      .sort();

    expect(built).toEqual(sources);
  });

  test("has its documentation and licence", () => {
    expect(packedFiles).toEqual(expect.arrayContaining(["README.md", "LICENSE", "package.json"]));
  });

  test.each(["src", "test", "sample", "scripts", ".vscode", "node_modules"])("leaves out %s", (directory) => {
    expect(packedFiles.filter((file) => file === directory || file.startsWith(`${directory}/`))).toEqual([]);
  });

  test("has nothing to install but its peers", () => {
    expect(packedManifest.dependencies).toBeUndefined();
    expect(Object.keys(packedManifest.peerDependencies).sort()).toEqual(["tgas-local", "typescript"]);
  });

  test("has no workspace references left in what users install", () => {
    expect(JSON.stringify(packedManifest.peerDependencies)).not.toContain("workspace:");
  });
});

describe("the versions it asks for", () => {
  test("are TypeScript 6.0 only, as TypeScript 7 cannot run plugins", () => {
    expect(packedManifest.peerDependencies.typescript).toBe(">=6.0.0 <6.1.0");
    expect(ts.version).toMatch(/^6\.0\./);
  });

  test("include the tgas-local it is tested with, which has what the generated file uses", () => {
    const installed = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "node_modules/tgas-local/package.json"), "utf-8"),
    );
    const [major, minor] = installed.version.split(".").map(Number);
    const [wantedMajor, wantedMinor] = packedManifest.peerDependencies["tgas-local"]
      .replace("^", "")
      .split(".")
      .map(Number);

    expect(major).toBe(wantedMajor);
    expect(minor).toBeGreaterThanOrEqual(wantedMinor);
    const types = fs.readFileSync(path.join(REPO_ROOT, "node_modules/tgas-local/lib/types/globalMocks.d.ts"), "utf-8");
    expect(types).toContain("GasValidMocks");
  });
});

describe("when loaded", () => {
  test("needs nothing but Node, as tsserver supplies TypeScript", () => {
    const load = createRequire(path.join(packageDir, "noop.js"));
    const factory = load(packageDir);
    const plugin = factory({ typescript: ts });

    expect(factory).toBeTypeOf("function");
    expect(plugin.create).toBeTypeOf("function");
    expect(plugin.getExternalFiles).toBeTypeOf("function");
  });

  test("does not import anything apart from Node and itself", () => {
    const built = packedFiles.filter((file) => /^lib\/[^/]+\.js$/.test(file));
    const imports = built.flatMap((file) =>
      [...fs.readFileSync(path.join(packageDir, file), "utf-8").matchAll(/require\("([^"]+)"\)/g)].map(
        (match) => match[1]!,
      ),
    );

    expect(imports.filter((name) => !name.startsWith("node:") && !name.startsWith("./"))).toEqual([]);
  });

  test("works from the package, in a project set up as the README says", async () => {
    const dir = createUserProject({
      files: {
        "gas_files/a.ts": "function add(a: number) { return a }",
        "tests/a.test.ts": usingGasRequire(`const gLib = gasRequire('./gas_files')`, "gLib.add"),
      },
    });
    const file = path.join(dir, "tests/a.test.ts");
    fs.cpSync(packageDir, path.join(workDir, "node_modules/typescript-plugin-tgas-local"), { recursive: true });
    // Its own TypeScript and nothing else to find, so that this can't load the plugin linked into this repo.
    const server = startTsServer({
      cwd: dir,
      tsserverPath: copyTypeScript(),
      args: ["--pluginProbeLocations", workDir],
    });
    server.open(file);

    expect(await server.hover(file, "gLib.add")).toContain("(a: number) => number");
    expect(server.log()).toContain(path.join(workDir, "node_modules"));
  });
});

describe("the README", () => {
  const readme = () => fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf-8");

  test("shows a tsconfig.json that works", async () => {
    const block = readme().match(/```json\n(\{[\s\S]*?"plugins"[\s\S]*?\})\n```/)![1]!;
    const { config, error } = ts.parseConfigFileTextToJson("tsconfig.json", block);
    expect(error).toBeUndefined();

    // TypeScript only reads plugins from compilerOptions, and ignores them anywhere else without an error.
    expect(config.plugins).toBeUndefined();
    const [pluginConfig] = config.compilerOptions.plugins as Array<{ name: string } & Record<string, unknown>>;
    expect(pluginConfig!.name).toBe(packedManifest.name);
    const setting = Object.keys(pluginConfig!).find((key) => key !== "name")!;
    const dir = createUserProject({
      files: {
        "gas_files/a.ts": "function add(a: number) { return a }",
        "tests/a.test.ts": usingGasRequire(`const gLib = gasRequire('./gas_files')`, "gLib.add"),
      },
      pluginConfig: { [setting]: "./gas_files" },
    });
    const file = path.join(dir, "tests/a.test.ts");
    const server = startTsServer({ cwd: dir });
    server.open(file);

    expect(await server.hover(file, "gLib.add")).toContain("(a: number) => number");
  });

  test("installs a TypeScript the package accepts", () => {
    expect(readme()).toContain("typescript@~6.0.3");
  });

  test("lists the types its tsconfig.json needs", () => {
    expect(readme()).toContain('"types": ["node", "google-apps-script"]');
  });
});

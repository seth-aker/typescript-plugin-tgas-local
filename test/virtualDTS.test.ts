import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript/lib/tsserverlibrary";
import { describe, expect, test } from "vitest";
import { createGasProject, fixturePath, listFixtures } from "./helpers/gasProject";
import {
  type CompileOptions,
  compileVirtualFile,
  DEFAULT_COMPILER_OPTIONS,
  generateVirtualFile,
} from "./helpers/virtualFile";

const generatedContents = new Map<string, string>();

/** Generates the file for a directory and compiles it, in a project that includes the GAS files. */
function analyze(gasDir: string, options: CompileOptions = {}) {
  // Generating is the slow part, and none of the tests using this change their GAS files.
  const contents = generatedContents.get(gasDir) ?? generateVirtualFile(gasDir).contents;
  generatedContents.set(gasDir, contents);
  return compileVirtualFile(contents, { gasDir, ...options });
}

function usingGLib(...lines: string[]) {
  return `import { gasRequire } from 'tgas-local'
export const gLib = gasRequire('./gas_files')
${lines.join("\n")}
`;
}

describe("every fixture", () => {
  test.each(listFixtures())("%s generates a file with no errors", (name) => {
    expect(analyze(fixturePath(name)).virtualDiagnostics).toEqual([]);
  });

  test.each(listFixtures())("%s gives gLib a real type", (name) => {
    expect(analyze(fixturePath(name)).gLibType).toContain("IGasRequireReturn");
  });
});

describe("simple declarations", () => {
  test("are available with their types", () => {
    const result = analyze(fixturePath("basic"));

    expect(result.typeOf("add")).toBe("(a: number, b: number) => number");
    expect(result.typeOf("GREETING")).toBe('"hello"');
    expect(result.typeOf("counter")).toBe("number");
    expect(result.typeOf("legacy")).toBe("boolean");
    expect(result.typeOf("double")).toBe("(x: number) => number");
  });

  test("are checked where they are used", () => {
    const result = analyze(fixturePath("basic"), {
      consumer: usingGLib(`gLib.add(1, 'two')`, `gLib.notDeclared`),
    });

    expect(result.consumerDiagnostics).toEqual([
      expect.stringContaining(`'string' is not assignable to parameter of type 'number'`),
      expect.stringContaining(`Property 'notDeclared' does not exist`),
    ]);
  });

  test("that are local to a function are not available", () => {
    const { members } = analyze(fixturePath("declarations"));

    expect(members).toContain("outer");
    expect(members).not.toContain("insideFunction");
    expect(members).not.toContain("nestedFunction");
  });

  test.each(["NotAValue", "AlsoNotAValue", "OnlyTypes"])("%s is only a type, so it is not available", (name) => {
    expect(analyze(fixturePath("declarations")).members).not.toContain(name);
  });

  test.each(["ambientOnly", "ambientFunction", "AmbientClass", "AmbientEnum", "AmbientNamespace"])(
    "%s uses declare, so it is not available",
    (name) => {
      expect(analyze(fixturePath("declarations")).members).not.toContain(name);
    },
  );

  test.each([
    ["first", "1"],
    ["second", "2"],
    ["fromObject", "number"],
    ["toNewName", "number"],
    ["deep", "number"],
    ["others", "{ extra: number; }"],
    ["fromArray", "number"],
    ["afterGap", "number"],
    ["remaining", "[number]"],
  ])("%s, declared alongside others, is %s", (name, expected) => {
    expect(analyze(fixturePath("declarations")).typeOf(name)).toBe(expected);
  });

  test("that are enums can be used", () => {
    const result = analyze(fixturePath("declarations"), {
      consumer: usingGLib("export const green = gLib.Color.Green", "gLib.Color.Purple"),
    });

    expect(result.typeOf("Color")).toBe("typeof Color");
    expect(result.consumerDiagnostics).toEqual([expect.stringContaining(`Property 'Purple' does not exist`)]);
  });

  test("that are namespaces can be used", () => {
    const result = analyze(fixturePath("declarations"), {
      consumer: usingGLib("export const inside: number = gLib.WithValue.inside"),
    });

    expect(result.consumerDiagnostics).toEqual([]);
  });

  test("in a .d.ts file are not available", () => {
    const gasDir = createGasProject({
      "types.d.ts": "declare function onlyDeclared(): string",
      "a.ts": "function real() {}",
    });
    const { members } = analyze(gasDir);

    expect(members).toContain("real");
    expect(members).not.toContain("onlyDeclared");
  });
});

describe("classes", () => {
  test("are available, and can be constructed and used", () => {
    const result = analyze(fixturePath("declarations"), {
      consumer: usingGLib(
        "export const greeting: string = new gLib.Greeter().greet()",
        "new gLib.Greeter().notAMethod()",
      ),
    });

    expect(result.typeOf("Greeter")).toBe("typeof Greeter");
    expect(result.consumerDiagnostics).toEqual([expect.stringContaining(`Property 'notAMethod' does not exist`)]);
  });

  test("keep their static members", () => {
    const gasDir = createGasProject({
      "a.ts": "class WithStatic { static count = 1 }",
    });
    const result = analyze(gasDir, {
      consumer: usingGLib("export const count: number = gLib.WithStatic.count"),
    });

    expect(result.consumerDiagnostics).toEqual([]);
  });

  test("can be extended across files", () => {
    const gasDir = createGasProject({
      "a.ts": "class Base { base() { return 1 } }",
      "b.ts": "class Child extends Base { child() { return 2 } }",
    });
    const result = analyze(gasDir, {
      consumer: usingGLib("export const value: number = new gLib.Child().base()"),
    });

    expect(result.consumerDiagnostics).toEqual([]);
  });
});

describe("type shapes", () => {
  test.each([
    ["generic", "<T>(value: T) => T"],
    ["overloaded", "{ (value: string): string; (value: number): number; }"],
    ["optionalParam", "(value?: string | undefined) => string | undefined"],
    ["restParam", "(...values: number[]) => number[]"],
    ["defaultParam", "(value?: number | undefined) => number"],
    ["withCallback", "(callback: (value: string) => boolean) => boolean"],
    ["asyncFunction", "() => Promise<number>"],
    ["literal", '"exact"'],
    ["union", '1 | "a"'],
    ["tuple", "[string, number]"],
    ["nestedObject", "{ a: { b: { c: boolean; }; }; }"],
    ["recursive", "Tree"],
  ])("%s is %s", (member, expected) => {
    expect(analyze(fixturePath("type-shapes")).typeOf(member)).toBe(expected);
  });

  test("keep their behaviour where they are used", () => {
    const result = analyze(fixturePath("type-shapes"), {
      consumer: usingGLib(
        `export const fromGeneric: string = gLib.generic('x')`,
        `export const fromOverload: number = gLib.overloaded(1)`,
        `gLib.overloaded(true)`,
      ),
    });

    expect(result.consumerDiagnostics).toEqual([expect.stringContaining("No overload matches this call")]);
  });
});

describe("Google Apps Script types", () => {
  test.each([
    ["returnsNamespaced", "() => GoogleAppsScript.Spreadsheet.Spreadsheet"],
    ["returnsDeeplyNamespaced", "() => GoogleAppsScript.URL_Fetch.HTTPResponse"],
    ["takesNamespaced", "(sheet: GoogleAppsScript.Spreadsheet.Sheet) => string"],
    ["returnsNamespacedArray", "() => GoogleAppsScript.Spreadsheet.Sheet[]"],
    ["returnsNamespacedUnion", "() => GoogleAppsScript.Spreadsheet.Sheet | null"],
  ])("%s is %s", (member, expected) => {
    expect(analyze(fixturePath("gas-types")).typeOf(member)).toBe(expected);
  });

  test("work rather than acting as any where they are used", () => {
    const result = analyze(fixturePath("gas-types"), {
      consumer: usingGLib(`gLib.returnsNamespaced().getName()`, `gLib.returnsNamespaced().notAMethod()`),
    });

    expect(result.consumerDiagnostics).toEqual([expect.stringContaining(`Property 'notAMethod' does not exist`)]);
  });

  test("from top-level code are written in full", () => {
    expect(analyze(fixturePath("top-level-services")).typeOf("ui")).toBe("GoogleAppsScript.Base.Ui");
  });
});

describe("large types", () => {
  test("are written in full", () => {
    const result = analyze(fixturePath("large-types"));

    expect(result.typeOf("largeObject")).toContain("prop59: number");
    expect(result.typeOf("returnsLargeUnion")).toContain('"value59"');
    expect(result.typeOf("deeplyNested")).toContain("level0: boolean");
    expect(generateVirtualFile(fixturePath("large-types")).contents).not.toMatch(/\.\.\. \d+ more/);
  });

  test("do not affect the hints of anything else", () => {
    expect(analyze(fixturePath("large-types")).typeOf("stillWorks")).toBe("() => number");
  });
});

describe("types that are hard to write out", () => {
  test("do not affect the hints of anything else", () => {
    const result = analyze(fixturePath("unprintable-types"));

    expect(result.typeOf("stillWorks")).toBe("() => number");
  });

  test.each(["returnsAnonymousClass", "returnsLocalClass", "returnsLocalInterface"])(
    "%s falls back to any, and says so in the log",
    (member) => {
      const { contents, messages } = generateVirtualFile(fixturePath("unprintable-types"));

      expect(contents).toContain(`${member}: any`);
      expect(messages).toContainEqual(expect.stringContaining(`Using 'any' for '${member}'`));
    },
  );

  test.each([
    ["returnsItself", "() => { next: () => { next: typeof returnsItself; }; }"],
    ["uniqueKey", "typeof uniqueKey"],
    ["withGetter", "{ readonly value: number; }"],
    ["withProperties", "typeof withProperties"],
  ])("%s keeps its type", (member, expected) => {
    expect(analyze(fixturePath("unprintable-types")).typeOf(member)).toBe(expected);
  });

  test("that are fine are not logged as replaced", () => {
    const { messages } = generateVirtualFile(fixturePath("basic"));

    expect(messages).not.toContainEqual(expect.stringContaining("Using 'any'"));
  });

  test("leave nothing behind on disk", () => {
    const gasDir = createGasProject({ "a.ts": "function a() { return 1 }" });
    generateVirtualFile(gasDir);

    expect(fs.readdirSync(gasDir)).toEqual(["a.ts"]);
  });

  test("are all available", () => {
    expect(analyze(fixturePath("unprintable-types")).members).toEqual(
      expect.arrayContaining([
        "returnsAnonymousClass",
        "returnsLocalClass",
        "returnsLocalInterface",
        "returnsItself",
        "withComputedKey",
        "withGetter",
        "withProperties",
      ]),
    );
  });
});

describe("user-defined types", () => {
  test("resolve when the GAS files are part of the project", () => {
    const result = analyze(fixturePath("user-types"));

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.typeOf("takesInterface")).toBe("(thing: Thing) => Thing");
    expect(result.typeOf("takesAlias")).toBe("(alias: Alias) => Alias");
    expect(result.typeOf("takesEnum")).toBe("(status: Status) => Status");
  });

  test("resolve across files", () => {
    const gasDir = createGasProject({
      "types.ts": "interface Shared { id: number }",
      "use.ts": "function useShared(shared: Shared) { return shared.id }",
    });

    expect(analyze(gasDir).typeOf("useShared")).toBe("(shared: Shared) => number");
  });

  // The README tells users to include their GAS files. This is why: the generated
  // file names these types, and nothing else declares them.
  test.each(["user-types", "type-shapes", "declarations"])(
    "%s do not resolve when the project leaves out the GAS files",
    (name) => {
      const { contents } = generateVirtualFile(fixturePath(name));

      expect(compileVirtualFile(contents).virtualDiagnostics).toContainEqual(
        expect.stringContaining("Cannot find name"),
      );
    },
  );
});

describe("documentation", () => {
  test("is left out for undocumented declarations", () => {
    expect(analyze(fixturePath("jsdoc")).documentationOf("noDocs")).toBe("");
  });

  test("carries over a single line", () => {
    expect(analyze(fixturePath("jsdoc")).documentationOf("oneLine")).toBe("One line");
  });

  test("carries over several lines and tags", () => {
    const docs = analyze(fixturePath("jsdoc")).documentationOf("multiLine");

    expect(docs).toContain("First line\nSecond line");
    expect(docs).toContain("@param value the value");
    expect(docs).toContain("@returns the same value");
  });

  test("carries over code blocks", () => {
    expect(analyze(fixturePath("jsdoc")).documentationOf("withCode")).toContain("const x = withCode()");
  });

  test("carries over for constants", () => {
    expect(analyze(fixturePath("jsdoc")).documentationOf("DOCUMENTED")).toBe("Documents a constant");
  });

  test("containing an escaped end of comment does not break the file", () => {
    const gasDir = createGasProject({
      "a.ts": "/** Ends with *\\/ inside */\nfunction documented() { return 1 }",
    });
    const result = analyze(gasDir);

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.typeOf("documented")).toBe("() => number");
  });
});

describe("names", () => {
  test("declared in two files appear once", () => {
    const { members } = analyze(fixturePath("duplicate-names"));

    expect(members.filter((member) => member === "shared")).toHaveLength(1);
    expect(members).toEqual(expect.arrayContaining(["onlyInA", "onlyInB"]));
  });

  test("may use $ and unicode", () => {
    const gasDir = createGasProject({
      "a.ts": "function $money() { return 1 }\nconst café = 1",
    });
    const result = analyze(gasDir);

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.members).toEqual(expect.arrayContaining(["$money", "café"]));
  });

  test("matching a default mock do not break the file", () => {
    const gasDir = createGasProject({
      "a.ts": "function Logger() { return 1 }",
    });
    const result = analyze(gasDir, {
      consumer: usingGLib("export const logged: number = gLib.Logger()"),
    });

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.consumerDiagnostics).toEqual([]);
  });
});

describe("files with problems", () => {
  test("keep the hints from the valid parts", () => {
    const result = analyze(fixturePath("syntax-error"));

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.typeOf("valid")).toBe("() => number");
  });

  test("with no declarations still give a usable gLib", () => {
    const result = analyze(fixturePath("comment-only"));

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.members).toEqual(expect.arrayContaining(["Logger", "console", "MimeType"]));
  });

  test("in an empty directory still give a usable gLib", () => {
    const result = analyze(createGasProject());

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.members).toEqual(expect.arrayContaining(["Logger", "console", "MimeType"]));
  });

  test("in a directory that does not exist still give a usable gLib, and are logged", () => {
    const missing = path.join(createGasProject(), "missing");
    const { contents, messages } = generateVirtualFile(missing);

    expect(compileVirtualFile(contents).members).toEqual(expect.arrayContaining(["Logger", "console", "MimeType"]));
    expect(messages).toContainEqual(expect.stringContaining("An error occured accessing directory"));
  });
});

describe("compiler options", () => {
  function generateWith(gasDir: string, options: ts.CompilerOptions) {
    return generateVirtualFile(gasDir, {
      ...DEFAULT_COMPILER_OPTIONS,
      ...options,
    }).contents;
  }

  // Under these settings TypeScript treats each file as its own module. GAS files
  // are always global scripts, so they should still be able to see each other.
  const crossFile = {
    "helper.ts": "function helper() { return 1 }",
    "use.ts": "function usesHelper() { return helper() }",
  };

  test("moduleDetection: force does not stop files seeing each other", () => {
    const contents = generateWith(createGasProject(crossFile), {
      moduleDetection: ts.ModuleDetectionKind.Force,
    });

    expect(compileVirtualFile(contents).typeOf("usesHelper")).toBe("() => number");
  });

  test(".gs files are read whatever the project sets", () => {
    const { allowNonTsExtensions: _, ...options } = DEFAULT_COMPILER_OPTIONS;
    const contents = generateVirtualFile(fixturePath("file-types"), options).contents;

    expect(compileVirtualFile(contents).members).toContain("fromGs");
  });

  test(".js files are read when the project does not allow them", () => {
    const contents = generateWith(fixturePath("file-types"), {
      allowJs: false,
    });

    expect(compileVirtualFile(contents).members).toContain("fromJs");
  });

  // tgas-local references the GAS types itself, so they load even when the project leaves them out.
  test("leaving out the GAS types still compiles and keeps the hints", () => {
    const compilerOptions = { ...DEFAULT_COMPILER_OPTIONS, types: ["node"] };
    const { contents } = generateVirtualFile(fixturePath("basic"), compilerOptions);
    const result = compileVirtualFile(contents, { compilerOptions });

    expect(result.virtualDiagnostics).toEqual([]);
    expect(result.typeOf("Logger")).toBe("GoogleAppsScript.Base.Logger");
    expect(result.typeOf("add")).toBe("(a: number, b: number) => number");
  });

  test("strict: false does not stop types being written", () => {
    const contents = generateWith(fixturePath("basic"), { strict: false });

    expect(compileVirtualFile(contents).typeOf("add")).toBe("(a: number, b: number) => number");
  });

  test.each<[string, ts.CompilerOptions]>([
    ["composite", { composite: true, noEmit: false }],
    ["rootDir", { rootDir: "/somewhere/else" }],
    ["outDir", { outDir: "/somewhere/else", noEmit: false }],
    ["noLib", { noLib: true }],
  ])("%s does not stop the file being generated", (_name, options) => {
    expect(generateWith(fixturePath("basic"), options)).toContain("interface GasGlobals");
  });
});

describe("updating", () => {
  test("picks up new, changed and removed declarations", () => {
    const gasDir = createGasProject({
      "a.ts": "function kept() { return 1 }\nfunction removed() { return 1 }",
    });
    const { manager } = generateVirtualFile(gasDir);

    fs.writeFileSync(path.join(gasDir, "a.ts"), `function kept() { return 'changed' }`);
    fs.writeFileSync(path.join(gasDir, "b.ts"), "function added() { return 1 }");
    manager.updateFile();
    const result = compileVirtualFile(manager.getVirtualDTSFileContents(), {
      gasDir,
    });

    expect(result.typeOf("kept")).toBe("() => string");
    expect(result.members).toContain("added");
    expect(result.members).not.toContain("removed");
  });

  test("picks up a deleted file", () => {
    const gasDir = createGasProject({
      "a.ts": "function fromA() {}",
      "b.ts": "function fromB() {}",
    });
    const { manager } = generateVirtualFile(gasDir);

    fs.rmSync(path.join(gasDir, "b.ts"));
    manager.updateFile();

    expect(manager.getVirtualDTSFileContents()).not.toContain("fromB");
  });

  test("changes the version when the file changes, so that the language service notices", () => {
    const gasDir = createGasProject({ "a.ts": "function a() {}" });
    const { manager } = generateVirtualFile(gasDir);
    expect(manager.getVirtualFileVersion()).toBe("1");

    fs.writeFileSync(path.join(gasDir, "a.ts"), "function b() {}");

    expect(manager.updateFile()).toBe(true);
    expect(manager.getVirtualFileVersion()).toBe("2");
  });

  test("keeps the version when nothing that affects the types changed, so nothing is checked again for nothing", () => {
    const gasDir = createGasProject({ "a.ts": "function a() { return 1 }" });
    const { manager } = generateVirtualFile(gasDir);

    fs.writeFileSync(path.join(gasDir, "a.ts"), "function a() {\n  // a comment\n  return 2\n}");

    expect(manager.updateFile()).toBe(false);
    expect(manager.getVirtualFileVersion()).toBe("1");
  });

  test("keeps the snapshot and the contents the same", () => {
    const gasDir = createGasProject({ "a.ts": "function a() {}" });
    const { manager } = generateVirtualFile(gasDir);
    const snapshotText = () => {
      const snapshot = manager.getScriptSnapshot();
      return snapshot.getText(0, snapshot.getLength());
    };

    expect(snapshotText()).toBe(manager.getVirtualDTSFileContents());
    fs.writeFileSync(path.join(gasDir, "a.ts"), "function b() {}");
    manager.updateFile();
    expect(snapshotText()).toBe(manager.getVirtualDTSFileContents());
  });
});

describe("source locations, for navigation", () => {
  /** What getSourceLocation gives for the member named, as the text it points to. */
  function locate(gasDir: string, member: string, { at = "name" }: { at?: "name" | "type" } = {}) {
    const { manager, contents } = generateVirtualFile(gasDir);
    const memberStart = contents.indexOf(`  ${member}: `) + 2;
    const position = at === "name" ? memberStart : contents.indexOf(":", memberStart) + 2;
    const source = manager.getSourceLocation(position);
    if (!source) return undefined;
    const text = fs.readFileSync(source.fileName, "utf-8");
    const slice = ({ start, length }: ts.TextSpan) => text.slice(start, start + length);
    return { file: path.basename(source.fileName), name: slice(source.textSpan), context: slice(source.contextSpan) };
  }

  test.each([
    ["a function", "function add(a: number) { return a }", "add", "function add(a: number) { return a }"],
    ["a const", "const NAME = 'x'", "NAME", "NAME = 'x'"],
    ["a class", "class Thing {}", "Thing", "class Thing {}"],
    ["an enum", "enum Color { Red }", "Color", "enum Color { Red }"],
    ["a destructured var", "var { inner } = { inner: 1 }", "inner", "inner"],
    ["a var inside a block", "if (true) { var nested = 1 }", "nested", "nested = 1"],
  ])("finds %s", (_kind, source, member, context) => {
    const gasDir = createGasProject({ "a.ts": `// leading text\n${source}` });

    expect(locate(gasDir, member)).toEqual({ file: "a.ts", name: member, context });
  });

  test("finds the declaration from anywhere in the member, such as its type", () => {
    const gasDir = createGasProject({ "a.ts": "function add(a: number) { return a }" });

    expect(locate(gasDir, "add", { at: "type" })?.name).toBe("add");
  });

  test("finds the right file and member among several, with documentation between them", () => {
    const gasDir = createGasProject({
      "a.ts": "/** First */\nfunction first() {}",
      "nested/b.ts": "/**\n * Second\n * @param x a number\n */\nfunction second(x: number) {}",
    });

    expect(locate(gasDir, "first")).toMatchObject({ file: "a.ts", name: "first" });
    expect(locate(gasDir, "second")).toMatchObject({ file: "b.ts", name: "second" });
  });

  test("finds the last file's declaration of a function declared in several, which is the one GAS keeps", () => {
    const gasDir = createGasProject({
      "a.ts": "function twice() { return 1 }",
      "b.ts": "function twice() { return 'b' }",
    });

    expect(locate(gasDir, "twice")).toMatchObject({ file: "b.ts", context: "function twice() { return 'b' }" });
  });

  test("finds nothing outside GasGlobals", () => {
    const { manager, contents } = generateVirtualFile(createGasProject({ "a.ts": "function a() {}" }));

    expect(manager.getSourceLocation(contents.indexOf("gasRequire"))).toBeUndefined();
    expect(manager.getSourceLocation(contents.indexOf("Logger:"))).toBeUndefined();
  });

  test("follows edits in the editor that haven't been saved", () => {
    const gasDir = createGasProject({ "a.ts": "function a() {}" });
    const file = path.join(gasDir, "a.ts");
    const open = new Map<string, ts.IScriptSnapshot>();
    const { manager, contents } = generateVirtualFile(gasDir, undefined, (fileName) => open.get(fileName));
    const memberPosition = contents.indexOf("  a: ") + 2;

    open.set(file, ts.ScriptSnapshot.fromString("// unsaved\nfunction a() {}"));
    expect(manager.getSourceLocation(memberPosition)?.textSpan.start).toBe("// unsaved\nfunction ".length);

    open.delete(file);
    expect(manager.getSourceLocation(memberPosition)?.textSpan.start).toBe("function ".length);
  });

  test("finds nothing for a declaration removed in the editor", () => {
    const gasDir = createGasProject({ "a.ts": "function a() {}" });
    const open = new Map<string, ts.IScriptSnapshot>();
    const { manager, contents } = generateVirtualFile(gasDir, undefined, (fileName) => open.get(fileName));

    open.set(path.join(gasDir, "a.ts"), ts.ScriptSnapshot.fromString("function renamed() {}"));

    expect(manager.getSourceLocation(contents.indexOf("  a: ") + 2)).toBeUndefined();
  });

  test("follows changes to the GAS files", () => {
    const gasDir = createGasProject({ "a.ts": "function a() {}" });
    const { manager } = generateVirtualFile(gasDir);
    fs.writeFileSync(path.join(gasDir, "a.ts"), "// moved down\n\nfunction a() {}");
    manager.updateFile();
    const contents = manager.getVirtualDTSFileContents();

    expect(manager.getSourceLocation(contents.indexOf("  a: ") + 2)?.textSpan.start).toBe(
      "// moved down\n\nfunction ".length,
    );
  });
});

describe("finding globals in GAS files", () => {
  const files = {
    "a.ts": "function add(a: number) { return a }",
    "b.ts": "function useAdd() { return add(1) }\nfunction shadow() { const add = 1; return add }",
  };
  function setup() {
    const gasDir = createGasProject(files);
    const { manager } = generateVirtualFile(gasDir);
    const at = (file: string, text: string) =>
      [path.join(gasDir, file), files[file as keyof typeof files].indexOf(text)] as const;
    return { gasDir, manager, at };
  }

  test.each([
    ["its declaration", "a.ts", "add(a"],
    ["a use in another file", "b.ts", "add(1)"],
  ])("knows the global from %s", (_name, file, text) => {
    const { manager, at } = setup();

    expect(manager.getGlobalNameAt(...at(file, text))).toBe("add");
  });

  test("doesn't take a local variable for the global with the same name", () => {
    const { manager, at } = setup();

    expect(manager.getGlobalNameAt(...at("b.ts", "add = 1"))).toBeUndefined();
  });

  test("knows nothing about a file outside the GAS directory", () => {
    const { manager } = setup();

    expect(manager.getGlobalNameAt(path.join(createGasProject({ "c.ts": "add" }), "c.ts"), 0)).toBeUndefined();
  });

  test("finds the uses of a global in every GAS file, and nowhere else", () => {
    const { gasDir, manager } = setup();

    const references = manager.findReferences("add").flatMap((symbol) => symbol.references);

    expect(references.map((reference) => path.relative(gasDir, reference.fileName)).sort()).toEqual(["a.ts", "b.ts"]);
  });

  test("gives the member's position in the virtual file, which leads back to the name", () => {
    const { manager } = setup();

    expect(manager.getMemberName(manager.getMemberPosition("add")!)).toBe("add");
    expect(manager.getMemberPosition("missing")).toBeUndefined();
  });
});

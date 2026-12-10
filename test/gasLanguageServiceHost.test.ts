import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript/lib/tsserverlibrary";
import { describe, expect, test } from "vitest";
import { GasLanguageServiceHost } from "../src/gasLanguageServiceHost";
import { createGasProject } from "./helpers/gasProject";
import { DEFAULT_COMPILER_OPTIONS } from "./helpers/virtualFile";

function setup(files: Record<string, string> = { "a.ts": "function a() {}" }) {
  const dir = createGasProject(files);
  const open = new Map<string, ts.IScriptSnapshot>();
  const host = new GasLanguageServiceHost(ts, DEFAULT_COMPILER_OPTIONS, (fileName) => open.get(fileName));
  const file = path.join(dir, "a.ts");
  const text = (fileName = file) => {
    const snapshot = host.getScriptSnapshot(fileName);
    return snapshot?.getText(0, snapshot.getLength());
  };
  return { dir, host, open, file, text };
}

describe("files on disk", () => {
  test("are read", () => {
    const { text } = setup();

    expect(text()).toBe("function a() {}");
  });

  test("keep their version until invalidated, so a change waits for the watcher", () => {
    const { host, file, text } = setup();
    const version = host.getScriptVersion(file);

    fs.writeFileSync(file, "function changed() {}");

    expect(host.getScriptVersion(file)).toBe(version);
    expect(text()).toBe("function a() {}");
  });

  test("get a new version after a change and an invalidation", () => {
    const { host, file, text } = setup();
    const version = host.getScriptVersion(file);

    fs.writeFileSync(file, "function changed() {}");
    host.invalidateDiskFiles();

    expect(host.getScriptVersion(file)).not.toBe(version);
    expect(text()).toBe("function changed() {}");
  });

  test("keep their version after an invalidation if they didn't change, so they aren't parsed again", () => {
    const { host, file } = setup();
    const version = host.getScriptVersion(file);
    const snapshot = host.getScriptSnapshot(file);

    host.invalidateDiskFiles();

    expect(host.getScriptVersion(file)).toBe(version);
    expect(host.getScriptSnapshot(file)).toBe(snapshot);
  });

  test("that are deleted have no snapshot, and one that doesn't exist yet appears once created", () => {
    const { host, file, dir, text } = setup();
    const later = path.join(dir, "later.ts");
    expect(text(later)).toBeUndefined();

    fs.rmSync(file);
    fs.writeFileSync(later, "function later() {}");
    host.invalidateDiskFiles();

    expect(text()).toBeUndefined();
    expect(text(later)).toBe("function later() {}");
  });
});

describe("files open in the editor", () => {
  test("use the editor's text, with a new version, over what is saved", () => {
    const { host, open, file, text } = setup();
    const diskVersion = host.getScriptVersion(file);

    open.set(file, ts.ScriptSnapshot.fromString("function unsaved() {}"));

    expect(text()).toBe("function unsaved() {}");
    expect(host.getScriptVersion(file)).not.toBe(diskVersion);
    expect(host.readFile(file)).toBe("function unsaved() {}");
  });

  test("keep their version while the editor gives the same snapshot, and change it when it gives a new one", () => {
    const { host, open, file } = setup();
    open.set(file, ts.ScriptSnapshot.fromString("function first() {}"));
    const version = host.getScriptVersion(file);
    expect(host.getScriptVersion(file)).toBe(version);

    open.set(file, ts.ScriptSnapshot.fromString("function second() {}"));

    expect(host.getScriptVersion(file)).not.toBe(version);
  });

  test("go back to what is saved when closed, with a new version", () => {
    const { host, open, file, text } = setup();
    open.set(file, ts.ScriptSnapshot.fromString("function unsaved() {}"));
    const openVersion = host.getScriptVersion(file);

    open.delete(file);

    expect(text()).toBe("function a() {}");
    expect(host.getScriptVersion(file)).not.toBe(openVersion);
  });

  test("exist even before they are saved", () => {
    const { host, open, dir } = setup();
    const unsaved = path.join(dir, "unsaved.ts");

    open.set(unsaved, ts.ScriptSnapshot.fromString(""));

    expect(host.fileExists(unsaved)).toBe(true);
  });
});

test("a language service over it sees the editor's text", () => {
  const { host, open, file } = setup();
  host.setRootFileNames([file]);
  const languageService = host.createLanguageService();
  expect(languageService.getProgram()!.getSourceFile(file)!.text).toBe("function a() {}");

  open.set(file, ts.ScriptSnapshot.fromString("function unsaved() {}"));

  expect(languageService.getProgram()!.getSourceFile(file)!.text).toBe("function unsaved() {}");
  languageService.dispose();
});

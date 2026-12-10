import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

export const REPO_ROOT = path.resolve(__dirname, "../..");
const FIXTURES_DIR = path.join(REPO_ROOT, "test/fixtures");

/** The absolute path of a directory in test/fixtures. */
export function fixturePath(name: string): string {
  const dir = path.join(FIXTURES_DIR, name);
  if (!fs.existsSync(dir)) {
    throw new Error(`No such fixture: ${name}`);
  }
  return dir;
}

/** The names of all the directories in test/fixtures. */
export function listFixtures(): string[] {
  return fs
    .readdirSync(FIXTURES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/**
 * Writes files to a temporary directory, which is removed when the test ends.
 * @param files File contents, keyed by path relative to the directory.
 * @returns The absolute path of the directory.
 */
export function createGasProject(files: Record<string, string> = {}): string {
  const dir = createTempDir();
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));

  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(dir, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  return dir;
}

/** A new temporary directory, which is left for the caller to remove. */
export function createTempDir(): string {
  // realpath because the plugin compares paths that TypeScript has resolved.
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tgas-plugin-test-")));
}

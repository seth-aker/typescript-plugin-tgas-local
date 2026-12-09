import { describe, expect, test } from "vitest";
import { fixturePath, listFixtures } from "./helpers/gasProject";
import { compileGasFiles } from "./helpers/virtualFile";

// Only these fixtures should have errors of their own. An error in any other fixture
// would make tests using it fail for the wrong reason.
const EXPECTED_ERRORS: Record<string, RegExp[]> = {
  "duplicate-names": [/a\.ts:1: Duplicate function implementation/, /b\.ts:1: Duplicate function implementation/],
  "syntax-error": [/broken\.ts:4:/],
};

describe("fixtures", () => {
  test("include every fixture that is expected to have errors", () => {
    expect(listFixtures()).toEqual(expect.arrayContaining(Object.keys(EXPECTED_ERRORS)));
  });

  test.each(listFixtures())("%s has only the errors it is meant to have", (name) => {
    const { diagnostics } = compileGasFiles(fixturePath(name));
    const expected = EXPECTED_ERRORS[name];

    if (!expected) {
      expect(diagnostics).toEqual([]);
      return;
    }
    for (const pattern of expected) {
      expect(diagnostics).toContainEqual(expect.stringMatching(pattern));
    }
  });

  test.each(listFixtures())("%s is global scripts, like real GAS code", (name) => {
    expect(compileGasFiles(fixturePath(name)).isScript).toBe(true);
  });
});

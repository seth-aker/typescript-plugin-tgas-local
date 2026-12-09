import { describe, expect, test } from "vitest";
import { fixturePath } from "./helpers/gasProject";
import { type CompileResult, compileVirtualFile, generateVirtualFile } from "./helpers/virtualFile";

const gasDir = fixturePath("basic");
const contents = generateVirtualFile(gasDir).contents;

function compileWithMocks(mocks: string, before = ""): CompileResult {
  const consumer = `import { gasRequire, type IGlobalMocksObject } from 'tgas-local'
import { vi } from 'vitest'
${before}
export const gLib = gasRequire('./gas_files', ${mocks})
`;
  return compileVirtualFile(contents, { gasDir, consumer });
}

describe("mocks that match the real services are accepted", () => {
  test.each([
    ["a mocked function", `{ UrlFetchApp: { fetch: vi.fn() } }`],
    ["several functions", `{ UrlFetchApp: { fetch: vi.fn(), fetchAll: vi.fn() } }`],
    ["several services", `{ UrlFetchApp: { fetch: vi.fn() }, SpreadsheetApp: { getUi: vi.fn() } }`],
    ["a service with nothing mocked", `{ UrlFetchApp: {} }`],
    ["a typed vi.fn()", `{ UrlFetchApp: { fetch: vi.fn(() => ({ getContentText: () => 'x' })) } }`],
    [
      "a plain function returning part of the real object",
      `{ UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200 }) } }`,
    ],
    [
      "returned objects nested several levels",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getActiveSheet: () => ({ getName: () => 'x' }) }) } }`,
    ],
    [
      "a function that returns a bare object type",
      `{ UrlFetchApp: { fetch: () => ({ getAllHeaders: () => ({ anyHeader: 'x' }) }) } }`,
    ],
    ["a function that returns a primitive", `{ Session: { getScriptTimeZone: () => 'UTC' } }`],
    [
      "a function that returns an array",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheets: () => [{ getName: () => 'x' }] }) } }`,
    ],
    [
      "a function that may return null",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => ({ getName: () => 'x' }) }) } }`,
    ],
    ["values on an enum-like service", `{ MimeType: { PDF: 'application/pdf' } }`],
    ["console", `{ console: { log: vi.fn() } }`],
    ["a default mock being replaced", `{ Logger: { log: vi.fn() } }`],
    ["a service that accepts anything", `{ UiApp: { anything: 1 } }`],
    ["a function ignoring its parameters", `{ UrlFetchApp: { fetch: () => ({}) } }`],
    ["a function declaring its parameters", `{ UrlFetchApp: { fetch: (url: string) => ({}) } }`],
    ["a function returning a value where the service returns void", `{ Logger: { clear: () => 1 } }`],
    ["undefined for an optional service", `{ UrlFetchApp: undefined }`],
    ["undefined for an optional function", `{ UrlFetchApp: { fetch: undefined } }`],
  ])("%s", (_name, mocks) => {
    expect(compileWithMocks(mocks).consumerDiagnostics).toEqual([]);
  });

  test("from a variable using satisfies", () => {
    const before = `const mocks = { UrlFetchApp: { fetch: vi.fn() } } satisfies IGlobalMocksObject`;

    expect(compileWithMocks("mocks", before).consumerDiagnostics).toEqual([]);
  });

  test("from a variable with no annotation", () => {
    const before = `const mocks = { UrlFetchApp: { fetch: vi.fn() } }`;

    expect(compileWithMocks("mocks", before).consumerDiagnostics).toEqual([]);
  });

  test("from a variable annotated as IGlobalMocksObject", () => {
    const before = `const mocks: IGlobalMocksObject = { UrlFetchApp: { fetch: vi.fn() } }`;

    expect(compileWithMocks("mocks", before).consumerDiagnostics).toEqual([]);
  });
});

describe("mocks with properties the real services do not have are rejected", () => {
  test.each([
    ["a misspelled function alone", `{ UrlFetchApp: { fetchh: vi.fn() } }`, "fetchh"],
    ["a misspelled function next to a valid one", `{ UrlFetchApp: { fetch: vi.fn(), fetchh: vi.fn() } }`, "fetchh"],
    ["a function from a different service", `{ UrlFetchApp: { getUi: vi.fn() } }`, "getUi"],
    ["a misspelled service alone", `{ UrlFetchAp: {} }`, "UrlFetchAp"],
    ["a misspelled service next to a valid one", `{ UrlFetchApp: {}, SpreadsheetAp: {} }`, "SpreadsheetAp"],
    [
      "a misspelled method on a returned object",
      `{ UrlFetchApp: { fetch: () => ({ getContentTxt: () => 'x' }) } }`,
      "getContentTxt",
    ],
    [
      "a misspelled method next to a valid one on a returned object",
      `{ UrlFetchApp: { fetch: () => ({ getContentText: () => 'x', getContentTxt: () => 'x' }) } }`,
      "getContentTxt",
    ],
    [
      "a misspelled method several levels down",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getActiveSheet: () => ({ getName: () => 'x', getNam: () => 'x' }) }) } }`,
      "getNam",
    ],
    [
      "a misspelled method on an array of returned objects",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheets: () => [{ getName: () => 'x', getNam: () => 'x' }] }) } }`,
      "getNam",
    ],
    [
      "a misspelled method on a returned object that may be null",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => ({ getName: () => 'x', getNam: () => 'x' }) }) } }`,
      "getNam",
    ],
    [
      "a typed vi.fn() returning something invalid",
      `{ UrlFetchApp: { fetch: vi.fn(() => ({ getContentText: () => 'x', getContentTxt: () => 'x' })) } }`,
      "getContentTxt",
    ],
    ["a misspelled value on an enum-like service", `{ MimeType: { PDF: 'application/pdf', PDFF: 'x' } }`, "PDFF"],
  ])("%s", (_name, mocks, invalidKey) => {
    const { consumerDiagnostics } = compileWithMocks(mocks);

    expect(consumerDiagnostics).toHaveLength(1);
    expect(consumerDiagnostics[0]).toContain(invalidKey);
  });

  test("from a variable with no annotation", () => {
    const before = `const mocks = { UrlFetchApp: { fetch: vi.fn(), fetchh: vi.fn() } }`;
    const { consumerDiagnostics } = compileWithMocks("mocks", before);

    expect(consumerDiagnostics).toHaveLength(1);
    expect(consumerDiagnostics[0]).toContain("fetchh");
  });

  test.each([
    ["a function returning the wrong type", `{ UrlFetchApp: { fetch: () => 'not a response' } }`],
    ["a function with an incompatible parameter", `{ UrlFetchApp: { fetch: (url: number) => ({}) } }`],
    ["a value where the service has a function", `{ UrlFetchApp: { fetch: 'not a function' } }`],
    ["a function where the service has a value", `{ MimeType: { PDF: () => 'x' } }`],
    [
      "a returned value of the wrong type",
      `{ UrlFetchApp: { fetch: () => ({ getResponseCode: () => 'not a number' }) } }`,
    ],
    [
      "an object where the service returns an array",
      `{ SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheets: () => ({}) }) } }`,
    ],
  ])("values of the wrong type are rejected: %s", (_name, mocks) => {
    expect(compileWithMocks(mocks).consumerDiagnostics).toHaveLength(1);
  });

  test("a custom global can be allowed by adding it to IGlobalMocksObject", () => {
    const before = `declare module 'tgas-local' {
  interface IGlobalMocksObject {
    OAuth2?: { createService: (name: string) => unknown }
  }
}`;
    const result = compileWithMocks(`{ OAuth2: { createService: vi.fn() } }`, before);

    expect(result.consumerDiagnostics).toEqual([]);
    expect(result.members).toContain("OAuth2");
  });
});

describe("the return type", () => {
  test("is still based on the mocks that were passed", () => {
    const result = compileWithMocks(`{ UrlFetchApp: { fetch: vi.fn() } }`);

    expect(result.members).toContain("UrlFetchApp");
    expect(result.members).not.toContain("SpreadsheetApp");
  });

  test("keeps the type of the mock itself, so that its mock methods can be used", () => {
    const consumer = `import { gasRequire } from 'tgas-local'
import { vi } from 'vitest'
export const gLib = gasRequire('./gas_files', { UrlFetchApp: { fetch: vi.fn() } })
gLib.UrlFetchApp.fetch.mockReturnValue({})
gLib.UrlFetchApp.fetch.mock.calls
`;
    expect(compileVirtualFile(contents, { gasDir, consumer }).consumerDiagnostics).toEqual([]);
  });

  test("still works with no mocks", () => {
    const consumer = `import { gasRequire } from 'tgas-local'
export const gLib = gasRequire('./gas_files')
export const withOptions = gasRequire('./gas_files', undefined, { fileOrder: 'filesystem' })
`;
    const result = compileVirtualFile(contents, { gasDir, consumer });

    expect(result.consumerDiagnostics).toEqual([]);
    expect(result.members).toContain("add");
  });
});

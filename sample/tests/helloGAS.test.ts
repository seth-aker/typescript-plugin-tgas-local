import { gasRequire } from "tgas-local";
import { expect, test, vi } from "vitest";

const gLib = gasRequire("./gas_files", {
  UrlFetchApp: { fetch: vi.fn() },
  SpreadsheetApp: { getUi: vi.fn() },
});
test("Testing plugin typeing", () => {
  expect(gLib.helloGas2(gLib.HELLO_WORLD)).toEqual(["HELLO WORLD"]);
  expect(gLib.helloGas2(gLib.helloWorld())).toEqual(["Hello Plugin"]);
  expect(gLib.helloGas2("hello")).toEqual(["hello"]);
});
test("Mocks passed to gasRequire are available", () => {
  expect(gLib.breadCrumb()).toBe(1);
  expect(gLib.UrlFetchApp.fetch).toHaveBeenCalledWith("hello");
});
test("Default mocks are always available", () => {
  expect(gLib.MimeType.PDF).toBe("application/pdf");
});

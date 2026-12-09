import type * as ts from "typescript/lib/tsserverlibrary";
import { describe, expect, test, vi } from "vitest";
import { Logger } from "../src/logger";

function setUp() {
  const original = {
    close: vi.fn(),
    hasLevel: vi.fn(() => true),
    loggingEnabled: vi.fn(() => false),
    perftrc: vi.fn(),
    info: vi.fn(),
    startGroup: vi.fn(),
    endGroup: vi.fn(),
    msg: vi.fn(),
    getLogFileName: vi.fn(() => "file.log"),
  };
  return { original, logger: new Logger(original as unknown as ts.server.Logger) };
}

describe("Logger", () => {
  test("marks its messages as coming from the plugin", () => {
    const { logger, original } = setUp();

    logger.info("hello");
    logger.msg("there", "Err" as ts.server.Msg);

    expect(original.info).toHaveBeenCalledWith("[TGAS-LOCAL-PLUGIN] hello");
    expect(original.msg).toHaveBeenCalledWith("[TGAS-LOCAL-PLUGIN] there", "Err");
  });

  test("passes everything else through", () => {
    const { logger, original } = setUp();

    expect(logger.hasLevel(1 as ts.server.LogLevel)).toBe(true);
    expect(logger.loggingEnabled()).toBe(false);
    expect(logger.getLogFileName()).toBe("file.log");
    logger.perftrc("timing");
    logger.startGroup();
    logger.endGroup();
    logger.close();

    expect(original.hasLevel).toHaveBeenCalledWith(1);
    expect(original.perftrc).toHaveBeenCalledWith("timing");
    expect(original.startGroup).toHaveBeenCalled();
    expect(original.endGroup).toHaveBeenCalled();
    expect(original.close).toHaveBeenCalled();
  });
});

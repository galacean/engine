import { expect, it, vi } from "vitest";

it("mutes all log levels until logging is enabled again", async ({ onTestFinished }) => {
  // Logger binds the console methods when its module loads.
  const levels = ["debug", "info", "warn", "error"] as const;
  const output = levels.map((level) => {
    const spy = vi.spyOn(console, level === "debug" ? "log" : level).mockImplementation(() => {});
    onTestFinished(() => spy.mockRestore());
    return spy;
  });
  const { Logger } = await import("@galacean/engine-core");
  onTestFinished(() => Logger.disable());
  for (const spy of output) spy.mockClear();

  Logger.enable();
  Logger.disable();
  expect(Logger.isEnabled).toBe(false);
  for (const level of levels) Logger[level]("muted");
  for (const spy of output) expect(spy).not.toHaveBeenCalled();

  Logger.enable();
  expect(Logger.isEnabled).toBe(true);
  for (const level of levels) Logger[level]("visible", level);
  for (const [i, spy] of output.entries()) {
    expect(spy).toHaveBeenCalledExactlyOnceWith("visible", levels[i]);
  }
});

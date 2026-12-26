import { expect, it, vi } from "vitest";

it("mutes all log levels until logging is enabled again", async () => {
  // Logger binds the console methods when its module loads.
  const levels = ["debug", "info", "warn", "error"] as const;
  const output = levels.map((level) =>
    vi.spyOn(console, level === "debug" ? "log" : level).mockImplementation(() => {})
  );
  const { Logger } = await import("@galacean/engine-core");

  try {
    Logger.enable();
    Logger.disable();
    expect(Logger.isEnabled).toBe(false);
    for (const level of levels) Logger[level]("muted");

    Logger.enable();
    expect(Logger.isEnabled).toBe(true);
    for (const level of levels) Logger[level]("visible", level);

    for (const [i, spy] of output.entries()) {
      expect(spy).not.toHaveBeenCalledWith("muted");
      expect(spy).toHaveBeenCalledWith("visible", levels[i]);
    }
  } finally {
    Logger.disable();
    vi.restoreAllMocks();
  }
});

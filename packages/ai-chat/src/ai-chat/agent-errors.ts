import type { AgentTaskFailure } from "./agent-types";

const taskFailures = new WeakMap<Error, AgentTaskFailure>();

export class AgentCancelledError extends Error {
  constructor() {
    super("Agent task cancelled");
    this.name = "AgentCancelledError";
  }
}

export function setAgentTaskFailure(error: Error, failure: AgentTaskFailure): void {
  taskFailures.set(error, failure);
}

export function getAgentTaskFailure(value: unknown): AgentTaskFailure | undefined {
  if (!(value instanceof Error)) return undefined;
  const failure = taskFailures.get(value);
  return failure ? structuredClone(failure) : undefined;
}

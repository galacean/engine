import { runtimeScriptExternals } from "./runtime-script-host";
import { UnavailableProjectScript } from "./runtime-unavailable-script";
import * as Engine from "@galacean/engine";
import type { RuntimeProjectSession } from "../../project/runtime-project-session.ts";

const unavailableClasses = new WeakMap<RuntimeProjectSession, Map<string, typeof UnavailableProjectScript>>();

/** Publish healthy classes and explicitly unavailable carriers independently. */
export async function installRuntimeProjectScripts(
  project: RuntimeProjectSession,
  signal?: AbortSignal
): Promise<string[]> {
  const failures = new Map<string, string>();
  const failed = (path: string, error: unknown) => failures.set(path, `Script ${path} unavailable: ${String(error)}`);
  const classes = await project.scriptClasses(runtimeScriptExternals, signal, failed);
  signal?.throwIfAborted();
  // Use only roots from the evaluated graph, even if a newer commit replaced the Scene.
  const entries = new Set([...classes.keys(), ...failures.keys()]);
  const changed = new Set<string>();
  for (const path of entries) {
    const value = classes.get(path);
    if (!failures.has(path) && (typeof value !== "function" || !(value.prototype instanceof Engine.Script))) {
      failed(path, "must default-export a Script subclass");
    }
    if (!failures.has(path) && value !== Engine.Loader.getClass(path)) changed.add(path);
  }
  project.installScriptClasses(
    failures,
    () => {
      const carriers = unavailableClasses.get(project) ?? new Map<string, typeof UnavailableProjectScript>();
      unavailableClasses.set(project, carriers);
      for (const path of entries) {
        if (failures.has(path)) {
          if (!carriers.has(path)) carriers.set(path, class extends UnavailableProjectScript {});
          Engine.Loader.registerClass(path, carriers.get(path)!);
        } else {
          Engine.Loader.registerClass(path, classes.get(path) as typeof Engine.Script);
          carriers.delete(path);
        }
      }
      for (const path of carriers.keys()) if (!entries.has(path)) carriers.delete(path);
    },
    changed
  );
  return [...failures.values()];
}

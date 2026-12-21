import type {
  SeedWorldEngineChange, SeedWorldEngineEdit, SeedWorldEnginePort,
  SeedWorldEnvironmentUpdateInput, SeedWorldLiveState, SeedWorldRef,
  SeedWorldEditorSettings, SeedWorldTeleportInput
} from "@galacean/engine-world-planning/agent-adapter/ports/SeedWorldEnginePort";
import { applyEnvironmentChange, captureEnvironmentChange, environmentChangeInput,
  type SeedWorldEnvironmentChange } from "@galacean/engine-world-planning/agent-adapter/SeedWorldEnvironmentChange";
import { toAgentValue } from "@galacean/engine-ai-chat/ai-chat/agent-values";

const ENVIRONMENT_MERGE_OPTION_KEYS = new Set(["transitionDuration", "waitForIbl", "fromTimeHours"]);
const ENVIRONMENT_MERGE_GROUP_KEYS = new Set(["weatherChannels", "atmosphere"]);

function hasDefinedSubkeyOverlap(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined
): boolean {
  if (!left || !right) return false;
  for (const key of Object.keys(right)) {
    if (right[key] !== undefined && left[key] !== undefined) return true;
  }
  return false;
}

function areOrthogonalEnvironmentInputs(
  merged: SeedWorldEnvironmentUpdateInput,
  next: SeedWorldEnvironmentUpdateInput
): boolean {
  const left = merged as unknown as Record<string, unknown>;
  const right = next as unknown as Record<string, unknown>;
  for (const key of Object.keys(right)) {
    if (ENVIRONMENT_MERGE_OPTION_KEYS.has(key) || right[key] === undefined) continue;
    if (ENVIRONMENT_MERGE_GROUP_KEYS.has(key)) {
      if (
        hasDefinedSubkeyOverlap(
          left[key] as Record<string, unknown> | undefined,
          right[key] as Record<string, unknown> | undefined
        )
      ) {
        return false;
      }
      continue;
    }
    if (left[key] !== undefined) return false;
  }
  return true;
}

export interface SeedWorldDraftProjection {
  environment(state: SeedWorldLiveState, input: SeedWorldEnvironmentUpdateInput): {
    state: SeedWorldLiveState;
    forward: SeedWorldEnvironmentUpdateInput;
    previous: Partial<SeedWorldEnvironmentUpdateInput>;
  };
  teleport(
    input: SeedWorldTeleportInput,
    camera: SeedWorldLiveState["camera"],
    navigationSurfaceHeight?: number
  ): {
    mode?: SeedWorldLiveState["camera"]["mode"];
    orbitTarget?: SeedWorldLiveState["camera"]["orbitTarget"];
    cameraPosition: readonly [number, number, number];
    cameraForward?: readonly [number, number, number];
    navigation?: SeedWorldLiveState["camera"]["navigation"];
    [key: string]: unknown;
  };
  restoreCamera(camera: SeedWorldLiveState["camera"]): void;
  validateMount(): void;
}

/** Editor requests are data until their owner commits; animation/gameplay follows publication. */
export function createSeedWorldEngineDraft(
  base: SeedWorldEnginePort,
  projection: SeedWorldDraftProjection,
  executionId: string,
  initialSettings: SeedWorldEditorSettings = {}
): SeedWorldEngineEdit {
  const initial = base.readWorldState();
  if (!initial) throw new Error("Seed World is not ready for editing");
  let state = structuredClone(initial);
  let settings = structuredClone(initialSettings);
  if (settings.environment) state = projection.environment(state, { ...settings.environment, timeHours: undefined, fromTimeHours: undefined, waitForIbl: false }).state;
  let phase: "open" | "sealed" | "discarded" = "open";
  const changes: SeedWorldEngineChange[] = [];
  let navigationGround: ((x: number, z: number) => number) | undefined;
  const acceptEnvironmentChange = (change: SeedWorldEnvironmentChange, projected: SeedWorldLiveState) => {
    const environment = applyEnvironmentChange(settings.environment, change);
    if (environment === undefined) delete settings.environment;
    else settings.environment = environment;
    state = projected;
    changes.push(change);
  };
  const check = (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (phase !== "open") throw new Error("Seed World edit is closed");
  };
  const unsupported = () => {
    check();
    throw new Error("NOT_SUPPORTED: Legacy resource CRUD is not mapped to this host's editing document; no changes were made.");
  };
  const overrides: Partial<SeedWorldEnginePort> = {
    readWorldState: () => { check(); return structuredClone(state); },
    readWaterColor: ref => { check(); return base.readWaterColor?.(ref); },
    updateEnvironment: (input, signal) => {
      check(signal);
      const next = projection.environment(state, input);
      acceptEnvironmentChange(captureEnvironmentChange(settings.environment, next.forward), next.state);
      return { requested: toAgentValue({ ...input, appliedTo: "draft" }), state: structuredClone(state) };
    },
    teleport: input => {
      check();
      const ground = navigationGround?.(input.x, input.z);
      if (ground !== undefined && !Number.isFinite(ground)) throw new Error("Draft navigation surface is unavailable");
      const projected = projection.teleport(input, state.camera, ground);
      const cameraForward = projected.cameraForward ?? state.camera.forward;
      changes.push({ kind: "command", forward: { kind: "teleport", input: { ...input } } });
      state = { ...state, camera: { ...state.camera, position: projected.cameraPosition,
        forward: cameraForward,
        ...(projected.mode === "orbit" && projected.orbitTarget ? { orbitTarget: projected.orbitTarget } : {}),
        ...(projected.navigation ? { navigation: projected.navigation } : {}) } };
      settings.camera = structuredClone(state.camera);
      return { ...projected, cameraForward, appliedTo: "draft" };
    },
    commandMount: (input, signal) => {
      check(signal); projection.validateMount();
      changes.push({ kind: "command", forward: { kind: "mount", input: { ...input } } });
      settings.mount = { ...input };
      // The receipt identifies the queued intent, not completed gameplay.
      return { status: "accepted", intent: input.intent, commandId: `${executionId}:mount:${changes.length}` };
    },
    mutateWorldResource: unsupported,
    mutateWorldResources: unsupported,
  };
  const port = new Proxy(base, {
    get(target, property) {
      const override = Reflect.get(overrides, property);
      if (override !== undefined) return override;
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => { check(); return value.apply(target, args); };
    }
  });
  return {
    port, changes,
    setNavigationGround(sample) { check(); navigationGround = sample; },
    get settings() { return structuredClone(settings); },
    restoreSettings: async (saved, signal, force = false) => {
      check(signal);
      if (saved.environment) {
        const patch: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(saved.environment)) {
          if (["transitionDuration", "waitForIbl", "fromTimeHours"].includes(key)) continue;
          const previous = (settings.environment as unknown as Record<string, unknown> | undefined)?.[key];
          if (key === "weatherChannels" || key === "atmosphere") {
            const changed = Object.fromEntries(Object.entries(value as object).filter(([field, next]) =>
              force || JSON.stringify(next) !== JSON.stringify((previous as Record<string, unknown> | undefined)?.[field])));
            if (Object.keys(changed).length) patch[key] = changed;
          } else if (force || JSON.stringify(value) !== JSON.stringify(previous)) patch[key] = value;
        }
        if (patch.season !== undefined) patch.weatherChannels = saved.environment.weatherChannels;
        if (Object.keys(patch).length) await port.updateEnvironment({ ...patch, transitionDuration: 0, waitForIbl: false }, signal);
      }
      if (saved.camera && (force || JSON.stringify(saved.camera) !== JSON.stringify(settings.camera))) {
        changes.push({ kind: "command", forward: { kind: "camera", camera: structuredClone(saved.camera) } });
        state = { ...state, camera: structuredClone(saved.camera) };
      }
      if (saved.mount && (force || JSON.stringify(saved.mount) !== JSON.stringify(settings.mount))) await port.commandMount!(saved.mount, signal);
      check(signal);
      settings = structuredClone(saved);
    },
    prepare: signal => { check(signal); if (!base.readWorldState()) throw new Error("Seed World is no longer available"); },
    seal: () => { check(); phase = "sealed"; },
    discard: () => { phase = "discarded"; },
    activate: async signal => {
      if (phase !== "sealed") throw new Error("Cannot activate an uncommitted editor request");
      const errors: Error[] = [];
      for (let i = 0; i < changes.length; i++) {
        signal.throwIfAborted();
        try {
          const change = changes[i]!;
          if (change.kind === "environment") {
            let merged = environmentChangeInput(change);
            while (i + 1 < changes.length && changes[i + 1]!.kind === "environment") {
              const next = environmentChangeInput(changes[i + 1] as SeedWorldEnvironmentChange);
              if (!areOrthogonalEnvironmentInputs(merged, next)) break;
              i++;
              const instantReset = next.transitionDuration === 0 && next.waitForIbl === false;
              const prevFrom = merged.fromTimeHours;
              const nextDuration = instantReset
                ? 0
                : next.transitionDuration !== undefined && merged.transitionDuration !== undefined
                  ? Math.max(merged.transitionDuration, next.transitionDuration)
                  : (next.transitionDuration ?? merged.transitionDuration);
              const nextWaitForIbl = instantReset
                ? false
                : next.waitForIbl !== undefined || merged.waitForIbl !== undefined
                  ? Boolean(merged.waitForIbl || next.waitForIbl)
                  : undefined;
              merged = {
                ...merged,
                ...next,
                ...(merged.weatherChannels || next.weatherChannels
                  ? { weatherChannels: { ...merged.weatherChannels, ...next.weatherChannels } }
                  : {}),
                ...(merged.atmosphere || next.atmosphere
                  ? { atmosphere: { ...merged.atmosphere, ...next.atmosphere } }
                  : {}),
                ...(prevFrom !== undefined
                  ? { fromTimeHours: prevFrom }
                  : next.fromTimeHours !== undefined
                    ? { fromTimeHours: next.fromTimeHours }
                    : {}),
                ...(nextDuration !== undefined ? { transitionDuration: nextDuration } : {}),
                ...(nextWaitForIbl !== undefined ? { waitForIbl: nextWaitForIbl } : {})
              };
            }
            await base.updateEnvironment(merged, signal);
            continue;
          }
          const command = change.forward;
          if (command.kind === "teleport") base.teleport(command.input);
          else if (command.kind === "camera") projection.restoreCamera(command.camera);
          else await base.commandMount!(command.input, signal);
        } catch (error) { errors.push(error instanceof Error ? error : new Error(String(error))); }
      }
      if (errors.length) throw new AggregateError(errors, `Committed editor requests encountered runtime errors: ${errors.map(error => error.message).join("; ")}`);
    }
  };
}

export function projectSeedWorldTeleport(
  input: Readonly<SeedWorldTeleportInput>,
  camera: SeedWorldLiveState["camera"],
  currentOrbitTarget: readonly [number, number, number],
  surface: number
) {
  const { x, z, heightOffset } = input;
  const eyeY = surface + heightOffset;
  const orbit = camera.mode === "orbit";
  const origin = [x, orbit ? surface : eyeY, z] as const;
  const oriented = input.lookAt !== undefined || input.headingDegrees !== undefined || input.pitchDegrees !== undefined;
  const offset = [
    camera.position[0] - currentOrbitTarget[0],
    camera.position[1] - currentOrbitTarget[1],
    camera.position[2] - currentOrbitTarget[2]
  ] as const;
  const offsetLength = Math.hypot(...offset);
  const cameraForward = resolveTeleportForward(
    orbit && !oriented && offsetLength > 1e-8 ? [-offset[0], -offset[1], -offset[2]] : camera.forward,
    origin,
    input
  );
  const distance = Math.max(1, offsetLength);
  let cameraPosition: [number, number, number];
  if (!orbit) cameraPosition = [x, eyeY, z];
  else if (oriented) {
    cameraPosition = [x - cameraForward[0] * distance, surface - cameraForward[1] * distance, z - cameraForward[2] * distance];
  } else cameraPosition = [x + offset[0], surface + offset[1], z + offset[2]];
  return Object.freeze({
    mode: camera.mode,
    requested: Object.freeze({ ...input }),
    navigationSurfaceHeight: surface,
    cameraPosition: Object.freeze(cameraPosition),
    cameraForward: Object.freeze(cameraForward),
    orbitTarget: Object.freeze(orbit ? origin : [...currentOrbitTarget] as const)
  });
}

const MAX_TELEPORT_PITCH_RAD = (85 * Math.PI) / 180;

function resolveTeleportForward(
  [fx, fy, fz]: readonly [number, number, number],
  origin: readonly [number, number, number],
  input: Readonly<SeedWorldTeleportInput>
): readonly [number, number, number] {
  const currentLength = Math.hypot(fx, fy, fz);
  const fallback: readonly [number, number, number] =
    currentLength > 1e-8
      ? [fx / currentLength, fy / currentLength, fz / currentLength]
      : [0, 0, -1];
  if (input.lookAt === undefined && input.headingDegrees === undefined && input.pitchDegrees === undefined) {
    return fallback;
  }
  const currentHorizontal = Math.hypot(fallback[0], fallback[2]);
  const currentHeadingRad = currentHorizontal > 1e-8 ? Math.atan2(fallback[0], -fallback[2]) : 0;
  const currentPitchRad = Math.max(
    -MAX_TELEPORT_PITCH_RAD,
    Math.min(MAX_TELEPORT_PITCH_RAD, Math.atan2(fallback[1], currentHorizontal))
  );
  const clampPitchRad = (rad: number) => Math.max(-MAX_TELEPORT_PITCH_RAD, Math.min(MAX_TELEPORT_PITCH_RAD, rad));
  let headingRad: number;
  let pitchRad: number;
  if (input.lookAt !== undefined) {
    const dx = input.lookAt[0] - origin[0];
    const dy = input.lookAt[1] - origin[1];
    const dz = input.lookAt[2] - origin[2];
    const horizontal = Math.hypot(dx, dz);
    headingRad = horizontal > 1e-6 ? Math.atan2(dx, -dz) : currentHeadingRad;
    pitchRad =
      input.pitchDegrees !== undefined
        ? clampPitchRad((input.pitchDegrees * Math.PI) / 180)
        : Math.hypot(horizontal, dy) > 1e-6
          ? clampPitchRad(Math.atan2(dy, horizontal))
          : currentPitchRad;
  } else {
    headingRad =
      input.headingDegrees !== undefined ? ((input.headingDegrees % 360) * Math.PI) / 180 : currentHeadingRad;
    pitchRad =
      input.pitchDegrees !== undefined ? clampPitchRad((input.pitchDegrees * Math.PI) / 180) : currentPitchRad;
  }
  const cosPitch = Math.cos(pitchRad);
  return [Math.sin(headingRad) * cosPitch, Math.sin(pitchRad), -Math.cos(headingRad) * cosPitch];
}

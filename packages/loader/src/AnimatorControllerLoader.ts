import {
  resourceLoader,
  Loader,
  AssetPromise,
  AssetType,
  LoadItem,
  ResourceManager,
  AnimatorController,
  AnimationClip,
  AnimatorControllerLayer,
  AnimatorLayerBlendingMode,
  AnimatorStateTransition,
  AnimatorState,
  AnimatorConditionMode,
  AnimatorControllerParameterValue,
  StateMachineScript,
  WrapMode
} from "@galacean/engine-core";
import type { RefItem } from "./schema/CommonSchema";
import { resolveClass } from "./resource-deserialize/resources/parser/ReflectionParser";

@resourceLoader(AssetType.AnimatorController, ["animCtrl"])
class AnimatorControllerLoader extends Loader<AnimatorController> {
  load(item: LoadItem, resourceManager: ResourceManager): AssetPromise<AnimatorController> {
    return new AssetPromise((resolve, reject, _, __, onCancel) => {
      let canceled = false;
      const configPromise = resourceManager._request<ControllerData>(item.url!, {
        ...item,
        type: "json"
      });
      onCancel(() => {
        canceled = true;
        configPromise.cancel();
      });
      configPromise
        .then(async (data) => {
          if (canceled) return;
          const { layers, parameters } = data;
          const clips: ClipBinding[] = [];
          const controllerLayers = layers.map((layer) => this._parseLayer(layer, clips));
          const assets = await Promise.all(
            clips.map(({ ref }) => resourceManager.getResourceByRef<AnimationClip>(ref))
          );
          if (canceled) return;

          const animatorController = new AnimatorController(resourceManager.engine);
          for (let i = 0, n = controllerLayers.length; i < n; i++) animatorController.addLayer(controllerLayers[i]);
          for (let i = 0, n = parameters.length; i < n; i++) {
            const { name, isTrigger, defaultValue } = parameters[i];
            if (isTrigger) animatorController.addTriggerParameter(name);
            else animatorController.addParameter(name, defaultValue);
          }
          for (let i = 0, n = clips.length; i < n; i++) clips[i].state.clip = assets[i];
          resolve(animatorController);
        })
        .catch(reject);
    });
  }

  private _parseLayer(data: LayerData, clips: ClipBinding[]): AnimatorControllerLayer {
    const layer = new AnimatorControllerLayer(data.name);
    layer.blendingMode = data.blendingMode;
    layer.weight = data.weight;
    if (!data.stateMachine) return layer;

    const { states, transitions, entryTransitions, anyTransitions } = data.stateMachine;
    const machine = layer.stateMachine;
    const statesById: Record<string, AnimatorState> = {};
    for (let i = 0, n = states.length; i < n; i++) {
      const config = states[i];
      const { scripts, clip } = config;
      const state = machine.addState(config.name);
      state.speed = config.speed;
      state.wrapMode = config.wrapMode;
      state.clipStartTime = config.clipStartNormalizedTime;
      state.clipEndTime = config.clipEndNormalizedTime;
      for (let j = 0, m = scripts.length; j < m; j++) {
        state.addStateMachineScript(resolveClass(scripts[j], StateMachineScript));
      }
      statesById[config.id!] = state;
      if (clip) clips.push({ state, ref: clip });
    }

    // Resolve destinations after all states exist, then attach transitions in each state's declared order.
    const transitionsById: Record<string, AnimatorStateTransition> = {};
    for (let i = 0, n = transitions.length; i < n; i++) {
      const config = transitions[i];
      transitionsById[config.id!] = this._createTransition(config, statesById);
    }
    for (let i = 0, n = states.length; i < n; i++) {
      const { id, transitions: ids } = states[i];
      const state = statesById[id!];
      for (let j = 0, m = ids.length; j < m; j++) {
        const transition = transitionsById[ids[j]];
        if (transition) state.addTransition(transition);
      }
    }
    for (let i = 0, n = entryTransitions.length; i < n; i++) {
      machine.addEntryStateTransition(this._createTransition(entryTransitions[i], statesById));
    }
    for (let i = 0, n = anyTransitions.length; i < n; i++) {
      machine.addAnyStateTransition(this._createTransition(anyTransitions[i], statesById));
    }
    return layer;
  }

  private _createTransition(data: TransitionData, statesById: Record<string, AnimatorState>): AnimatorStateTransition {
    const transition = new AnimatorStateTransition();
    transition.hasExitTime = data.hasExitTime;
    transition.isFixedDuration = data.isFixedDuration;
    transition.duration = data.duration;
    transition.offset = data.offset;
    transition.exitTime = data.exitTime;
    transition.solo = data.solo;
    transition.mute = data.mute;
    transition._isExit = data.isExit;
    transition.destinationState = statesById[data.destinationStateId];
    const conditions = data.conditions;
    for (let i = 0, n = conditions.length; i < n; i++) {
      const { parameterName, mode, threshold } = conditions[i];
      transition.addCondition(parameterName, mode, threshold);
    }
    return transition;
  }
}

interface ClipBinding {
  state: AnimatorState;
  ref: RefItem;
}

interface ControllerData {
  layers: LayerData[];
  parameters: { name: string; isTrigger: boolean; defaultValue: AnimatorControllerParameterValue }[];
}

interface LayerData {
  name: string;
  blendingMode: AnimatorLayerBlendingMode;
  weight: number;
  stateMachine?: {
    states: StateData[];
    transitions: TransitionData[];
    entryTransitions: TransitionData[];
    anyTransitions: TransitionData[];
  };
}

interface StateData {
  id?: string;
  name: string;
  speed: number;
  wrapMode: WrapMode;
  clipStartNormalizedTime: number;
  clipEndNormalizedTime: number;
  clip?: RefItem | null;
  transitions: string[];
  scripts: string[];
}

interface TransitionData {
  id?: string;
  duration: number;
  offset: number;
  exitTime: number;
  destinationStateId: string;
  solo: boolean;
  mute: boolean;
  isExit: boolean;
  conditions: ConditionData[];
  hasExitTime: boolean;
  isFixedDuration: boolean;
}

interface ConditionData {
  mode: AnimatorConditionMode;
  parameterName: string;
  threshold?: AnimatorControllerParameterValue;
}

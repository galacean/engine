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
      const configPromise = resourceManager._request<any>(item.url!, {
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
          const controllerLayers: AnimatorControllerLayer[] = [];
          const clips: { state: AnimatorState; ref: RefItem }[] = [];
          for (let i = 0, n = layers.length; i < n; i++) {
            const { name, blendingMode, weight, stateMachine: stateMachineData } = layers[i];
            const layer = new AnimatorControllerLayer(name);
            layer.blendingMode = blendingMode;
            layer.weight = weight;
            if (stateMachineData) {
              const { states, transitions, entryTransitions, anyTransitions } = stateMachineData;
              const stateMachine = layer.stateMachine;
              const statesMap: Record<string, AnimatorState> = {};
              const transitionsMap: Record<string, AnimatorStateTransition> = {};
              for (let j = 0, m = states.length; j < m; j++) {
                const {
                  id,
                  name,
                  speed,
                  wrapMode,
                  clipStartNormalizedTime,
                  clipEndNormalizedTime,
                  clip: clipData,
                  scripts
                } = states[j] as IStateData;
                const state = stateMachine.addState(name);
                state.speed = speed;
                state.wrapMode = wrapMode;
                state.clipStartTime = clipStartNormalizedTime;
                state.clipEndTime = clipEndNormalizedTime;
                for (let k = 0, count = scripts.length; k < count; k++) {
                  state.addStateMachineScript(resolveClass(scripts[k], StateMachineScript));
                }
                statesMap[id!] = state;
                if (clipData) clips.push({ state, ref: clipData });
              }
              transitions.forEach((transitionData: ITransitionData) => {
                const transition = this._createTransition(transitionData, statesMap[transitionData.destinationStateId]);
                transitionsMap[transitionData.id!] = transition;
              });

              for (let j = 0, m = states.length; j < m; j++) {
                const { id, transitions } = states[j] as IStateData;
                transitions.forEach((transitionId) => {
                  const transition = transitionsMap[transitionId];
                  transition && statesMap[id!].addTransition(transition);
                });
              }

              entryTransitions.forEach((entryTransitionData: ITransitionData) => {
                stateMachine.addEntryStateTransition(
                  this._createTransition(entryTransitionData, statesMap[entryTransitionData.destinationStateId])
                );
              });

              anyTransitions.forEach((anyTransitionData: ITransitionData) => {
                stateMachine.addAnyStateTransition(
                  this._createTransition(anyTransitionData, statesMap[anyTransitionData.destinationStateId])
                );
              });
            }
            controllerLayers.push(layer);
          }
          const assets = await Promise.all(
            clips.map(({ ref }) => resourceManager.getResourceByRef<AnimationClip>(ref))
          );
          if (canceled) return;
          const animatorController = new AnimatorController(resourceManager.engine);
          for (let i = 0, n = controllerLayers.length; i < n; i++) animatorController.addLayer(controllerLayers[i]);
          for (let i = 0, n = parameters.length; i < n; i++) {
            const parameterData = parameters[i];
            if (parameterData.isTrigger) {
              animatorController.addTriggerParameter(parameterData.name);
            } else {
              animatorController.addParameter(parameterData.name, parameterData.defaultValue);
            }
          }
          for (let i = 0, n = clips.length; i < n; i++) clips[i].state.clip = assets[i];
          resolve(animatorController);
        })
        .catch(reject);
    });
  }

  private _createTransition(transitionData: ITransitionData, destinationState: AnimatorState): AnimatorStateTransition {
    const transition = new AnimatorStateTransition();
    transition.hasExitTime = transitionData.hasExitTime;
    transition.isFixedDuration = transitionData.isFixedDuration;
    transition.duration = transitionData.duration;
    transition.offset = transitionData.offset;
    transition.exitTime = transitionData.exitTime;
    transition.solo = transitionData.solo;
    transition.mute = transitionData.mute;
    transition._isExit = transitionData.isExit;
    transition.destinationState = destinationState;
    transitionData.conditions.forEach((conditionData) => {
      transition.addCondition(conditionData.parameterName, conditionData.mode, conditionData.threshold);
    });
    return transition;
  }
}

interface IStateData {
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

interface ITransitionData {
  id?: string;
  duration: number;
  offset: number;
  exitTime: number;
  destinationStateId: string;
  solo: boolean;
  mute: boolean;
  isExit: boolean;
  conditions: IConditionData[];
  hasExitTime: boolean;
  isFixedDuration: boolean;
}

interface IConditionData {
  mode: AnimatorConditionMode;
  parameterName: string;
  threshold?: AnimatorControllerParameterValue;
}

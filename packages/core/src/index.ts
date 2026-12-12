import { SpriteMaskHandler } from "./2d/sprite/SpriteMaskHandler";
import { registerMaskHandler } from "./RenderPipeline/MaskManager";
import { MaskType } from "./RenderPipeline/enums/MaskType";

export { Platform } from "./Platform";
export { Engine } from "./Engine";
export { SystemInfo } from "./SystemInfo";
export { Canvas } from "./Canvas";

export { DisorderedArray } from "./utils/DisorderedArray";

export { Scene } from "./Scene";
export { SceneManager } from "./SceneManager";

export { Entity } from "./Entity";
export { Component } from "./Component";
/** @internal */
export { ComponentsManager } from "./ComponentsManager";
export { Script } from "./Script";
export { Signal } from "./Signal";
export { Renderer, RendererUpdateFlags } from "./Renderer";
export { dependentComponents, DependentMode } from "./ComponentsDependencies";
export { Camera } from "./Camera";
export { VirtualCamera } from "./VirtualCamera";
export { Transform, TransformModifyFlags } from "./Transform";
export { BoolUpdateFlag } from "./BoolUpdateFlag";
export type { EngineConfiguration } from "./Engine";
export { EngineEventType } from "./EngineEventType";
export type { EngineSettings } from "./EngineSettings";
export type { ComponentConstructor } from "./Entity";

export { request } from "./asset/request";
export type { RequestConfig } from "./asset/request";
export { Loader } from "./asset/Loader";
export { ContentRestorer } from "./asset/ContentRestorer";
export { RenderingStatistics } from "./asset/RenderingStatistics";
export { ResourceManager, resourceLoader, type VirtualResource } from "./asset/ResourceManager";
export { AssetPromise } from "./asset/AssetPromise";
export type { LoadItem } from "./asset/LoadItem";
export { AssetType } from "./asset/AssetType";
export { ReferResource } from "./asset/ReferResource";
export { TextAsset } from "./asset/TextAsset";
export { JSONAsset } from "./asset/JSONAsset";
export { BufferAsset } from "./asset/BufferAsset";

export * from "./RenderPipeline/index";
export * from "./base";

export { Background } from "./Background";
export { BackgroundMode } from "./enums/BackgroundMode";
export { DepthTextureMode } from "./enums/DepthTextureMode";
export { FogMode } from "./enums/FogMode";
export { CameraClearFlags } from "./enums/CameraClearFlags";
export { CameraType } from "./enums/CameraType";
export { CameraModifyFlags } from "./enums/CameraModifyFlags";
export { EntityModifyFlags } from "./enums/EntityModifyFlags";
export { MSAASamples } from "./enums/MSAASamples";
export { ReplacementFailureStrategy } from "./enums/ReplacementFailureStrategy";
export { Downsampling } from "./enums/Downsampling";
export { BackgroundTextureFillMode } from "./enums/BackgroundTextureFillMode";
export { SpriteMaskLayer } from "./enums/SpriteMaskLayer";
export { XRManager } from "./xr/XRManager";
export * from "./utils/index";
export * from "./input/index";
export * from "./lighting/index";
export * from "./shadow/index";
export * from "./material/index";
export * from "./texture/index";
export * from "./graphic/index";
export * from "./2d/index";
export * from "./animation/index";
export * from "./mesh/index";
export * from "./sky/index";
export * from "./particle/index";
export * from "./trail/index";
export * from "./env-probe/index";
export * from "./shader/index";
export * from "./Layer";
export { deepClone, assignmentClone, ignoreClone } from "./clone/CloneDecorators";
export type { ICloneHook } from "./clone/ICloneHook";
export * from "./renderingHardwareInterface/index";
export * from "./physics/index";
export * from "./Utils";
export * from "./audio/index";
export { Polyfill } from "./Polyfill";

export { ShaderMacroCollection } from "./shader/ShaderMacroCollection";

export * from "./postProcess";

export { AntiAliasing } from "./enums/AntiAliasing";

registerMaskHandler(MaskType.Sprite, () => new SpriteMaskHandler());

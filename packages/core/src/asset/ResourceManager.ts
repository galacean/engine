import { IClone } from "@galacean/engine-design";
import { ContentRestorer, Engine, EngineObject, Logger, Utils } from "..";
import type { Shader } from "../shader/Shader";
import { AssetPromise } from "./AssetPromise";
import { GraphicsResource } from "./GraphicsResource";
import { Loader } from "./Loader";
import { LoadItem } from "./LoadItem";
import { ReferResource } from "./ReferResource";
import { request, RequestConfig } from "./request";

type LoadableResource = EngineObject | Shader;

/**
 * ResourceManager
 */
export class ResourceManager {
  /** @internal */
  static _loaders: { [key: string]: Loader<any> } = {};
  private static _extTypeMapping: { [key: string]: string } = {};

  /**
   * @internal
   */
  static _addLoader(type: string, loader: Loader<any>, extNames: string[]) {
    this._loaders[type] = loader;
    for (let i = 0, len = extNames.length; i < len; i++) {
      this._extTypeMapping[extNames[i].toLowerCase()] = type;
    }
  }

  private static _getTypeByUrl(url: string): string {
    const path = url.split("?")[0];
    return this._extTypeMapping[path.substring(path.lastIndexOf(".") + 1).toLowerCase()];
  }

  /** The number of retries after failing to load assets. */
  retryCount: number = 1;
  /** Retry delay time after failed to load assets, in milliseconds. */
  retryInterval: number = 0;
  /** The default timeout period for loading assets, in milliseconds. */
  timeout: number = Infinity;
  /** Base url for loading assets. */
  baseUrl: string | null = null;

  private readonly _loadingPromises = new Map<string, Set<AssetPromise<any>>>();
  private readonly _deliveries = new Set<readonly unknown[]>();

  /** Asset path pool, key is the `instanceID` of resource, value is asset path. */
  private _assetPool: Record<number, string> = Object.create(null);
  /** Asset url pool, key is the asset path and the value is the asset. */
  private _assetUrlPool: Record<string, object> = Object.create(null);

  /** Referable resource pool, key is the `instanceID` of resource. */
  private _referResourcePool: Record<number, ReferResource> = Object.create(null);
  /** Graphic resource pool, key is the `instanceID` of resource. */
  private _graphicResourcePool: Record<number, GraphicsResource> = Object.create(null);
  /** Restorable resource information pool, key is the `instanceID` of resource. */
  private _contentRestorerPool: Record<number, ContentRestorer<any>> = Object.create(null);
  private _subAssetPromiseCallbacks: SubAssetPromiseCallbacks<any> = {};

  /**
   * Create a ResourceManager.
   * @param engine - Engine to which the current ResourceManager belongs
   */
  constructor(public readonly engine: Engine) {}

  /**
   * Load the asset asynchronously by asset item information.
   * @param assetItem - AssetItem
   * @returns AssetPromise
   */
  load<T extends LoadableResource>(assetItem: LoadItem): AssetPromise<T>;

  /**
   * Load the asset collection asynchronously by loading the information collection.
   * @param assetItems - Asset collection
   * @returns AssetPromise
   */
  load<T extends LoadableResource[]>(assetItems: LoadItem[]): AssetPromise<T>;

  /**
   * Load asset collection asynchronously through urls.
   * @param paths - Path collections
   * @returns Asset Promise
   */
  load<T extends LoadableResource[]>(paths: string[]): AssetPromise<T>;

  /**
   * Load asset asynchronously through the path.
   * @param path - Path
   * @returns Asset promise
   */
  load<T extends LoadableResource>(path: string): AssetPromise<T>;

  load<T>(assetInfo: string | LoadItem | (LoadItem | string)[]): AssetPromise<T | T[]> {
    // single item
    if (!Array.isArray(assetInfo)) {
      return this._loadSingleItem(assetInfo);
    }
    // multi items
    const promises = assetInfo.map((item) => this._loadSingleItem<T>(item));
    // Observe the original promises before progress is published. Wrapping each input in
    // another promise would change when a cached batch can still be canceled.
    const { retain, release } = this._createDependencyScope();
    for (const promise of promises) promise.then(retain, release);
    const batch = AssetPromise.all(promises);
    batch.then(async (assets) => {
      // The batch has settled, but an earlier query can trigger gc() before the awaiting caller resumes.
      this._deliveries.add(assets);
      release();
      await Promise.resolve();
      this._deliveries.delete(assets);
    }, release);
    return batch;
  }

  /**
   * Keep resolved inputs live through gc() until their consumer settles.
   * @internal
   */
  _createDependencyScope() {
    let held: Set<ReferResource> | undefined = new Set();
    return {
      retain(asset: unknown) {
        if (held && asset instanceof ReferResource && !held.has(asset)) {
          asset._addReferCount(1);
          held.add(asset);
        }
      },
      release() {
        held?.forEach((asset) => asset._addReferCount(-1));
        held = undefined;
      }
    };
  }

  /**
   * Get the resource from cache by asset url, return the resource object if it loaded, otherwise return null.
   * @param url - Resource URL
   * @returns Resource object
   */
  getFromCache<T>(url: string): T | null {
    return (this._assetUrlPool[this._getRemoteUrl(url)] as T) ?? null;
  }

  /**
   * Find the resource by type.
   * @param type - Resource type
   * @returns - Resource collection
   */
  findResourcesByType<T extends EngineObject>(type: new (...args) => T): T[] {
    const resources = new Array<T>();
    const referResourcePool = this._referResourcePool;
    for (const k in referResourcePool) {
      const resource = referResourcePool[k];
      if (resource instanceof type && !resource._isLoading) {
        resources.push(resource);
      }
    }
    return resources;
  }

  /**
   * Get asset url from instanceId.
   * @param instanceId - Engine instance id
   * @returns Asset url
   */
  getAssetPath(instanceId: number): string {
    return this._assetPool[instanceId];
  }

  /**
   * Cancel all assets that have not finished loading.
   */
  cancelNotLoaded(): void;

  /**
   * Cancel assets whose url has not finished loading.
   * @param url - Resource URL
   */
  cancelNotLoaded(url: string): void;

  /**
   * Cancel the incompletely loaded assets in urls.
   * @param urls - Resource URLs
   */
  cancelNotLoaded(urls: string[]): void;

  cancelNotLoaded(url?: string | string[]): void {
    const loadingSets = url
      ? (Array.isArray(url) ? url : [url]).map((path) => this._loadingPromises.get(this._getLoadingKey(path)))
      : this._loadingPromises.values();
    // Snapshot current requests so retries started in onCancel handlers are not canceled.
    const promises = new Set<AssetPromise<any>>();
    for (const loadingSet of loadingSets) {
      loadingSet?.forEach((promise) => promises.add(promise));
    }
    promises.forEach((promise) => promise.cancel());
  }

  /**
   * Garbage collection will release resource objects managed by reference counting.
   * @remarks The release principle is that it is not referenced by the components, including direct and indirect reference.
   */
  gc(): void {
    this._gc(false);
    this.engine._renderTargetPool.gc();
    this.engine._pendingGC();
  }

  /**
   * Add content restorer.
   * @param restorer - The restorer
   */
  addContentRestorer<T extends EngineObject>(restorer: ContentRestorer<T>): void {
    this._contentRestorerPool[restorer.resource.instanceId] = restorer;
  }

  /**
   * @internal
   */
  _getRemoteUrl(url: string): string {
    return (
      this._virtualPathResourceMap[url]?.path ?? (this.baseUrl ? Utils.resolveAbsoluteUrl(this.baseUrl, url) : url)
    );
  }

  /**
   * @internal
   */
  _requestByRemoteUrl<T>(url: string, config: RequestConfig): AssetPromise<T> {
    return request(url, config);
  }

  /**
   * @internal
   */
  _request<T>(url: string, config: RequestConfig): AssetPromise<T> {
    const remoteUrl = this._getRemoteUrl(url);
    return this._requestByRemoteUrl(remoteUrl, config);
  }

  /**
   * @internal
   */
  _onSubAssetSuccess<T>(remoteAssetBaseURL: string, assetSubPath: string, value: T, onDelivered?: () => void): void {
    const callbacks = (this._subAssetPromiseCallbacks[remoteAssetBaseURL] ||= {});
    const pending = callbacks[assetSubPath];
    if (pending && "resolve" in pending) {
      callbacks[assetSubPath] = { resolvedValue: value };
      onDelivered?.();
      pending.resolve(value);
      this._holdSubAssetForDelivery(value);
    } else {
      // Publication alone does not transfer ownership. A query can arrive later during the main load.
      callbacks[assetSubPath] = { resolvedValue: value, onDelivered };
    }
  }

  private async _holdSubAssetForDelivery(value: unknown, ready?: AssetPromise<unknown>): Promise<void> {
    if (value instanceof ReferResource) {
      // Forwarded queries can overlap. Track each delivery independently, without changing public refCount.
      const delivery = [value];
      this._deliveries.add(delivery);
      // resolve() has queued existing subscribers. For a late query, observe the ready promise
      // alongside callers subscribing on return. Awaiting a thenable resumes after its then callback.
      await ready;
      await Promise.resolve();
      this._deliveries.delete(delivery);
    }
  }

  /**
   * @internal
   */
  _addAsset(path: string, asset: EngineObject, useCache: boolean = true): void {
    if (asset instanceof EngineObject) {
      this._assetPool[asset.instanceId] = path;
    }
    if (useCache) {
      this._assetUrlPool[path] = asset;
    }
  }

  /**
   * @internal
   */
  _deleteAsset(asset: EngineObject): void {
    const id = asset.instanceId;
    const path = this._assetPool[id];
    if (path) {
      delete this._assetPool[id];
      delete this._assetUrlPool[path];
    }
  }

  /**
   * @internal
   */
  _addReferResource(resource: ReferResource): void {
    this._referResourcePool[resource.instanceId] = resource;
  }

  /**
   * @internal
   */
  _deleteReferResource(resource: EngineObject): void {
    delete this._referResourcePool[resource.instanceId];
  }

  /**
   * @internal
   */
  _addGraphicResource(resource: GraphicsResource): void {
    this._graphicResourcePool[resource.instanceId] = resource;
  }

  /**
   * @internal
   */
  _deleteGraphicResource(resource: EngineObject): void {
    delete this._graphicResourcePool[resource.instanceId];
  }

  /**
   * @internal
   */
  _deleteContentRestorer(resource: EngineObject): void {
    delete this._contentRestorerPool[resource.instanceId];
  }

  /**
   * @internal
   */
  _restoreGraphicResources(): void {
    const graphicResourcePool = this._graphicResourcePool;
    for (const id in graphicResourcePool) {
      graphicResourcePool[id]._rebuild();
    }
  }

  /**
   * @internal
   */
  _lostGraphicResources(): void {
    const graphicResourcePool = this._graphicResourcePool;
    for (const id in graphicResourcePool) {
      graphicResourcePool[id]._isContentLost = true;
    }
  }

  /**
   * @internal
   */
  _restoreResourcesContent(): Promise<void[]> {
    const restoreContentInfoPool = this._contentRestorerPool;
    const restorePromises = new Array<Promise<void>>();
    for (const k in restoreContentInfoPool) {
      const restoreInfo = restoreContentInfoPool[k];
      const promise = restoreInfo.restoreContent();
      promise && restorePromises.push(promise);
    }
    return Promise.all(restorePromises);
  }

  /**
   * @internal
   */
  _destroy(): void {
    this.cancelNotLoaded();
    this._gc(true);
    this._assetPool = null!;
    this._assetUrlPool = null!;
    this._referResourcePool = null!;
    this._graphicResourcePool = null!;
    this._contentRestorerPool = null!;
    this._loadingPromises.clear();
    this._virtualPathResourceMap = null!;
  }

  private _resolveLoadItemOptions(assetInfo: LoadItem, virtualResourceEntry?: VirtualResource): void {
    assetInfo.type = virtualResourceEntry?.type ?? assetInfo.type ?? ResourceManager._getTypeByUrl(assetInfo.url!);
    if (assetInfo.type === undefined) {
      throw `asset type should be specified: ${assetInfo.url}`;
    }
    assetInfo.params ??= virtualResourceEntry?.params;
    assetInfo.retryCount = assetInfo.retryCount ?? this.retryCount;
    assetInfo.timeout = assetInfo.timeout ?? this.timeout;
    assetInfo.retryInterval = assetInfo.retryInterval ?? this.retryInterval;
  }

  private _loadSingleItem<T>(itemOrURL: LoadItem | string): AssetPromise<T> {
    const item = typeof itemOrURL === "string" ? { url: itemOrURL } : itemOrURL;
    item.url = item.url ?? item.urls.join(",");
    // Parse url
    const { assetBaseURL, queryPath } = this._parseURL(item.url);
    const paths = queryPath ? this._parseQueryPath(queryPath) : [];

    const virtualResourceEntry = this._virtualPathResourceMap[assetBaseURL];
    this._resolveLoadItemOptions(item, virtualResourceEntry);

    const remoteAssetBaseURL = this._getRemoteUrl(assetBaseURL);
    item.url = assetBaseURL;

    // Check loader
    const loader = <Loader<T>>ResourceManager._loaders[item.type!];
    if (!loader) {
      throw `loader not found: ${item.type}`;
    }

    const useCache = loader.useCache;
    if (!useCache && queryPath) {
      return new AssetPromise((_, reject) => {
        reject(new Error(`Sub-asset query is not supported for uncached asset type: ${item.type}`));
      });
    }
    const remoteAssetURL = this._getRemoteAssetURL(remoteAssetBaseURL, paths);
    let mainPromise: AssetPromise<T> | undefined;
    if (useCache) {
      const cachedAsset = this._assetUrlPool[remoteAssetBaseURL];
      if (cachedAsset) return new AssetPromise((resolve) => resolve(this._getResolveResource(cachedAsset, paths)));

      const loadingPromise = this._getLoadingPromise<T>(remoteAssetURL);
      if (loadingPromise) {
        return new AssetPromise((resolve, reject, setTaskCompleteProgress, setTaskDetailProgress) => {
          loadingPromise.onProgress(setTaskCompleteProgress, setTaskDetailProgress).then((value) => {
            resolve(value);
            if (queryPath) this._holdSubAssetForDelivery(value);
          }, reject);
        });
      }

      mainPromise = this._getLoadingPromise<T>(remoteAssetBaseURL);
      if (!mainPromise && this._loadingPromises.has(remoteAssetBaseURL)) {
        delete this._subAssetPromiseCallbacks[remoteAssetBaseURL];
      }
    }

    if (!mainPromise) {
      mainPromise = this._loadMainAsset(loader, item, virtualResourceEntry?.subpackageName);
      this._addLoadingPromise(remoteAssetBaseURL, mainPromise, (asset) => {
        this._addAsset(remoteAssetBaseURL, asset as EngineObject, useCache);
      });
    }
    if (!queryPath) return mainPromise;

    const callbacks = (this._subAssetPromiseCallbacks[remoteAssetBaseURL] ||= {});
    const subAssetCallback = callbacks[queryPath];
    if (subAssetCallback && "resolvedValue" in subAssetCallback) {
      subAssetCallback.onDelivered?.();
      subAssetCallback.onDelivered = undefined;
      const ready = AssetPromise.resolve(subAssetCallback.resolvedValue);
      this._holdSubAssetForDelivery(subAssetCallback.resolvedValue, ready);
      return ready;
    }

    const subPromise = new AssetPromise<T>(
      (resolve, reject, setTaskCompleteProgress, setTaskDetailProgress, onCancel) => {
        callbacks[queryPath] = { resolve };
        onCancel(() => {
          delete callbacks[queryPath];
        });
        mainPromise
          .onProgress(setTaskCompleteProgress, setTaskDetailProgress)
          .then((asset) => this._getResolveResource(asset, paths))
          .then(resolve, reject);
      }
    );
    return this._addLoadingPromise(remoteAssetURL, subPromise);
  }

  private _loadMainAsset<T>(loader: Loader<T>, item: LoadItem, subpackageName?: string): AssetPromise<T> {
    if (!subpackageName) return loader.load(item, this);

    return new AssetPromise<T>((resolve, reject, setTaskCompleteProgress, setTaskDetailProgress, onCancel) => {
      let canceled = false;
      let assetPromise: AssetPromise<T> | undefined;
      onCancel(() => {
        canceled = true;
        assetPromise?.cancel();
      });
      new Promise<void>((ready, fail) => {
        this._loadSubpackage(subpackageName, ready, fail);
      })
        .then(() => {
          if (canceled) return;
          assetPromise = loader.load(item, this);
          assetPromise.onProgress(setTaskCompleteProgress, setTaskDetailProgress).then(resolve, reject);
        })
        .catch(reject);
    });
  }

  // Mini-game adapters override this hook. Web assets are already addressable.
  private _loadSubpackage(_name: string, onReady: () => void, _onError: (error: Error) => void): void {
    onReady();
  }

  private _getLoadingPromise<T>(url: string): AssetPromise<T> | undefined {
    const promises = this._loadingPromises.get(url);
    if (!promises) return undefined;
    for (const promise of promises) {
      if (!promise._isRejected()) return promise;
    }
  }

  private _addLoadingPromise<T>(url: string, promise: AssetPromise<T>, onLoaded?: (asset: T) => void): AssetPromise<T> {
    let promises = this._loadingPromises.get(url);
    if (!promises) {
      promises = new Set();
      this._loadingPromises.set(url, promises);
    }
    promises.add(promise);

    const release = () => {
      promises.delete(promise);
      if (!promises.size && this._loadingPromises.get(url) === promises) {
        this._loadingPromises.delete(url);
        delete this._subAssetPromiseCallbacks[url];
      }
    };
    promise.then((asset) => {
      if (this._loadingPromises.get(url) === promises) {
        onLoaded?.(asset);
      }
      release();
    }, release);
    return promise;
  }

  private _gc(forceDestroy: boolean): void {
    const objects = <ReferResource[]>Utils.objectValues(this._referResourcePool);
    if (forceDestroy) {
      for (let i = 0, n = objects.length; i < n; i++) {
        objects[i].destroy(true, true);
      }
      return;
    }

    // Temporarily pin zero-ref roots via _addReferCount so downstream references survive gc()
    const pinned: ReferResource[] = [];
    for (const assets of this._deliveries) {
      for (const resource of assets) {
        if (resource instanceof ReferResource && resource._getReferCount() === 0) {
          resource._addReferCount(1);
          pinned.push(resource);
        }
      }
    }
    let added: boolean;
    do {
      added = false;
      for (let i = 0, n = objects.length; i < n; i++) {
        const object = objects[i];
        if (
          object._getReferCount() === 0 &&
          (object.isGCIgnored || object._isLoading || object._hasActiveSuperResource())
        ) {
          pinned.push(object);
          object._addReferCount(1);
          added = true;
        }
      }
    } while (added);

    const garbage: ReferResource[] = [];
    for (let i = 0, n = objects.length; i < n; i++) {
      const object = objects[i];
      if (object._getReferCount() === 0) {
        garbage.push(object);
      }
    }

    // Unpin before destroying so _onDestroy() cascades (e.g. FontAtlas.texture) see actual refCounts
    for (let i = 0, n = pinned.length; i < n; i++) {
      pinned[i]._addReferCount(-1);
    }

    for (let i = 0, n = garbage.length; i < n; i++) {
      garbage[i].destroy(false, true);
    }
  }

  private _getResolveResource(resource: any, paths: string[]): any {
    let subResource = resource;
    if (paths) {
      for (let i = 0, n = paths.length; i < n; i++) {
        const path = paths[i];
        subResource = subResource?.[path];
        if (subResource === undefined) {
          throw new Error(`Sub-asset path does not exist: ${paths.join(".")}`);
        }
      }
    }
    return subResource;
  }

  private _getLoadingKey(url: string): string {
    const { assetBaseURL, queryPath } = this._parseURL(url);
    const remoteAssetBaseURL = this._getRemoteUrl(assetBaseURL);
    return queryPath
      ? this._getRemoteAssetURL(remoteAssetBaseURL, this._parseQueryPath(queryPath))
      : remoteAssetBaseURL;
  }

  private _getRemoteAssetURL(remoteAssetBaseURL: string, paths: string[]): string {
    let remoteAssetURL = remoteAssetBaseURL;
    if (paths.length > 0) {
      remoteAssetURL += `?q=${paths[0]}`;
      for (let i = 1, n = paths.length; i < n; i++) {
        remoteAssetURL += `[${paths[i]}]`;
      }
    }
    return remoteAssetURL;
  }

  private _parseURL(path: string): { assetBaseURL: string; queryPath: string | undefined } {
    const [baseUrl, searchStr] = path.split("?");
    let queryPath: string | undefined;
    let assetBaseURL = baseUrl;
    if (searchStr) {
      const params = searchStr.split("&");
      for (let i = params.length - 1; i >= 0; i--) {
        const param = params[i];
        if (param.startsWith(`q=`)) {
          queryPath = decodeURIComponent(param.split("=")[1]);
          params.splice(i, 1);
          break;
        }
      }
      assetBaseURL = params.length > 0 ? baseUrl + "?" + params.join("&") : baseUrl;
    }
    return { assetBaseURL, queryPath };
  }

  private _parseQueryPath(string): string[] {
    const result: string[] = [];
    if (string.charCodeAt(0) === charCodeOfDot) {
      result.push("");
    }
    string.replace(rePropName, (match, expression, quote, subString) => {
      let key = match;
      if (quote) {
        key = subString.replace(reEscapeChar, "$1");
      } else if (expression) {
        key = expression.trim();
      }
      result.push(key);
    });
    return result;
  }

  // Virtual resource mapping

  /** @internal */
  _objectPool: { [key: string]: any } = Object.create(null);
  /** @internal */
  _virtualPathResourceMap: Record<VirtualPath, VirtualResource> = Object.create(null);

  /**
   * Register virtual asset paths and their load descriptors.
   * @remarks References inside runtime scenes and Prefabs can keep stable virtual paths while the backing URLs
   * are generated dynamically, such as object URLs created from a resource package.
   */
  registerVirtualResources(resources: readonly VirtualResource[]): void {
    resources.forEach((resource) => {
      this._virtualPathResourceMap[resource.virtualPath] = resource;
    });
  }

  /**
   * Unregister virtual asset paths from the virtual resource map.
   * @param virtualPaths - Virtual asset paths to remove
   * @remarks Removing a mapping does not destroy loaded resources or clear cached assets; missing entries and post-destroy calls are no-ops.
   */
  unregisterVirtualResources(virtualPaths: readonly string[]): void {
    const virtualPathMap = this._virtualPathResourceMap;
    if (!virtualPathMap) {
      return;
    }
    for (let i = 0, n = virtualPaths.length; i < n; i++) {
      delete virtualPathMap[virtualPaths[i]];
    }
  }

  /**
   * @internal
   * @beta Just for internal editor, not recommended for developers.
   */
  getResourceByRef<T extends LoadableResource>(ref: {
    url: string;
    key?: string;
    isClone?: boolean;
  }): AssetPromise<T | null> {
    const { url, key, isClone } = ref;
    if (!url) {
      Logger.warn("ResourceManager.getResourceByRef: url is empty.");
      return AssetPromise.resolve(null);
    }

    const cached = this._objectPool[url];
    if (cached) {
      return AssetPromise.resolve(isClone ? <T>(<IClone>(<unknown>cached)).clone() : cached);
    }

    const mapped = this._virtualPathResourceMap[url];
    if (!mapped) {
      Logger.warn(`ResourceManager.getResourceByRef: url "${url}" not found in virtualPathResourceMap.`);
      return AssetPromise.resolve(null);
    }

    const loadUrl = key ? url + "?q=" + key : url;
    // type and params omitted: resolved from the virtualPath map, the single source of truth
    const promise = this.load<T>({ url: loadUrl });
    return isClone ? promise.then((item) => <T>(<IClone>(<unknown>item)).clone()) : promise;
  }
}

/**
 * Declare ResourceLoader's decorator.
 * @param assetType - Type of asset
 * @param extNames - Name of file extension
 */
export function resourceLoader(assetType: string, extNames: string[], useCache: boolean = true) {
  return <T extends Loader<any>>(Target: { new (useCache: boolean): T }) => {
    const loader = new Target(useCache);
    ResourceManager._addLoader(assetType, loader, extNames);
  };
}

const charCodeOfDot = ".".charCodeAt(0);
const reEscapeChar = /\\(\\)?/g;
const rePropName = RegExp(
  // Match anything that isn't a dot or bracket.
  "[^.[\\]]+" +
    "|" +
    // Or match property names within brackets.
    "\\[(?:" +
    // Match a non-string expression.
    "([^\"'][^[]*)" +
    "|" +
    // Or match strings (supports escaping characters).
    "([\"'])((?:(?!\\2)[^\\\\]|\\\\.)*?)\\2" +
    ")\\]" +
    "|" +
    // Or match "" as the space between consecutive dots or empty brackets.
    "(?=(?:\\.|\\[\\])(?:\\.|\\[\\]|$))",
  "g"
);

type VirtualPath = string;
export interface VirtualResource {
  virtualPath: string;
  path: string;
  type: string;
  dependentAssetMap?: { [key: string]: string };
  subpackageName?: string;
  params?: Record<string, any>;
}
type SubAssetPromiseCallbacks<T> = Record<
  // main asset url, ie. "https://***.glb"
  string,
  Record<
    // sub asset url, ie. "textures[0]"
    string,
    { resolvedValue: T; onDelivered?: () => void } | { resolve: (value: T) => void }
  >
>;

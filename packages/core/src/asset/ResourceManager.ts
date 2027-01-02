import { IClone } from "@galacean/engine-design";
import { ContentRestorer, Engine, EngineObject, Logger, Utils } from "..";
import type { Shader } from "../shader/Shader";
import { AssetPromise } from "./AssetPromise";
import { GraphicsResource } from "./GraphicsResource";
import { Loader } from "./Loader";
import { LoadItem } from "./LoadItem";
import { ReferResource } from "./ReferResource";
import { Texture } from "../texture/Texture";
import { request, RequestConfig } from "./request";

type LoadableResource = EngineObject | Shader;
const samplerProperties = ["wrapModeU", "wrapModeV", "filterMode", "anisoLevel"] as const;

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

  private _loadingPromises: Record<string, AssetPromise<any>> = {};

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
    return AssetPromise.all(promises);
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
   * Install an already loaded resource at a URL or registered virtual path.
   * Used by editors which apply asset properties to an existing resource identity.
   * Does not destroy displaced objects or take ownership of their references.
   */
  replaceCachedResource(url: string, resource: EngineObject): void {
    if (resource.destroyed || resource.engine !== this.engine)
      throw new Error("Resource must belong to this live Engine");
    const path = this._getRemoteUrl(url);
    if (this._loadingPromises[path] !== undefined)
      throw new Error("Cannot replace a resource while its loader is running");
    const displaced = this._assetUrlPool[path] as EngineObject | undefined;
    if (displaced && this._assetPool[displaced.instanceId] === path) delete this._assetPool[displaced.instanceId];
    const previousPath = this._assetPool[resource.instanceId];
    if (previousPath && this._assetUrlPool[previousPath] === resource) delete this._assetUrlPool[previousPath];
    this._addAsset(path, resource);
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
    if (!url) {
      Utils.objectValues(this._loadingPromises).forEach((promise) => {
        promise.cancel();
      });
    } else if (typeof url === "string") {
      this._loadingPromises[this._getLoadingKey(url)]?.cancel();
    } else {
      for (let i = 0, n = url.length; i < n; i++) {
        this._loadingPromises[this._getLoadingKey(url[i])]?.cancel();
      }
    }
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

  private _downloadUrls?: ReadonlyMap<string, string>;
  private _prefetchedTextAssets?: ReadonlyMap<string, string>;
  private _prefetchedBinaryAssets?: ReadonlyMap<string, Uint8Array>;

  /** Map resolved resource URLs to shared download URLs. The original URLs identify decoded resources. */
  setDownloadUrls(urls: ReadonlyMap<string, string> | undefined): void {
    this._downloadUrls = urls;
  }

  /**
   * Registers an immutable read-only map of preloaded text assets keyed by resolved remote URL.
   * Only serves `"text"` and `"json"` requests whose resolved remote URL matches an entry;
   * dynamic/authored `blob:` URLs never match and continue to bypass this cache.
   */
  setPrefetchedTextAssets(assets: ReadonlyMap<string, string> | undefined): void {
    this._prefetchedTextAssets = assets;
  }

  /**
   * Registers an immutable read-only map of preloaded binary assets keyed by resolved remote URL.
   * Serves `"arraybuffer"`, `"text"`, and `"json"` requests whose resolved remote URL matches an entry;
   * `"arraybuffer"` returns an independent slice so callers/workers cannot mutate or detach the backing buffer.
   */
  setPrefetchedBinaryAssets(assets: ReadonlyMap<string, Uint8Array> | undefined): void {
    this._prefetchedBinaryAssets = assets;
  }

  /**
   * @internal
   */
  _requestByRemoteUrl<T>(url: string, config: RequestConfig): AssetPromise<T> {
    if (config.signal?.aborted) {
      const reason =
        config.signal.reason !== undefined
          ? config.signal.reason
          : new DOMException("This operation was aborted", "AbortError");
      return new AssetPromise<T>((_, reject) => reject(reason));
    }
    const preloaded = this._prefetchedTextAssets?.get(url);
    if (preloaded !== undefined) {
      if (config.type === "text") {
        return AssetPromise.resolve(preloaded as unknown as T);
      }
      if (config.type === "json") {
        try {
          return AssetPromise.resolve(JSON.parse(preloaded) as T);
        } catch {
          // Fall back to network request when cached JSON cannot be parsed.
        }
      }
    }
    const preloadedBinary = this._prefetchedBinaryAssets?.get(url);
    if (preloadedBinary !== undefined) {
      if (config.type === "arraybuffer") {
        return AssetPromise.resolve(preloadedBinary.slice().buffer as unknown as T);
      }
      if (config.type === "text") {
        return AssetPromise.resolve(new TextDecoder().decode(preloadedBinary) as unknown as T);
      }
      if (config.type === "json") {
        try {
          return AssetPromise.resolve(JSON.parse(new TextDecoder().decode(preloadedBinary)) as T);
        } catch {
          // Fall back to network request when cached JSON cannot be parsed.
        }
      }
    }
    return request(this._downloadUrls?.get(url) ?? url, config);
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
  _onSubAssetSuccess<T>(remoteAssetBaseURL: string, assetSubPath: string, value: T): void {
    const subAssetPromiseCallbacks = (this._subAssetPromiseCallbacks[remoteAssetBaseURL] ||= {});
    const subPromiseCallback = subAssetPromiseCallbacks[assetSubPath];
    if (subPromiseCallback) {
      subPromiseCallback.resolve!(value);
    } else {
      subAssetPromiseCallbacks[assetSubPath] = {
        resolvedValue: value
      };
    }
  }

  /**
   * @internal
   */
  _addAsset(path: string, asset: EngineObject): void {
    this._assetPool[asset.instanceId] = path;
    this._assetUrlPool[path] = asset;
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
    this._loadingPromises = null!;
    this._virtualPathResourceMap = null!;
    this._sources = new Map();
    this._downloadUrls = undefined;
    this._prefetchedTextAssets = undefined;
    this._prefetchedBinaryAssets = undefined;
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

    // Check cache
    const cacheObject = this._assetUrlPool[remoteAssetBaseURL];
    if (cacheObject) {
      return new AssetPromise((resolve) => {
        resolve(this._getResolveResource(cacheObject, paths) as T);
      });
    }

    const remoteAssetURL = this._getRemoteAssetURL(remoteAssetBaseURL, paths);

    // Check is loading
    const loadingPromises = this._loadingPromises;
    const loadingPromise = loadingPromises[remoteAssetURL];
    if (loadingPromise) {
      return new AssetPromise((resolve, reject, setTaskCompleteProgress, setTaskDetailProgress) => {
        loadingPromise
          .onProgress(setTaskCompleteProgress, setTaskDetailProgress)
          .then((resource: EngineObject) => {
            resolve(resource as T);
          })
          .catch((error: Error) => {
            reject(error);
          });
      });
    }

    // Check loader
    const loader = <Loader<T>>ResourceManager._loaders[item.type!];
    if (!loader) {
      throw `loader not found: ${item.type}`;
    }

    const subpackageName = virtualResourceEntry?.subpackageName;

    // Check sub asset
    if (queryPath) {
      // Check whether load main asset
      const mainPromise =
        loadingPromises[remoteAssetBaseURL] ||
        this._loadSubpackageAndMainAsset(loader, item, remoteAssetBaseURL, subpackageName);

      return this._createSubAssetPromiseCallback<T>(remoteAssetBaseURL, remoteAssetURL, queryPath, mainPromise);
    }

    return this._loadSubpackageAndMainAsset(loader, item, remoteAssetBaseURL, subpackageName);
  }

  // For adapter mini-game platform
  private _loadSubpackageAndMainAsset<T>(
    loader: Loader<T>,
    item: LoadItem,
    remoteAssetBaseURL: string,
    subpackageName: string | undefined
  ): AssetPromise<T> {
    return this._loadMainAsset(loader, item, remoteAssetBaseURL);
  }

  private _loadMainAsset<T>(loader: Loader<T>, item: LoadItem, remoteAssetBaseURL: string): AssetPromise<T> {
    const loadingPromises = this._loadingPromises;
    const load = loader.load(item, this);
    let promise = load;
    const params = item.params;
    if (params && samplerProperties.some((key) => params[key] !== undefined)) {
      promise = new AssetPromise<T>((resolve, reject, setComplete, setDetail, onCancel) => {
        onCancel(() => load.cancel());
        load
          .onProgress(setComplete, setDetail)
          .then((resource) => {
            // Apply authored sampler properties to decoded textures, including KTX2.
            if (resource instanceof Texture) {
              for (const key of samplerProperties) {
                if (params[key] !== undefined) Reflect.set(resource, key, params[key]);
              }
            }
            resolve(resource);
          })
          .catch(reject);
      });
    }
    loadingPromises[remoteAssetBaseURL] = promise;

    promise.then(
      (resource: T) => {
        if (loader.useCache) {
          this._addAsset(remoteAssetBaseURL, resource as EngineObject);
        }
        delete loadingPromises[remoteAssetBaseURL];
        this._releaseSubAssetPromiseCallback(remoteAssetBaseURL);
      },
      () => {
        delete loadingPromises[remoteAssetBaseURL];
        this._releaseSubAssetPromiseCallback(remoteAssetBaseURL);
      }
    );

    return promise;
  }

  private _createSubAssetPromiseCallback<T>(
    remoteAssetBaseURL: string,
    remoteAssetURL: string,
    assetSubPath: string,
    mainPromise: AssetPromise<unknown>
  ): AssetPromise<T> {
    const loadingPromises = this._loadingPromises;
    const subPromiseCallback = this._subAssetPromiseCallbacks[remoteAssetBaseURL]?.[assetSubPath];
    const resolvedValue = subPromiseCallback?.resolvedValue;

    // Already resolved
    if (resolvedValue) {
      return AssetPromise.resolve(resolvedValue);
    }

    // Pending
    const promise = new AssetPromise<T>((resolve, reject, setTaskCompleteProgress, setTaskDetailProgress) => {
      (this._subAssetPromiseCallbacks[remoteAssetBaseURL] ||= {})[assetSubPath] = {
        resolve,
        reject
      };

      // A loader may finish the main asset before its eager sub-asset notification reaches this callback.
      // Always resolve from the completed main asset as the authoritative fallback so callback cleanup cannot
      // strand a sub-asset request.
      mainPromise.onProgress(setTaskCompleteProgress, setTaskDetailProgress).then((resource) => {
        try {
          resolve(this._getResolveResource(resource, this._parseQueryPath(assetSubPath)) as T);
        } catch (error) {
          reject(error);
        }
      }, reject);
    });

    loadingPromises[remoteAssetURL] = promise;

    promise.then(
      () => {
        delete loadingPromises[remoteAssetURL];
      },
      () => delete loadingPromises[remoteAssetURL]
    );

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

  private _releaseSubAssetPromiseCallback(assetBaseURL: string): void {
    delete this._subAssetPromiseCallbacks[assetBaseURL];
  }

  // Virtual resource mapping

  /** @internal */
  _objectPool: { [key: string]: any } = Object.create(null);
  /** @internal */
  _virtualPathResourceMap: Record<VirtualPath, VirtualResource> = Object.create(null);

  /** @internal Transient input for loaders that can outlive a generated URL. */
  static readonly _virtualSource = Symbol("virtualSource");

  private _sources = new Map<string, { path: string; text: string }>();
  private _sharedSources = false;

  /** @internal Share immutable inputs until a mapping changes. */
  _captureVirtualSources(): ReadonlyMap<string, { path: string; text: string }> {
    this._sharedSources = true;
    return this._sources;
  }

  private _setVirtualSource(path: string, resource?: VirtualResource): void {
    const text = resource?.[ResourceManager._virtualSource];
    const previous = this._sources.get(path);
    if (previous?.text === text && (!previous || previous.path === resource?.path)) return;
    if (this._sharedSources) {
      this._sources = new Map(this._sources);
      this._sharedSources = false;
    }
    if (resource && text !== undefined) this._sources.set(path, { path: resource.path, text });
    else this._sources.delete(path);
  }

  /**
   * Register virtual asset paths and their load descriptors.
   * @remarks References inside runtime scenes and Prefabs can keep stable virtual paths while the backing URLs
   * are generated dynamically, such as object URLs created from a resource package.
   * @returns Remove these registrations, preserving any later replacements. Loaded resources are not destroyed.
   */
  registerVirtualResources(resources: readonly VirtualResource[]): () => void {
    resources.forEach((resource) => {
      this._setVirtualSource(resource.virtualPath, resource);
      this._virtualPathResourceMap[resource.virtualPath] = resource;
    });
    return () => {
      const virtualPathMap = this._virtualPathResourceMap;
      if (!virtualPathMap) return;
      for (const resource of resources) {
        if (virtualPathMap[resource.virtualPath] === resource) {
          this._setVirtualSource(resource.virtualPath);
          delete virtualPathMap[resource.virtualPath];
        }
      }
    };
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
      this._setVirtualSource(virtualPaths[i]);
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
  /** @internal Original text for references that may outlive their object URL. */
  readonly [ResourceManager._virtualSource]?: string;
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
    {
      // Already resolved
      resolvedValue?: T;
      // Pending
      resolve?: (value: T) => void;
      reject?: (reason: any) => void;
    }
  >
>;

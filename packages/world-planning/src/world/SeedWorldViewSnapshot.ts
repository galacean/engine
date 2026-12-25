import { snapshotPixelIdentity } from "./SnapshotSurfaceEncoding";
import {
  SNAPSHOT_DIRECTORY,
  snapshotError,
  type SnapshotPickInput
} from "@galacean/engine-ai-chat/ai-chat/agent-snapshots";
import type { PhotoImage } from "./SeedWorldPhotoImage";
import {
  afterImageReclamation,
  ImageResourceBudget,
  validateImage,
  type ConversationImageResources
} from "@galacean/engine-ai-chat/ai-chat/image-resources";
import { SEED_WORLD_PHOTO_CONFIG } from "./SeedWorldPhotoConfig";
import { DEFAULT_PHOTO_INK } from "./SeedWorldPhotoPalette";
import { AgentValueError, toAgentValue } from "@galacean/engine-ai-chat/ai-chat/agent-values";
import type { AgentValue, AgentViewImage, AgentViewObservation } from "@galacean/engine-ai-chat/ai-chat/agent-types";
import type {
  RuntimeAuthoringIdentity,
  RuntimePickIdentity
} from "@galacean/engine-runtime-editor/runtime-inspection/runtime-scene-inspection";

/** Session-scoped Engine identities, never authoring or business IDs. */
export type ViewRef = RuntimePickIdentity;

export interface ViewEntityTreeNode {
  entityId: number;
  /** Direct parent outside the returned tree, if the branch is incomplete. */
  parentId?: number;
  name: string;
  components?: string[];
  authoring?: RuntimeAuthoringIdentity;
  children?: ViewEntityTreeNode[];
}

export interface ViewPoint {
  x: number;
  y: number;
}
/** Coordinates are pixels of the returned image, top-left origin. */
export type ViewRegion =
  | { kind: "polygon"; points: ViewPoint[] }
  | { kind: "stroke"; points: ViewPoint[]; radius: number };
/** Freehand visual hints, never a geometric selection or an object list. */
export interface ViewAnnotation {
  points: ViewPoint[];
  width: number;
  /** Opaque sRGB hex; no alpha channel. */
  color: string;
}
export interface ViewHit {
  ref: ViewRef;
  /** Frozen surface position, not a validated placement point. */
  estimatedPosition?: [number, number, number];
}
export type ViewCaptureMetadata = {
  capturedAt: string;
  viewer: {
    position: number[];
    forward: number[];
    verticalFovDegrees?: number;
    horizontalFovDegrees?: number;
  };
};
export interface ViewFrame {
  image: PhotoImage;
  /** Pose and time of the captured color frame, preserved across attachment exports. */
  metadata?: ViewCaptureMetadata;
  width: number;
  height: number;
  /** Frozen GPU identity texture; no CPU full-image cache or historical scene graph. */
  identities: ViewIdentityBuffer;
  /** Optional deferred identity capture hook awaited before exporting or unfreezing the view. */
  ensureIdentities?: () => Promise<void>;
  /** Synchronous check for whether deferred identity capture has already settled. */
  hasIdentities?: () => boolean;
}
export interface ViewIdentityBuffer {
  readonly identityBits: number;
  estimatedPosition(pixels: Uint8Array, offset: number, x: number, y: number): [number, number, number] | undefined;
  readonly byteLength: number;
  /** Engine RT pixels use the same top-left convention as the delivered photo. */
  read(x: number, y: number, width: number, height: number): Uint8Array;
  resolve(id: number): ViewRef | undefined;
  dispose(): void;
}
export const decodeViewIdentity = snapshotPixelIdentity;

export interface ViewFilter {
  componentTypes?: string[];
}
export interface RegionItem extends ViewHit {
  visiblePixels: number;
  /** Visible bounding box in image pixels [minX, minY, maxX, maxY], top-left origin. */
  screenBounds: [number, number, number, number];
  /** Mean visible pixel center in image pixels [x, y], top-left origin. */
  screenCenter: [number, number];
}
export interface ViewAttachment {
  snapshotId: string;
  annotations: ViewAnnotation[];
}

function quantizeAnnotationCoord(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 + 0 : value;
}

function viewRefKey(ref: ViewRef): string {
  return `${ref.entityId}\0${ref.componentId}\0${ref.componentType}\0${ref.instanceIndex ?? ""}\0${ref.instanceKey ?? ""}`;
}

function stripRefEntityPath(ref: ViewRef): Omit<ViewRef, "entityPath"> {
  if (!ref.entityPath) return ref;
  const { entityPath: _, ...rest } = ref;
  return rest;
}

/** Merge the ancestry captured for the hits into a pruned scene tree. */
export function buildViewEntityTree(refs: readonly ViewRef[]): ViewEntityTreeNode[] {
  const byId = new Map<number, { node: ViewEntityTreeNode; parentId?: number }>();
  const roots: ViewEntityTreeNode[] = [];
  for (const ref of refs) {
    let parentId: number | undefined;
    for (const step of ref.entityPath ?? []) {
      const existing = byId.get(step.entityId);
      const knownParentId = parentId ?? step.parentId;
      if (existing) {
        existing.parentId ??= knownParentId;
      } else {
        const node = {
          entityId: step.entityId,
          name: step.name,
          ...(step.components.length ? { components: [...step.components] } : {}),
          ...(step.authoring ? { authoring: step.authoring } : {})
        };
        byId.set(step.entityId, { node, parentId: knownParentId });
      }
      parentId = step.entityId;
    }
  }
  for (const { node, parentId } of byId.values()) {
    const parent = parentId === undefined ? undefined : byId.get(parentId)?.node;
    if (parent) {
      (parent.children ??= []).push(node);
    } else {
      if (parentId !== undefined) node.parentId = parentId;
      roots.push(node);
    }
  }
  return roots;
}

export function createViewAnnotation(points: ViewPoint[], scale = 1, color = DEFAULT_PHOTO_INK): ViewAnnotation {
  if (!points.length) throw new Error("Empty annotation");
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error("Invalid annotation color");
  const rawWidth = 3 * scale;
  const quantizedWidth = Number.isFinite(rawWidth) ? Math.round(rawWidth * 100) / 100 || rawWidth : rawWidth;
  return {
    points: points.map((p) => ({ x: quantizeAnnotationCoord(p.x), y: quantizeAnnotationCoord(p.y) })),
    width: quantizedWidth,
    color
  };
}

/** Rasterize the exact declared mask, including self-intersections (even/odd). */
export function rasterizeViewRegion(
  region: ViewRegion,
  width: number,
  height: number,
  imageWidth: number,
  imageHeight: number
): Uint8Array {
  if (
    !region.points.length ||
    region.points.some(
      (p) =>
        !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > imageWidth || p.y > imageHeight
    )
  )
    throw new Error("Invalid image coordinates");
  if (region.kind === "polygon" && region.points.length < 3) throw new Error("Polygon needs three points");
  if (region.kind === "stroke" && (!Number.isFinite(region.radius) || region.radius <= 0))
    throw new Error("Invalid brush radius");
  const mask = new Uint8Array(width * height),
    points = region.points;
  if (region.kind === "polygon") {
    const intersections: number[] = [];
    for (let y = 0; y < height; y++) {
      const py = ((y + 0.5) * imageHeight) / height;
      intersections.length = 0;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[j]!,
          b = points[i]!;
        if (a.y > py !== b.y > py) intersections.push(a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
      intersections.sort((a, b) => a - b);
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        const start = Math.max(0, Math.ceil((intersections[i]! * width) / imageWidth - 0.5));
        const end = Math.min(width, Math.ceil((intersections[i + 1]! * width) / imageWidth - 0.5));
        if (end > start) mask.fill(1, y * width + start, y * width + end);
      }
    }
  } else {
    const r = region.radius;
    for (let i = 0; i < points.length; i++) {
      const a = points[Math.max(0, i - 1)]!,
        b = points[i]!;
      const x0 = Math.max(0, Math.floor(((Math.min(a.x, b.x) - r) * width) / imageWidth));
      const x1 = Math.min(width, Math.ceil(((Math.max(a.x, b.x) + r) * width) / imageWidth));
      const y0 = Math.max(0, Math.floor(((Math.min(a.y, b.y) - r) * height) / imageHeight));
      const y1 = Math.min(height, Math.ceil(((Math.max(a.y, b.y) + r) * height) / imageHeight));
      const dx = b.x - a.x,
        dy = b.y - a.y,
        len2 = dx * dx + dy * dy;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const px = ((x + 0.5) * imageWidth) / width - a.x,
            py = ((y + 0.5) * imageHeight) / height - a.y;
          const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
          if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= r * r) mask[y * width + x] = 1;
        }
    }
  }
  return mask;
}

/** Owns frozen GPU observations; only requested pixels cross the GPU/CPU boundary. */
type ImageVersion = {
  key: string;
  annotations: ViewAnnotation[];
  image?: AgentViewImage;
  pending?: Promise<AgentViewImage>;
  used: boolean;
  leases: number;
  release?: () => void;
};
type SnapshotEntry = {
  frame: ViewFrame;
  state: string;
  pins: number;
  lastAccess: number;
  lastUsedTurn: number | null;
  versions: Map<string, ImageVersion>;
  release(): void;
};

export class SeedWorldViewSnapshots implements ConversationImageResources {
  private readonly frames = new Map<string, SnapshotEntry>();
  private serial = 0;
  private disposed = false;
  private readonly session = crypto.randomUUID();
  readonly budget: ImageResourceBudget;
  private turn = 0;
  private access = 0;
  readonly maxPhotos: number;
  private readonly attachments = new Map<string, { attachment: ViewAttachment; imagePath: string }>();
  constructor(
    private readonly captureFrame: (
      signal?: AbortSignal,
      budget?: ImageResourceBudget
    ) => ViewFrame | Promise<ViewFrame>,
    private readonly currentState: () => string,
    private readonly options: { maxPhotos?: number; memoryLimit?: number } = {}
  ) {
    this.maxPhotos = options.maxPhotos ?? SEED_WORLD_PHOTO_CONFIG.maxPhotos;
    if (!Number.isSafeInteger(this.maxPhotos) || this.maxPhotos < 1 || this.maxPhotos > 32)
      throw new Error("maxPhotos must be an integer from 1 to 32");
    this.budget = new ImageResourceBudget(options.memoryLimit, (bytes) => {
      const candidates = [...this.frames].filter(
        ([, entry]) => entry.pins === 0 && ![...entry.versions.values()].some((v) => v.pending || v.leases)
      );
      candidates.sort((a, b) => a[1].lastAccess - b[1].lastAccess);
      let pendingIdentityBytes = 0;
      for (const [id, entry] of candidates) {
        if (this.budget.stats.total - pendingIdentityBytes + bytes <= this.budget.limit) break;
        pendingIdentityBytes += entry.frame.identities.byteLength;
        this.drop(id);
      }
      return pendingIdentityBytes > 0;
    });
  }

  capture(signal?: AbortSignal): Promise<{ snapshotId: string; imagePath: string; image: PhotoImage }> {
    return afterImageReclamation(() => this.captureOnce(signal));
  }
  private async captureOnce(
    signal?: AbortSignal
  ): Promise<{ snapshotId: string; imagePath: string; image: PhotoImage }> {
    signal?.throwIfAborted();
    if (this.disposed) throw new Error("Snapshot store is disposed");
    const frame = await this.captureFrame(signal, this.budget);
    return this.retainFrame(frame, signal);
  }
  private retainFrame(
    frame: ViewFrame,
    signal?: AbortSignal
  ): { snapshotId: string; imagePath: string; image: PhotoImage } {
    if (this.disposed || signal?.aborted) {
      frame.identities.dispose();
      frame.image.dispose();
      signal?.throwIfAborted();
      throw new Error("Snapshot store is disposed");
    }
    const snapshotId = `view-${this.session}-${++this.serial}`;
    let release: () => void;
    try {
      release = this.budget.reserve("identity", frame.identities.byteLength);
    } catch (error) {
      frame.identities.dispose();
      frame.image.dispose();
      throw error;
    }
    const imagePath = `${SNAPSHOT_DIRECTORY}/${snapshotId}/original.jpg`;
    const entry: SnapshotEntry = {
      frame,
      state: this.currentState(),
      pins: 0,
      lastAccess: ++this.access,
      lastUsedTurn: null,
      versions: new Map([[imagePath, { key: "[]", annotations: [], used: false, leases: 0 }]]),
      release
    };
    this.frames.set(snapshotId, entry);
    this.prune(snapshotId);
    return { snapshotId, imagePath, image: frame.image };
  }
  async snapshot(signal: AbortSignal): Promise<AgentViewObservation> {
    const shot = await this.capture(signal);
    const entry = this.get(shot.snapshotId);
    const version = entry.versions.get(shot.imagePath)!;
    const release = this.pin(shot.snapshotId);
    try {
      const image = await this.exportVersion(entry, version);
      signal.throwIfAborted();
      version.used = true;
      entry.lastUsedTurn = this.turn;
      entry.lastAccess = ++this.access;
      return {
        imagePath: shot.imagePath,
        image,
        metadata: this.attachmentMetadata({ snapshotId: shot.snapshotId, annotations: [] }, false)
      };
    } finally {
      release();
    }
  }
  *paths(): Iterable<string> {
    for (const entry of this.frames.values())
      for (const [path, version] of entry.versions) if (version.image) yield path;
  }
  pick(input: SnapshotPickInput): AgentValue {
    const { id, entry } = this.findImage(input.file_path);
    const release = this.pin(id);
    try {
      const { entityTree, ...payload } = input.points
        ? (() => {
            const { snapshotId: _, hits, ...rest } = this.hitPoints(id, input.points);
            const refs = hits.flatMap((h) => (h.hit ? [h.hit.ref] : []));
            const entityTree = buildViewEntityTree(refs);
            return {
              ...rest,
              hits: hits.map((h) => (h.hit ? { ...h, hit: { ...h.hit, ref: stripRefEntityPath(h.hit.ref) } } : h)),
              entityTree
            };
          })()
        : (() => {
            const {
              snapshotId: _,
              items,
              ...rest
            } = this.queryRegion(id, input.region!, undefined, input.offset ?? 0, input.limit ?? 20);
            const entityTree = buildViewEntityTree(items.map((item) => item.ref));
            return {
              ...rest,
              items: items.map((item) => ({ ...item, ref: stripRefEntityPath(item.ref) })),
              entityTree
            };
          })();
      const response = {
        file_path: input.file_path,
        ...entry.frame.metadata,
        capturedWorldState: entry.state,
        queriedAt: new Date().toISOString(),
        ...payload
      };
      if (!entityTree.length) return toAgentValue(response);
      try {
        return toAgentValue({ ...response, entityTree });
      } catch (error) {
        if (!(error instanceof AgentValueError)) throw error;
        return toAgentValue({ ...response, entityTreeTruncated: true });
      }
    } finally {
      release();
    }
  }
  private findImage(path: string): { id: string; entry: SnapshotEntry; version: ImageVersion } {
    for (const [id, entry] of this.frames) {
      const version = entry.versions.get(path);
      if (version?.image) return { id, entry, version };
    }
    const prefix = `${SNAPSHOT_DIRECTORY}/view-${this.session}-`;
    const ordinal = path.startsWith(prefix) ? Number(path.slice(prefix.length).split("/")[0]) : NaN;
    if (
      Number.isSafeInteger(ordinal) &&
      ordinal > 0 &&
      ordinal <= this.serial &&
      !this.frames.has(`view-${this.session}-${ordinal}`)
    )
      throw snapshotError("SNAPSHOT_EXPIRED", "临时快照已过期，请重新拍摄并根据新图重新定位。");
    throw snapshotError("SNAPSHOT_NOT_FOUND", "找不到此快照路径，请使用 snapshot 或用户附图返回的完整路径。");
  }
  beginTurn(turn: number): void {
    this.turn = turn;
    this.prune();
  }
  resetConversation(): void {
    for (const entry of this.frames.values()) entry.lastUsedTurn = null;
    this.prune();
  }
  hasImage(imagePath: string): boolean {
    return [...this.frames.values()].some((entry) => !!entry.versions.get(imagePath)?.image);
  }
  acquireImage(imagePath: string): { observation: AgentViewObservation; release(): void } {
    const { id, entry, version } = this.findImage(imagePath);
    entry.lastUsedTurn = this.turn;
    entry.lastAccess = ++this.access;
    version.used = true;
    return {
      observation: {
        imagePath,
        image: { ...version.image! },
        metadata: this.attachmentMetadata(
          { snapshotId: id, annotations: version.annotations },
          version.annotations.length > 0
        )
      },
      release: this.pin(id)
    };
  }
  get diagnostics() {
    return toAgentValue(this.resourceStats);
  }
  get resourceStats() {
    return {
      ...this.budget.stats,
      turn: this.turn,
      snapshots: [...this.frames].map(([snapshotId, entry]) => ({
        snapshotId,
        pinned: this.attachments.has(snapshotId),
        leases: entry.pins - (this.attachments.has(snapshotId) ? 1 : 0),
        lastUsedTurn: entry.lastUsedTurn,
        imageVersions: entry.versions.size
      }))
    };
  }
  private get(id: string) {
    const entry = this.frames.get(id);
    if (!entry) {
      const ownId = id.startsWith(`view-${this.session}-`) && /^\d+$/.test(id.slice(`view-${this.session}-`.length));
      const code = ownId ? "SNAPSHOT_EXPIRED" : "SNAPSHOT_UNKNOWN";
      throw Object.assign(
        new Error(`${code}: Snapshot is unavailable. Capture a new snapshot and use its image path and coordinates.`),
        { code }
      );
    }
    return entry;
  }
  pin(id: string): () => void {
    const entry = this.get(id);
    entry.pins++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        entry.pins--;
        this.prune();
      }
    };
  }
  private prune(except?: string): void {
    for (const [id, entry] of this.frames) {
      if (id !== except && entry.pins === 0 && (entry.lastUsedTurn === null || this.turn - entry.lastUsedTurn > 2))
        this.drop(id);
    }
  }
  private drop(id: string): void {
    const entry = this.frames.get(id);
    this.frames.delete(id);
    if (!entry) return;
    entry.frame.identities.dispose();
    entry.frame.image.dispose();
    // Identity destruction may be deferred until the current engine frame ends.
    queueMicrotask(entry.release);
    for (const version of entry.versions.values()) version.release?.();
    entry.versions.clear();
  }
  hitPoints(id: string, points: ViewPoint[]) {
    const entry = this.get(id);
    entry.lastUsedTurn = this.turn;
    entry.lastAccess = ++this.access;
    const { frame, state } = entry;
    const releaseReadback = this.budget.reserve(
      "temporary",
      Math.min(points.length * 16 * 16 * 4, frame.width * frame.height * 4)
    );
    try {
      // Nearby pointers share one small readback. Dispersed points never force a full-frame read.
      const tiles = new Map<string, { pixels: Uint8Array; x: number; y: number; width: number }>();
      const hits = points.map((p) => {
        if (
          !Number.isFinite(p.x) ||
          !Number.isFinite(p.y) ||
          p.x < 0 ||
          p.y < 0 ||
          p.x >= frame.image.width ||
          p.y >= frame.image.height
        )
          return { status: "outside-image" as const, hit: null };
        const x = Math.floor((p.x * frame.width) / frame.image.width),
          y = Math.floor((p.y * frame.height) / frame.image.height);
        const tx = Math.floor(x / 16) * 16,
          ty = Math.floor(y / 16) * 16,
          key = `${tx}:${ty}`;
        let tile = tiles.get(key);
        if (!tile) {
          const width = Math.min(16, frame.width - tx),
            height = Math.min(16, frame.height - ty);
          tile = { pixels: frame.identities.read(tx, ty, width, height), x: tx, y: ty, width };
          tiles.set(key, tile);
        }
        const offset = ((y - tile.y) * tile.width + x - tile.x) * 4;
        const identity = decodeViewIdentity(tile.pixels, offset, frame.identities.identityBits);
        const ref = frame.identities.resolve(identity);
        return {
          status: ref ? ("hit" as const) : ("no-registered-hit" as const),
          hit: ref
            ? { ref: { ...ref }, estimatedPosition: frame.identities.estimatedPosition(tile.pixels, offset, x, y) }
            : null
        };
      });
      return { snapshotId: id, currentScene: state === this.currentState(), hits };
    } finally {
      releaseReadback();
    }
  }
  queryRegion(id: string, region: ViewRegion, filter?: ViewFilter, offset = 0, limit = 100) {
    const entry = this.get(id);
    entry.lastUsedTurn = this.turn;
    entry.lastAccess = ++this.access;
    const { frame, state } = entry;
    const releaseReadback = this.budget.reserve("temporary", frame.width * frame.height * 5);
    try {
      const mask = rasterizeViewRegion(region, frame.width, frame.height, frame.image.width, frame.image.height);
      let x0 = frame.width,
        y0 = frame.height,
        x1 = 0,
        y1 = 0,
        selectedPixels = 0,
        unregisteredPixels = 0;
      for (let i = 0; i < mask.length; i++)
        if (mask[i]) {
          const x = i % frame.width,
            y = Math.floor(i / frame.width);
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x + 1);
          y1 = Math.max(y1, y + 1);
          selectedPixels++;
        }
      const found = new Map<
        string,
        {
          key: string;
          ref: ViewRef;
          visiblePixels: number;
          minX: number;
          minY: number;
          maxX: number;
          maxY: number;
          sumX: number;
          sumY: number;
        }
      >();
      const width = x1 - x0;
      let pixels: Uint8Array | undefined;
      const resolved = new Map<number, { ref: ViewRef; key: string } | null>();
      if (selectedPixels) {
        pixels = frame.identities.read(x0, y0, width, y1 - y0);
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) {
            if (!mask[y * frame.width + x]) continue;
            const identity = decodeViewIdentity(pixels, ((y - y0) * width + x - x0) * 4, frame.identities.identityBits);
            let cached = resolved.get(identity);
            if (cached === undefined) {
              const ref = frame.identities.resolve(identity);
              cached = ref ? { ref, key: viewRefKey(ref) } : null;
              resolved.set(identity, cached);
            }
            if (!cached) {
              unregisteredPixels++;
              continue;
            }
            const { ref, key } = cached;
            if (filter?.componentTypes && !filter.componentTypes.includes(ref.componentType)) continue;
            const item = found.get(key);
            if (item) {
              item.visiblePixels++;
              if (x < item.minX) item.minX = x;
              if (y < item.minY) item.minY = y;
              if (x > item.maxX) item.maxX = x;
              if (y > item.maxY) item.maxY = y;
              item.sumX += x;
              item.sumY += y;
            } else {
              found.set(key, {
                key,
                ref: { ...ref },
                visiblePixels: 1,
                minX: x,
                minY: y,
                maxX: x,
                maxY: y,
                sumX: x,
                sumY: y
              });
            }
          }
      }
      const scaleX = frame.image.width / frame.width,
        scaleY = frame.image.height / frame.height;
      const sorted = [...found.values()].sort((a, b) => b.visiblePixels - a.visiblePixels);
      const page = sorted.slice(offset, offset + limit).map((entry) => ({
        ...entry,
        meanX: entry.sumX / entry.visiblePixels,
        meanY: entry.sumY / entry.visiblePixels,
        bestX: entry.minX,
        bestY: entry.minY,
        bestDistSq: Infinity
      }));
      if (pixels && page.length > 0) {
        const pageByKey = new Map(page.map((entry) => [entry.key, entry]));
        const targetByIdentity = new Map<number, (typeof page)[number]>();
        for (const [identity, cached] of resolved) {
          if (!cached) continue;
          const target = pageByKey.get(cached.key);
          if (target) targetByIdentity.set(identity, target);
        }
        let scanMinX = x1,
          scanMinY = y1,
          scanMaxX = x0,
          scanMaxY = y0;
        for (const entry of page) {
          if (entry.minX < scanMinX) scanMinX = entry.minX;
          if (entry.minY < scanMinY) scanMinY = entry.minY;
          if (entry.maxX > scanMaxX) scanMaxX = entry.maxX;
          if (entry.maxY > scanMaxY) scanMaxY = entry.maxY;
        }
        for (let y = scanMinY; y <= scanMaxY; y++)
          for (let x = scanMinX; x <= scanMaxX; x++) {
            if (!mask[y * frame.width + x]) continue;
            const target = targetByIdentity.get(
              decodeViewIdentity(pixels, ((y - y0) * width + x - x0) * 4, frame.identities.identityBits)
            );
            if (!target) continue;
            const dx = x - target.meanX,
              dy = y - target.meanY,
              distSq = dx * dx + dy * dy;
            if (distSq < target.bestDistSq) {
              target.bestDistSq = distSq;
              target.bestX = x;
              target.bestY = y;
            }
          }
      }
      const items: RegionItem[] = page.map(
        ({ ref, visiblePixels, minX, minY, maxX, maxY, meanX, meanY, bestX, bestY }) => {
          const estimatedPosition = pixels
            ? frame.identities.estimatedPosition(pixels, ((bestY - y0) * width + bestX - x0) * 4, bestX, bestY)
            : undefined;
          return {
            ref,
            ...(estimatedPosition !== undefined ? { estimatedPosition } : {}),
            visiblePixels,
            screenBounds: [
              quantizeAnnotationCoord(minX * scaleX),
              quantizeAnnotationCoord(minY * scaleY),
              quantizeAnnotationCoord((maxX + 1) * scaleX),
              quantizeAnnotationCoord((maxY + 1) * scaleY)
            ],
            screenCenter: [
              quantizeAnnotationCoord((meanX + 0.5) * scaleX),
              quantizeAnnotationCoord((meanY + 0.5) * scaleY)
            ]
          };
        }
      );
      return {
        snapshotId: id,
        currentScene: state === this.currentState(),
        items,
        matchedCount: sorted.length,
        selectedPixels,
        unregisteredPixels,
        complete: offset + items.length >= sorted.length,
        nextOffset: offset + items.length < sorted.length ? offset + items.length : undefined
      };
    } finally {
      releaseReadback();
    }
  }
  setAttachment(id: string, annotations: readonly ViewAnnotation[]): ViewAttachment {
    const original = this.get(id).frame.image;
    if (
      annotations.length > 64 ||
      annotations.some(
        (mark) =>
          !Number.isFinite(mark.width) ||
          mark.width <= 0 ||
          !/^#[0-9a-f]{6}$/i.test(mark.color) ||
          !mark.points.length ||
          mark.points.some(
            (p) =>
              !Number.isFinite(p.x) ||
              !Number.isFinite(p.y) ||
              p.x < 0 ||
              p.y < 0 ||
              p.x > original.width ||
              p.y > original.height
          )
      )
    )
      throw new Error("Invalid screenshot annotations");
    const attachment = structuredClone({ snapshotId: id, annotations: [...annotations] });
    // Bound local vector history independently of the model message budget.
    // Full points belong to immutable photo versions, never conversation references.
    toAgentValue(attachment);
    if (!this.attachments.has(id)) {
      if (this.attachments.size >= this.maxPhotos) throw new Error(`最多保留 ${this.maxPhotos} 张照片，请先扯掉一张。`);
    }
    const entry = this.get(id);
    const previous = this.attachments.get(id);
    const key = JSON.stringify(attachment.annotations);
    const same = [...entry.versions].find(([, version]) => version.key === key);
    const imagePath = same?.[0] ?? `${SNAPSHOT_DIRECTORY}/${id}/image-${crypto.randomUUID()}.jpg`;
    if (!same) entry.versions.set(imagePath, { key, annotations: attachment.annotations, used: false, leases: 0 });
    if (!previous) entry.pins++;
    this.attachments.set(id, { attachment, imagePath });
    this.pruneVersions(id, entry);
    return structuredClone(attachment);
  }
  removeAttachment(id: string): void {
    if (this.attachments.delete(id)) {
      const entry = this.get(id);
      entry.pins--;
      this.pruneVersions(id, entry);
      this.prune();
    }
  }
  clearAttachments(): void {
    for (const id of this.attachments.keys()) this.removeAttachment(id);
  }
  private attachmentMetadata(a: ViewAttachment, annotated: boolean) {
    const entry = this.get(a.snapshotId);
    return toAgentValue({
      ...entry.frame.metadata,
      imageWidth: entry.frame.image.width,
      imageHeight: entry.frame.image.height,
      queryTool: "pick",
      queryDeclarations: [
        "declare/editor/world/tools/runtime.entity.inspect.d.ts",
        "declare/editor/world/tools/runtime.component.query.d.ts",
        "declare/editor/world/tools/runtime.component.read.d.ts"
      ],
      queryInput: "Use this image path as pick.file_path. Provide points or region in image pixels, origin top-left.",
      capturedWorldState: entry.state,
      coverage: "registered-visible-surfaces",
      coordinateSpace: "image-pixels-top-left",
      imageAnnotation: annotated ? "colored freehand marks; queries use original pixels, never the ink" : "none",
      scope:
        "This image is already in context. Freehand marks are visual hints, not object selections. Interpret the image, marks and user text together to identify the intended location or object. A mark does not automatically define a filled region. When picking a placement spot inside a broad mark that spans multiple depths, water or obstacles, batch multiple candidate open-ground pixels in one pick.points call rather than probing one point per turn."
    });
  }
  private pruneVersions(id: string, entry: SnapshotEntry): void {
    const current = this.attachments.get(id)?.imagePath;
    for (const [imagePath, version] of entry.versions) {
      if (imagePath !== current && !version.used && !version.leases && !version.pending) {
        version.release?.();
        entry.versions.delete(imagePath);
      }
    }
  }
  hasIdentities(id: string): boolean {
    const entry = this.frames.get(id);
    if (!entry?.frame.ensureIdentities) return true;
    return entry.frame.hasIdentities ? entry.frame.hasIdentities() : false;
  }
  async ensureIdentities(id: string): Promise<void> {
    const entry = this.frames.get(id);
    if (!entry?.frame.ensureIdentities) return;
    await entry.frame.ensureIdentities();
  }
  private async exportVersion(entry: SnapshotEntry, version: ImageVersion): Promise<AgentViewImage> {
    if (version.image) return version.image;
    if (!version.pending) {
      version.pending = afterImageReclamation(async () => {
        if (entry.frame.ensureIdentities) {
          await entry.frame.ensureIdentities();
          if (this.disposed) throw new Error("Snapshot store is disposed");
        }
        const image = await entry.frame.image.export(version.annotations);
        if (this.disposed) throw new Error("Snapshot store is disposed");
        validateImage(image);
        version.release = this.budget.reserve("image", image.blob.size);
        version.image = image;
        return image;
      }).finally(() => {
        version.pending = undefined;
      });
    }
    return version.pending;
  }
  /** Freeze versions immediately; exporting is explicit and occurs only at the send boundary. */
  acquireAttachments():
    | {
        references: { imagePath: string; metadata: AgentViewObservation["metadata"] }[];
        currentSnapshotIds(): string[];
        export(): Promise<AgentViewObservation[]>;
        release(): void;
      }
    | undefined {
    if (!this.attachments.size) return;
    const selected = [...this.attachments.values()]
      .map(({ attachment, imagePath }) => {
        const entry = this.get(attachment.snapshotId),
          version = entry.versions.get(imagePath)!;
        const metadata = this.attachmentMetadata(attachment, version.annotations.length > 0);
        return { entry, version, attachment, imagePath, metadata, id: attachment.snapshotId };
      })
      .map((item) => {
        // Validate every image before acquiring any task ownership.
        item.version.leases++;
        return { ...item, unpin: this.pin(item.id) };
      });
    let released = false;
    return {
      references: selected.map(({ imagePath, metadata }) => ({ imagePath, metadata })),
      // Reopening or editing republishes the attachment. A finished input may only remove
      // the exact attachment it acquired, even if the user later restores identical strokes.
      currentSnapshotIds: () =>
        selected
          .filter(({ id, attachment }) => this.attachments.get(id)?.attachment === attachment)
          .map(({ id }) => id),
      export: async () => {
        if (released || this.disposed) throw new Error("Screenshot submission was released");
        // Each in-flight export keeps its snapshot alive even if its submission is cancelled.
        const leases = selected.map(({ id }) => this.pin(id));
        try {
          const observations: AgentViewObservation[] = [];
          // Bound temporary GPU/CPU peak when several photos are attached.
          for (const item of selected) {
            const image = await this.exportVersion(item.entry, item.version);
            if (released || this.disposed) throw new Error("Screenshot submission was released");
            observations.push({
              imagePath: item.imagePath,
              metadata: structuredClone(item.metadata),
              image: { ...image }
            });
          }
          return observations;
        } finally {
          for (const release of leases) release();
          for (const item of selected) this.pruneVersions(item.id, item.entry);
        }
      },
      release: () => {
        if (released) return;
        released = true;
        for (const item of selected) {
          item.version.leases--;
          item.unpin();
          this.pruneVersions(item.id, item.entry);
        }
      }
    };
  }

  dispose(): void {
    this.disposed = true;
    this.attachments.clear();
    for (const id of this.frames.keys()) this.drop(id);
  }
}

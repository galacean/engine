## Installation

To install, use:

```sh
npm install @galacean/engine-physics-physx
```

This will allow you to import engine entirely using:

```javascript
import * as PHYSICS_PHYSX from "@galacean/engine-physics-physx";
```

or individual classes using:

```javascript
import { PhysXPhysics } from "@galacean/engine-physics-physx";
```

## Usage

```typescript
import { WebGLEngine } from "@galacean/engine";
import { PhysXPhysics } from "@galacean/engine-physics-physx";

const engine = await WebGLEngine.create({ canvas: "canvas-id", physics: new PhysXPhysics() });
engine.run();
```

The package bundles the shared PhysX JavaScript glue and loads `.wasm` binaries from the adjacent `libs/` directory by default. A classic worker loading UMD from another directory via `importScripts()` supplies the `.wasm` URL explicitly. See the [runtime paths and worker options](https://github.com/galacean/engine/blob/dev/2.0/docs/en/physics/overall.mdx). In 2.0, npm mirror URLs use `@galacean/engine-physics-physx/dist/libs/*.wasm`. The Galacean CDN serves the binaries at `<version>/libs/*.wasm`.

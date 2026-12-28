## Installation

```sh
npm install @galacean/engine @galacean/engine-physics-physx
```

## Usage

Pass a PhysX instance when creating the engine. Replace `canvas-id` with your canvas element's ID.

```typescript
import { WebGLEngine } from "@galacean/engine";
import { PhysXPhysics } from "@galacean/engine-physics-physx";

const engine = await WebGLEngine.create({
  canvas: "canvas-id",
  physics: new PhysXPhysics()
});
engine.run();
```

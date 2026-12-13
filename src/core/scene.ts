import type { ModelObject, PrimitiveKind, SceneData, Vec3 } from './types';
import { cloneScene, vec3 } from './types';

export const primitiveLabels: Record<Exclude<PrimitiveKind, 'mesh'>, string> = {
  box: 'Box',
  sphere: 'Sphere',
  cylinder: 'Cylinder',
  cone: 'Cone',
  torus: 'Torus',
  plane: 'Plane'
};

let nextId = 1;
export function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `mokei-${Date.now().toString(36)}-${nextId++}`;
}

export function createPrimitive(kind: Exclude<PrimitiveKind, 'mesh'>, index = 1): ModelObject {
  return {
    id: createId(),
    name: `${primitiveLabels[kind]} ${index}`,
    kind,
    color: '#8ab4f8',
    position: vec3(),
    rotation: vec3(),
    scale: vec3(1, 1, 1)
  };
}

export function emptyScene(): SceneData {
  return { version: 1, objects: [] };
}

export function sampleScene(): SceneData {
  const box = createPrimitive('box', 1);
  box.position = vec3(0, 0.5, 0);
  box.color = '#8ab4f8';
  const cylinder = createPrimitive('cylinder', 1);
  cylinder.position = vec3(1.6, 0.5, 0);
  cylinder.color = '#f8b48a';
  const sphere = createPrimitive('sphere', 1);
  sphere.position = vec3(-1.6, 0.5, 0);
  sphere.color = '#9ff0c3';
  return { version: 1, objects: [box, cylinder, sphere] };
}


function sameVec(a: Vec3, b: Vec3): boolean {
  return Object.is(a.x, b.x) && Object.is(a.y, b.y) && Object.is(a.z, b.z);
}

function sameGeometry(a: ModelObject, b: ModelObject): boolean {
  if (a.geometry === b.geometry) return true;
  if (!a.geometry || !b.geometry) return !a.geometry && !b.geometry;
  return a.geometry.positions === b.geometry.positions && a.geometry.indices === b.geometry.indices;
}

function sameScene(a: SceneData, b: SceneData): boolean {
  if (a.objects.length !== b.objects.length) return false;
  for (let i = 0; i < a.objects.length; i++) {
    const left = a.objects[i];
    const right = b.objects[i];
    if (left.id !== right.id || left.name !== right.name || left.kind !== right.kind || left.color !== right.color) return false;
    if (!sameVec(left.position, right.position) || !sameVec(left.rotation, right.rotation) || !sameVec(left.scale, right.scale)) return false;
    if (!sameGeometry(left, right)) return false;
  }
  return true;
}

export interface HistoryState {
  past: SceneData[];
  future: SceneData[];
}

export class SceneStore {
  scene: SceneData;
  selectedId: string | null = null;
  private history: HistoryState = { past: [], future: [] };
  private listeners = new Set<() => void>();
  readonly limit = 50;

  constructor(scene: SceneData = sampleScene()) {
    this.scene = cloneScene(scene);
    this.selectedId = this.scene.objects[0]?.id ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    for (const listener of this.listeners) listener();
  }

  select(id: string | null): void {
    this.selectedId = id;
    this.notify();
  }

  get selected(): ModelObject | null {
    return this.scene.objects.find((object) => object.id === this.selectedId) ?? null;
  }

  get canUndo(): boolean {
    return this.history.past.length > 0;
  }

  get canRedo(): boolean {
    return this.history.future.length > 0;
  }

  replaceScene(scene: SceneData, selectFirst = true): void {
    this.commit((draft) => {
      draft.objects = cloneScene(scene).objects;
    });
    if (selectFirst) this.selectedId = this.scene.objects[0]?.id ?? null;
    this.notify();
  }

  commit(mutator: (draft: SceneData) => void): void {
    const before = this.scene;
    const after = cloneScene(this.scene);
    mutator(after);
    if (sameScene(before, after)) return;
    this.history.past.push(before);
    if (this.history.past.length > this.limit) this.history.past.shift();
    this.history.future = [];
    this.scene = after;
    this.notify();
  }

  addPrimitive(kind: Exclude<PrimitiveKind, 'mesh'>): ModelObject {
    const count = this.scene.objects.filter((object) => object.kind === kind).length + 1;
    const object = createPrimitive(kind, count);
    object.position.y = kind === 'plane' ? 0 : 0.5;
    this.commit((draft) => {
      draft.objects.push(object);
    });
    this.selectedId = object.id;
    this.notify();
    return object;
  }

  updateObject(id: string, patch: Partial<Omit<ModelObject, 'id'>>): void {
    this.commit((draft) => {
      const index = draft.objects.findIndex((object) => object.id === id);
      if (index >= 0) draft.objects[index] = { ...draft.objects[index], ...patch };
    });
  }

  duplicateSelected(): void {
    const selected = this.selected;
    if (!selected) return;
    const copy = cloneScene({ version: 1, objects: [selected] }).objects[0];
    copy.id = createId();
    copy.name = `${copy.name} Copy`;
    copy.position = { ...copy.position, x: copy.position.x + 0.6 };
    this.commit((draft) => {
      draft.objects.push(copy);
    });
    this.selectedId = copy.id;
    this.notify();
  }

  deleteSelected(): void {
    const id = this.selectedId;
    if (!id) return;
    this.commit((draft) => {
      draft.objects = draft.objects.filter((object) => object.id !== id);
    });
    this.selectedId = this.scene.objects[0]?.id ?? null;
    this.notify();
  }

  undo(): boolean {
    const previous = this.history.past.pop();
    if (!previous) return false;
    this.history.future.push(this.scene);
    this.scene = previous;
    if (this.selectedId && !this.scene.objects.some((object) => object.id === this.selectedId)) {
      this.selectedId = this.scene.objects[0]?.id ?? null;
    }
    this.notify();
    return true;
  }

  redo(): boolean {
    const next = this.history.future.pop();
    if (!next) return false;
    this.history.past.push(this.scene);
    if (this.history.past.length > this.limit) this.history.past.shift();
    this.scene = next;
    if (this.selectedId && !this.scene.objects.some((object) => object.id === this.selectedId)) {
      this.selectedId = this.scene.objects[0]?.id ?? null;
    }
    this.notify();
    return true;
  }

  historyDepth(): number {
    return this.history.past.length;
  }
}

export function validateObject(raw: unknown): ModelObject | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const maxFloat32Magnitude = 3.4028234663852886e38;
  const readVec = (input: unknown, fallback: Vec3): Vec3 | null => {
    if (input === undefined) return fallback;
    if (!input || typeof input !== 'object') return null;
    const record = input as Record<string, unknown>;
    const x = Number(record.x);
    const y = Number(record.y);
    const z = Number(record.z);
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
      && Math.abs(x) <= maxFloat32Magnitude && Math.abs(y) <= maxFloat32Magnitude && Math.abs(z) <= maxFloat32Magnitude
      ? { x, y, z }
      : null;
  };
  const kind = typeof value.kind === 'string' && ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'mesh'].includes(value.kind)
    ? (value.kind as PrimitiveKind)
    : null;
  if (!kind || typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  const color = typeof value.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.color) ? value.color : '#8ab4f8';
  const position = readVec(value.position, vec3());
  const rotation = readVec(value.rotation, vec3());
  const scale = readVec(value.scale, vec3(1, 1, 1));
  if (!position || !rotation || !scale) return null;
  const object: ModelObject = {
    id: value.id,
    name: value.name.slice(0, 120),
    kind,
    color,
    position,
    rotation,
    scale
  };
  if (kind === 'mesh') {
    const geometry = value.geometry as Record<string, unknown> | undefined;
    if (!geometry || !Array.isArray(geometry.positions) || !Array.isArray(geometry.indices)) return null;
    const positionsRaw = geometry.positions;
    const indicesRaw = geometry.indices;
    if (positionsRaw.length === 0 || positionsRaw.length % 3 !== 0) return null;
    if (indicesRaw.length === 0 || indicesRaw.length % 3 !== 0) return null;
    let positionsNeedCopy = false;
    for (const input of positionsRaw) {
      const n = Number(input);
      if (!Number.isFinite(n) || Math.abs(n) > maxFloat32Magnitude) return null;
      if (typeof input !== 'number') positionsNeedCopy = true;
    }
    let indicesNeedCopy = false;
    const vertexCount = positionsRaw.length / 3;
    for (const input of indicesRaw) {
      const n = Number(input);
      if (!Number.isInteger(n) || n < 0 || n >= vertexCount) return null;
      if (typeof input !== 'number') indicesNeedCopy = true;
    }
    const positions = positionsNeedCopy ? positionsRaw.map(Number) : positionsRaw as number[];
    const indices = indicesNeedCopy ? indicesRaw.map(Number) : indicesRaw as number[];
    object.geometry = { positions, indices };
  }
  return object;
}

export function validateScene(raw: unknown): SceneData | null {
  if (!raw || typeof raw !== 'object') return null;
  const objectsRaw = (raw as Record<string, unknown>).objects;
  if (!Array.isArray(objectsRaw)) return null;
  const objects = objectsRaw.map(validateObject);
  if (objects.some((object) => object === null)) return null;
  const ids = new Set(objects.map((object) => object!.id));
  if (ids.size !== objects.length) return null;
  return { version: 1, objects: objects as ModelObject[] };
}

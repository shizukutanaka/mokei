export type PrimitiveKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus' | 'plane' | 'mesh';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface MeshGeometryData {
  positions: number[];
  indices: number[];
}

export interface ModelObject {
  id: string;
  name: string;
  kind: PrimitiveKind;
  color: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  geometry?: MeshGeometryData;
}

export interface SceneData {
  version: 1;
  objects: ModelObject[];
}

export interface ProjectFile {
  format: 'mokei-project';
  version: 1;
  scene: SceneData;
}

export type ImportFormat = 'glb' | 'obj' | 'stl' | 'project';
export type ExportFormat = 'glb' | 'obj' | 'stl';

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });

export function cloneScene(scene: SceneData): SceneData {
  return {
    version: 1,
    objects: scene.objects.map((object) => ({
      ...object,
      position: { ...object.position },
      rotation: { ...object.rotation },
      scale: { ...object.scale },
      geometry: object.geometry
        ? { positions: object.geometry.positions, indices: object.geometry.indices }
        : undefined
    }))
  };
}

export function finiteVec3(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

export function nearlyEqual(a: number, b: number, epsilon = 1e-4): boolean {
  return Math.abs(a - b) <= epsilon;
}

export function vec3NearlyEqual(a: Vec3, b: Vec3, epsilon = 1e-4): boolean {
  return nearlyEqual(a.x, b.x, epsilon) && nearlyEqual(a.y, b.y, epsilon) && nearlyEqual(a.z, b.z, epsilon);
}

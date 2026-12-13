import * as THREE from 'three';
import type { MeshGeometryData, ModelObject, SceneData, Vec3 } from './types';

export function createPrimitiveGeometry(kind: Exclude<ModelObject['kind'], 'mesh'>): THREE.BufferGeometry {
  switch (kind) {
    case 'box':
      return new THREE.BoxGeometry(1, 1, 1);
    case 'sphere':
      return new THREE.SphereGeometry(0.5, 16, 10);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
    case 'cone':
      return new THREE.ConeGeometry(0.5, 1, 16);
    case 'torus':
      return new THREE.TorusGeometry(0.5, 0.16, 10, 24);
    case 'plane':
      return new THREE.PlaneGeometry(1, 1);
  }
}

export function geometryFromData(data: MeshGeometryData, computeNormals = true): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setIndex(data.indices);
  if (computeNormals) geometry.computeVertexNormals();
  return geometry;
}

export function geometryToData(geometry: THREE.BufferGeometry): MeshGeometryData {
  const position = geometry.getAttribute('position');
  const positions = new Array<number>(position.count * 3);
  for (let i = 0, write = 0; i < position.count; i++) {
    positions[write++] = position.getX(i);
    positions[write++] = position.getY(i);
    positions[write++] = position.getZ(i);
  }
  const indexCount = geometry.index ? geometry.index.count : position.count;
  const indices = new Array<number>(indexCount);
  if (geometry.index) {
    for (let i = 0; i < geometry.index.count; i++) indices[i] = geometry.index.getX(i);
  } else {
    for (let i = 0; i < position.count; i++) indices[i] = i;
  }
  return { positions, indices };
}

const primitiveGeometryCache = new Map<Exclude<ModelObject['kind'], 'mesh'>, THREE.BufferGeometry>();

export function sharedPrimitiveGeometry(kind: Exclude<ModelObject['kind'], 'mesh'>): THREE.BufferGeometry {
  let geometry = primitiveGeometryCache.get(kind);
  if (!geometry) {
    geometry = createPrimitiveGeometry(kind);
    primitiveGeometryCache.set(kind, geometry);
  }
  return geometry;
}

export function meshGeometry(object: ModelObject, computeNormals = true): THREE.BufferGeometry {
  if (object.kind === 'mesh') {
    if (!object.geometry) throw new Error(`mesh object ${object.name} has no geometry`);
    return geometryFromData(object.geometry, computeNormals);
  }
  return sharedPrimitiveGeometry(object.kind);
}

export function applyObjectTransform(target: THREE.Object3D, object: ModelObject): void {
  target.position.set(object.position.x, object.position.y, object.position.z);
  target.rotation.set(object.rotation.x, object.rotation.y, object.rotation.z, 'XYZ');
  target.scale.set(object.scale.x, object.scale.y, object.scale.z);
  target.updateMatrix();
  target.updateMatrixWorld(true);
}

export function objectToMesh(object: ModelObject): THREE.Mesh {
  const mesh = new THREE.Mesh(
    meshGeometry(object),
    new THREE.MeshLambertMaterial({
      color: object.color,
      side: object.kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide
    })
  );
  mesh.name = object.name;
  mesh.userData.mokeiId = object.id;
  mesh.userData.mokeiKind = object.kind;
  mesh.userData.geometryPositions = object.geometry?.positions;
  mesh.userData.geometryIndices = object.geometry?.indices;
  applyObjectTransform(mesh, object);
  return mesh;
}

export function sceneToGroup(scene: SceneData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Mokei Scene';
  for (const object of scene.objects) group.add(objectToMesh(object));
  group.updateMatrixWorld(true);
  return group;
}

export function transformFromObject(object: ModelObject): THREE.Matrix4 {
  const holder = new THREE.Object3D();
  applyObjectTransform(holder, object);
  return holder.matrix.clone();
}

export function transformPositions(data: MeshGeometryData, matrix: THREE.Matrix4): MeshGeometryData {
  const geometry = geometryFromData(data);
  geometry.applyMatrix4(matrix);
  return geometryToData(geometry);
}

export function extractTransform(matrix: THREE.Matrix4): { position: Vec3; rotation: Vec3; scale: Vec3 } {
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  matrix.decompose(position, quaternion, scale);
  const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'XYZ');
  return {
    position: { x: position.x, y: position.y, z: position.z },
    rotation: { x: rotation.x, y: rotation.y, z: rotation.z },
    scale: { x: scale.x, y: scale.y, z: scale.z }
  };
}

export function worldBounds(scene: SceneData): Array<{ id: string; min: Vec3; max: Vec3 }> {
  return scene.objects.map((object) => {
    const mesh = objectToMesh(object);
    mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(mesh);
    return {
      id: object.id,
      min: { x: box.min.x, y: box.min.y, z: box.min.z },
      max: { x: box.max.x, y: box.max.y, z: box.max.z }
    };
  });
}

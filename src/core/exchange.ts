import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ExportFormat, MeshGeometryData, ModelObject, Result, SceneData, Vec3 } from './types';
import { vec3 } from './types';
import { createId } from './scene';
import { extractTransform, geometryToData, meshGeometry, objectToMesh, sceneToGroup, transformFromObject } from './geometry';

export interface ExportedFile {
  extension: ExportFormat;
  mimeType: string;
  data: ArrayBuffer | string;
  fileName: string;
}

const maxImportBytes = 100 * 1024 * 1024;
const maxImportTriangles = 1_000_000;

function error(message: string): Result<never> {
  return { ok: false, error: message };
}

function formatNumber(value: number): string {
  return Number(value.toFixed(7)).toString();
}

function vecFromArray(values: number[] | undefined, fallback: Vec3): Vec3 {
  if (!values || values.length !== 3 || values.some((n) => !Number.isFinite(n))) return fallback;
  return { x: values[0], y: values[1], z: values[2] };
}

function transformMatrix(position: Vec3, rotation: Vec3, scale: Vec3): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(position.x, position.y, position.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rotation.x, rotation.y, rotation.z, 'XYZ')),
    new THREE.Vector3(scale.x, scale.y, scale.z)
  );
}

function inverseTransformGeometry(data: MeshGeometryData, position: Vec3, rotation: Vec3, scale: Vec3): MeshGeometryData {
  const inverse = transformMatrix(position, rotation, scale).invert();
  const positions: number[] = [];
  const vertex = new THREE.Vector3();
  for (let i = 0; i < data.positions.length; i += 3) {
    vertex.set(data.positions[i], data.positions[i + 1], data.positions[i + 2]).applyMatrix4(inverse);
    positions.push(vertex.x, vertex.y, vertex.z);
  }
  return { positions, indices: [...data.indices] };
}

function metadataOf(object: ModelObject) {
  return {
    name: object.name,
    color: object.color,
    position: [object.position.x, object.position.y, object.position.z],
    rotation: [object.rotation.x, object.rotation.y, object.rotation.z],
    scale: [object.scale.x, object.scale.y, object.scale.z]
  };
}

function objectFromGeometry(name: string, geometry: MeshGeometryData, color = '#8ab4f8', position = vec3(), rotation = vec3(), scale = vec3(1, 1, 1)): ModelObject {
  return {
    id: createId(),
    name,
    kind: 'mesh',
    color,
    position,
    rotation,
    scale,
    geometry
  };
}

export async function exportScene(scene: SceneData, format: ExportFormat): Promise<ExportedFile> {
  if (format === 'glb') return exportGlb(scene);
  if (format === 'obj') return exportObj(scene);
  return exportStl(scene);
}

export async function importFile(format: ExportFormat | 'glb', data: ArrayBuffer | string): Promise<Result<SceneData>> {
  const byteLength = typeof data === 'string' ? data.length : data.byteLength;
  if (byteLength === 0) return error('ファイルが空です / The file is empty.');
  if (byteLength > maxImportBytes) return error('ファイルが大きすぎます / The file is too large.');
  try {
    if (format === 'glb') return await importGlb(data);
    if (format === 'obj') return importObj(typeof data === 'string' ? data : new TextDecoder().decode(data));
    return importStl(data);
  } catch (caught) {
    return error(`読み込みに失敗しました / Import failed: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
}

async function exportGlb(scene: SceneData): Promise<ExportedFile> {
  const exporter = new GLTFExporter();
  const group = sceneToGroup(scene);
  group.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const source = mesh.material as THREE.MeshLambertMaterial;
    mesh.material = new THREE.MeshStandardMaterial({
      color: source.color.clone(),
      roughness: 0.72,
      metalness: 0.04,
      side: source.side
    });
  });
  const data = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      group,
      (result) => {
        if (result instanceof ArrayBuffer) resolve(result);
        else reject(new Error('GLB export did not produce binary data'));
      },
      (cause) => reject(cause instanceof Error ? cause : new Error(String(cause))),
      { binary: true, onlyVisible: false }
    );
  });
  return { extension: 'glb', mimeType: 'model/gltf-binary', data, fileName: 'mokei-scene.glb' };
}


function glbJsonDocument(data: ArrayBuffer): unknown | null {
  if (data.byteLength < 20) return null;
  const view = new DataView(data);
  if (view.getUint32(0, true) !== 0x46546c67) return null;
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a || 20 + chunkLength > data.byteLength) return null;
  try {
    return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, chunkLength))) as unknown;
  } catch {
    return null;
  }
}

function containsExternalUri(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsExternalUri);
  const record = value as Record<string, unknown>;
  if (typeof record.uri === 'string' && !record.uri.startsWith('data:')) return true;
  return Object.values(record).some(containsExternalUri);
}

function containsExternalReferences(data: ArrayBuffer): boolean {
  const json = glbJsonDocument(data);
  return json !== null && containsExternalUri(json);
}

async function importGlb(data: ArrayBuffer | string): Promise<Result<SceneData>> {
  const buffer = typeof data === 'string' ? new TextEncoder().encode(data).buffer : data;
  if (containsExternalReferences(buffer)) {
    return error('外部参照を含むGLBは開けません / GLB files with external references are not supported.');
  }
  const loader = new GLTFLoader();
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(buffer, '', resolve, (cause) => reject(cause instanceof Error ? cause : new Error(String(caughtMessage(cause)))));
  });
  gltf.scene.updateMatrixWorld(true);
  const objects: ModelObject[] = [];
  gltf.scene.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = geometryToData(mesh.geometry);
    const transform = extractTransform(mesh.matrixWorld);
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const colored = material as THREE.MeshStandardMaterial | undefined;
    const color = colored?.color ? `#${colored.color.getHexString()}` : '#8ab4f8';
    objects.push(objectFromGeometry(mesh.name || `Mesh ${objects.length + 1}`, geometry, color, transform.position, transform.rotation, transform.scale));
  });
  if (objects.length === 0) return error('GLBにメッシュが見つかりません / No meshes were found in the GLB.');
  return { ok: true, value: { version: 1, objects } };
}

function caughtMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function exportObj(scene: SceneData): ExportedFile {
  const lines: string[] = ['# Mokei OBJ export', '# Units are application units; geometry is written in world space.'];
  let offset = 1;
  const vertex = new THREE.Vector3();
  for (const object of scene.objects) {
    const matrix = transformFromObject(object);
    const geometry = meshGeometry(object);
    const position = geometry.getAttribute('position');
    lines.push(`o ${object.name.replace(/\s+/g, '_') || 'object'}`);
    lines.push(`# mokei_name ${encodeURIComponent(object.name)}`);
    lines.push(`# mokei_color ${object.color}`);
    lines.push(`# mokei_position ${formatNumber(object.position.x)} ${formatNumber(object.position.y)} ${formatNumber(object.position.z)}`);
    lines.push(`# mokei_rotation ${formatNumber(object.rotation.x)} ${formatNumber(object.rotation.y)} ${formatNumber(object.rotation.z)}`);
    lines.push(`# mokei_scale ${formatNumber(object.scale.x)} ${formatNumber(object.scale.y)} ${formatNumber(object.scale.z)}`);
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(matrix);
      lines.push(`v ${formatNumber(vertex.x)} ${formatNumber(vertex.y)} ${formatNumber(vertex.z)}`);
    }
    const indices: number[] = [];
    if (geometry.index) {
      for (let i = 0; i < geometry.index.count; i++) indices.push(geometry.index.getX(i));
    } else {
      for (let i = 0; i < position.count; i++) indices.push(i);
    }
    for (let i = 0; i + 2 < indices.length; i += 3) {
      lines.push(`f ${indices[i] + offset} ${indices[i + 1] + offset} ${indices[i + 2] + offset}`);
    }
    offset += position.count;
  }
  return { extension: 'obj', mimeType: 'text/plain', data: `${lines.join('\n')}\n`, fileName: 'mokei-scene.obj' };
}

interface ObjSection {
  name: string;
  encodedName?: string;
  color?: string;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  faces: number[][];
}

function readVecComment(parts: string[]): Vec3 | undefined {
  const values = parts.map(Number);
  return values.length === 3 && values.every(Number.isFinite) ? { x: values[0], y: values[1], z: values[2] } : undefined;
}

export function importObj(text: string): Result<SceneData> {
  const vertices: Array<[number, number, number]> = [];
  const sections: ObjSection[] = [];
  let current: ObjSection | null = null;
  const defaultSection = (): ObjSection => {
    if (!current) {
      current = { name: 'Imported Object', faces: [] };
      sections.push(current);
    }
    return current;
  };

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const parts = trimmed.slice(1).trim().split(/\s+/);
      if (parts[0] === 'mokei_name' && current) current.encodedName = parts.slice(1).join(' ');
      if (parts[0] === 'mokei_color' && current && /^#[0-9a-fA-F]{6}$/.test(parts[1] ?? '')) current.color = parts[1];
      if (parts[0] === 'mokei_position' && current) current.position = readVecComment(parts.slice(1));
      if (parts[0] === 'mokei_rotation' && current) current.rotation = readVecComment(parts.slice(1));
      if (parts[0] === 'mokei_scale' && current) current.scale = readVecComment(parts.slice(1));
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts[0] === 'v') {
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return error('OBJの頂点が不正です / Invalid OBJ vertex.');
      vertices.push([x, y, z]);
    } else if (parts[0] === 'o' || parts[0] === 'g') {
      current = { name: parts.slice(1).join(' ').replace(/_/g, ' ') || `Object ${sections.length + 1}`, faces: [] };
      sections.push(current);
    } else if (parts[0] === 'f') {
      const face: number[] = [];
      for (const token of parts.slice(1)) {
        const first = token.split('/')[0];
        const index = Number(first);
        if (!Number.isInteger(index) || index === 0) return error('OBJの面参照が不正です / Invalid OBJ face reference.');
        face.push(index > 0 ? index - 1 : vertices.length + index);
      }
      if (face.length < 3) return error('OBJの面が不正です / Invalid OBJ face.');
      defaultSection().faces.push(face);
    }
  }

  const objects: ModelObject[] = [];
  let totalTriangles = 0;
  for (const section of sections) {
    const positions: number[] = [];
    const indices: number[] = [];
    for (const face of section.faces) {
      const trianglesInFace = face.length - 2;
      if (totalTriangles + trianglesInFace > maxImportTriangles) {
        return error('モデルが大きすぎます / The model has too many triangles.');
      }
      totalTriangles += trianglesInFace;
      for (let i = 1; i + 1 < face.length; i++) {
        const triangle = [face[0], face[i], face[i + 1]];
        for (const vertexIndex of triangle) {
          const source = vertices[vertexIndex];
          if (!source) return error('OBJの面が存在しない頂点を参照しています / OBJ face references a missing vertex.');
          positions.push(source[0], source[1], source[2]);
          indices.push(indices.length);
        }
      }
    }
    if (positions.length === 0) continue;
    let geometry: MeshGeometryData = { positions, indices };
    const position = section.position ?? vec3();
    const rotation = section.rotation ?? vec3();
    const scale = section.scale ?? vec3(1, 1, 1);
    if (section.position || section.rotation || section.scale) geometry = inverseTransformGeometry(geometry, position, rotation, scale);
    let decodedName = section.name;
    if (section.encodedName) {
      try {
        decodedName = decodeURIComponent(section.encodedName);
      } catch {
        decodedName = section.name;
      }
    }
    objects.push(objectFromGeometry(decodedName, geometry, section.color ?? '#8ab4f8', position, rotation, scale));
  }
  if (objects.length === 0) return error('OBJに面が見つかりません / No faces were found in the OBJ.');
  return { ok: true, value: { version: 1, objects } };
}

function encodeMeta(meta: unknown): string {
  const json = JSON.stringify(meta);
  const globalBuffer = (globalThis as { Buffer?: { from(input: string, encoding: string): { toString(encoding: string): string } } }).Buffer;
  if (globalBuffer) return globalBuffer.from(json, 'utf8').toString('base64url');
  const base64 = btoa(unescape(encodeURIComponent(json)));
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeMeta(text: string): unknown {
  const globalBuffer = (globalThis as { Buffer?: { from(input: string, encoding: string): { toString(encoding: string): string } } }).Buffer;
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const json = globalBuffer
    ? globalBuffer.from(text, 'base64url').toString('utf8')
    : decodeURIComponent(escape(atob(padded)));
  return JSON.parse(json);
}

function exportStl(scene: SceneData): ExportedFile {
  const chunks: string[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const normal = new THREE.Vector3();
  for (const object of scene.objects) {
    const matrix = transformFromObject(object);
    const geometry = meshGeometry(object);
    const position = geometry.getAttribute('position');
    const meta = encodeMeta(metadataOf(object));
    chunks.push(`solid mokei__${meta}`);
    const triangleIndices: number[] = [];
    if (geometry.index) for (let i = 0; i < geometry.index.count; i++) triangleIndices.push(geometry.index.getX(i));
    else for (let i = 0; i < position.count; i++) triangleIndices.push(i);
    for (let i = 0; i + 2 < triangleIndices.length; i += 3) {
      a.fromBufferAttribute(position, triangleIndices[i]).applyMatrix4(matrix);
      b.fromBufferAttribute(position, triangleIndices[i + 1]).applyMatrix4(matrix);
      c.fromBufferAttribute(position, triangleIndices[i + 2]).applyMatrix4(matrix);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      normal.crossVectors(ab, ac).normalize();
      if (!Number.isFinite(normal.x)) normal.set(0, 0, 0);
      chunks.push(`  facet normal ${formatNumber(normal.x)} ${formatNumber(normal.y)} ${formatNumber(normal.z)}`);
      chunks.push('    outer loop');
      for (const vertex of [a, b, c]) chunks.push(`      vertex ${formatNumber(vertex.x)} ${formatNumber(vertex.y)} ${formatNumber(vertex.z)}`);
      chunks.push('    endloop', '  endfacet');
    }
    chunks.push(`endsolid mokei__${meta}`);
  }
  return { extension: 'stl', mimeType: 'model/stl', data: `${chunks.join('\n')}\n`, fileName: 'mokei-scene.stl' };
}

function metaFromSolidName(name: string): Partial<ReturnType<typeof metadataOf>> | null {
  const token = name.trim().split(/\s+/)[0];
  if (!token.startsWith('mokei__')) return null;
  try {
    const parsed = decodeMeta(token.slice(7)) as ReturnType<typeof metadataOf>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function objectFromAsciiSolid(name: string, positions: number[]): ModelObject | null {
  if (positions.length < 9 || positions.length % 9 !== 0) return null;
  if (positions.length / 9 > maxImportTriangles) return null;
  const indices = Array.from({ length: positions.length / 3 }, (_, index) => index);
  let geometry: MeshGeometryData = { positions, indices };
  const meta = metaFromSolidName(name);
  const position = vecFromArray(meta?.position, vec3());
  const rotation = vecFromArray(meta?.rotation, vec3());
  const scale = vecFromArray(meta?.scale, vec3(1, 1, 1));
  if (meta) geometry = inverseTransformGeometry(geometry, position, rotation, scale);
  const objectName = typeof meta?.name === 'string' ? meta.name : name.trim() || 'Imported STL';
  const color = typeof meta?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(meta.color) ? meta.color : '#8ab4f8';
  return objectFromGeometry(objectName, geometry, color, position, rotation, scale);
}

function importAsciiStl(text: string): Result<SceneData> {
  const objects: ModelObject[] = [];
  const solidPattern = /solid\s*([^\r\n]*)[\s\S]*?endsolid(?:\s+[^\r\n]*)?/gi;
  let match: RegExpExecArray | null;
  while ((match = solidPattern.exec(text)) !== null) {
    const body = match[0];
    const positions: number[] = [];
    for (const line of body.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts[0] !== 'vertex') continue;
      const values = parts.slice(1, 4).map(Number);
      if (values.length !== 3 || values.some((value) => !Number.isFinite(value))) return error('STLの頂点が不正です / Invalid STL vertex.');
      positions.push(...values);
    }
    if (positions.length / 9 > maxImportTriangles) return error('モデルが大きすぎます / The model has too many triangles.');
    const object = objectFromAsciiSolid(match[1] ?? '', positions);
    if (object) objects.push(object);
  }
  if (objects.length === 0) return error('STLに三角形が見つかりません / No triangles were found in the STL.');
  return { ok: true, value: { version: 1, objects } };
}

function importBinaryStl(data: ArrayBuffer): Result<SceneData> {
  if (data.byteLength < 84) return error('STLが短すぎます / STL data is too short.');
  const view = new DataView(data);
  const triangles = view.getUint32(80, true);
  if (triangles === 0) return error('STLに三角形がありません / STL contains no triangles.');
  if (triangles > maxImportTriangles) return error('モデルが大きすぎます / The model has too many triangles.');
  if (84 + triangles * 50 !== data.byteLength) return error('バイナリSTLの長さが不正です / Invalid binary STL length.');
  const positions: number[] = [];
  let offset = 84;
  for (let i = 0; i < triangles; i++) {
    offset += 12;
    for (let vertex = 0; vertex < 3; vertex++) {
      positions.push(view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true));
      offset += 12;
    }
    offset += 2;
  }
  if (positions.some((value) => !Number.isFinite(value))) return error('STLの頂点が不正です / Invalid STL vertex.');
  const indices = Array.from({ length: positions.length / 3 }, (_, index) => index);
  const object = objectFromGeometry('Imported STL', { positions, indices });
  return { ok: true, value: { version: 1, objects: [object] } };
}

export function importStl(data: ArrayBuffer | string): Result<SceneData> {
  if (typeof data === 'string') return importAsciiStl(data);
  if (data.byteLength >= 84) {
    const triangles = new DataView(data).getUint32(80, true);
    if (84 + triangles * 50 === data.byteLength) return importBinaryStl(data);
  }
  const text = new TextDecoder().decode(data);
  return importAsciiStl(text);
}

export function extensionOf(fileName: string): ExportFormat | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.glb')) return 'glb';
  if (lower.endsWith('.obj')) return 'obj';
  if (lower.endsWith('.stl')) return 'stl';
  return null;
}

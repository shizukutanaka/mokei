import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ExportFormat, MeshGeometryData, ModelObject, Result, SceneData, Vec3 } from './types';
import { vec3 } from './types';
import { createId } from './scene';
import { extractTransform, geometryToData, meshGeometry, objectToMesh, sceneToGroup, sharedPrimitiveGeometry, transformFromObject } from './geometry';

export interface ExportedFile {
  extension: ExportFormat;
  mimeType: string;
  data: ArrayBuffer | string;
  fileName: string;
}

const maxImportBytes = 100 * 1024 * 1024;
const maxImportTriangles = 1_000_000;
const maxFloat32Magnitude = 3.4028234663852886e38;

function isFloat32Finite(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= maxFloat32Magnitude;
}

function error(message: string): Result<never> {
  return { ok: false, error: message };
}

function formatNumber(value: number): string {
  return Number(value.toFixed(7)).toString();
}

function vecFromArray(values: number[] | undefined, fallback: Vec3): Vec3 | null {
  if (!values) return fallback;
  if (values.length !== 3 || values.some((n) => !isFloat32Finite(n))) return null;
  return { x: values[0], y: values[1], z: values[2] };
}

function transformMatrix(position: Vec3, rotation: Vec3, scale: Vec3): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(position.x, position.y, position.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rotation.x, rotation.y, rotation.z, 'XYZ')),
    new THREE.Vector3(scale.x, scale.y, scale.z)
  );
}

function inverseTransformGeometry(data: MeshGeometryData, position: Vec3, rotation: Vec3, scale: Vec3): MeshGeometryData | null {
  const inverse = transformMatrix(position, rotation, scale).invert();
  const positions = new Array<number>(data.positions.length);
  const vertex = new THREE.Vector3();
  for (let i = 0; i < data.positions.length; i += 3) {
    vertex.set(data.positions[i], data.positions[i + 1], data.positions[i + 2]).applyMatrix4(inverse);
    if (!isFloat32Finite(vertex.x) || !isFloat32Finite(vertex.y) || !isFloat32Finite(vertex.z)) return null;
    positions[i] = vertex.x;
    positions[i + 1] = vertex.y;
    positions[i + 2] = vertex.z;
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
    delete mesh.userData.geometryPositions;
    delete mesh.userData.geometryIndices;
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

function glbLengthsAreValid(data: ArrayBuffer): boolean {
  if (data.byteLength < 20) return false;
  const view = new DataView(data);
  if (view.getUint32(0, true) !== 0x46546c67) return false;
  if (view.getUint32(8, true) !== data.byteLength) return false;
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLength > data.byteLength) return false;
  let offset = 20 + jsonLength;
  while (offset < data.byteLength) {
    if (offset + 8 > data.byteLength) return false;
    const chunkLength = view.getUint32(offset, true);
    if (chunkLength > data.byteLength - offset - 8) return false;
    offset += 8 + chunkLength;
  }
  return offset === data.byteLength;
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
  if (!glbLengthsAreValid(buffer)) return error('GLBの長さが不正です / Invalid GLB length.');
  if (containsExternalReferences(buffer)) {
    return error('外部参照を含むGLBは開けません / GLB files with external references are not supported.');
  }
  const loader = new GLTFLoader();
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(buffer, '', resolve, (cause) => reject(cause instanceof Error ? cause : new Error(String(caughtMessage(cause)))));
  });
  gltf.scene.updateMatrixWorld(true);
  const objects: ModelObject[] = [];
  let invalidMesh = false;
  gltf.scene.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = geometryToData(mesh.geometry);
    const vertexCount = geometry.positions.length / 3;
    if (geometry.positions.length === 0
      || geometry.indices.length === 0
      || geometry.positions.length % 3 !== 0
      || geometry.indices.length % 3 !== 0
      || geometry.positions.some((value) => !Number.isFinite(value))
      || geometry.indices.some((value) => !Number.isInteger(value) || value < 0 || value >= vertexCount)) {
      invalidMesh = true;
      return;
    }
    const transform = extractTransform(mesh.matrixWorld);
    const transformValues = [transform.position, transform.rotation, transform.scale].flatMap((value) => [value.x, value.y, value.z]);
    if (transformValues.some((value) => !isFloat32Finite(value))) {
      invalidMesh = true;
      return;
    }
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const colored = material as THREE.MeshStandardMaterial | undefined;
    const color = colored?.color ? `#${colored.color.getHexString()}` : '#8ab4f8';
    objects.push(objectFromGeometry(mesh.name || `Mesh ${objects.length + 1}`, geometry, color, transform.position, transform.rotation, transform.scale));
  });
  if (invalidMesh) return error('GLBの頂点が不正です / Invalid GLB vertex data.');
  if (objects.length === 0) return error('GLBにメッシュが見つかりません / No meshes were found in the GLB.');
  return { ok: true, value: { version: 1, objects } };
}

function caughtMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function createLineBuilder(): { push(line: string): void; finish(): string } {
  const chunks: string[] = [];
  let batch: string[] = [];
  return {
    push(line: string): void {
      batch.push(line);
      if (batch.length >= 8192) {
        chunks.push(`${batch.join('\n')}\n`);
        batch = [];
      }
    },
    finish(): string {
      if (batch.length > 0) chunks.push(`${batch.join('\n')}\n`);
      return chunks.join('');
    }
  };
}

function exportObj(scene: SceneData): ExportedFile {
  const lines = createLineBuilder();
  lines.push('# Mokei OBJ export');
  lines.push('# Units are application units; geometry is written in world space.');
  let offset = 1;
  const vertex = new THREE.Vector3();
  for (const object of scene.objects) {
    const matrix = transformFromObject(object);
    const geometry = meshGeometry(object, false);
    const position = geometry.getAttribute('position');
    lines.push(`o ${object.name.replace(/\s+/g, '_') || 'object'}`);
    lines.push(`# mokei_name ${encodeURIComponent(object.name)}`);
    lines.push(`# mokei_color ${object.color}`);
    lines.push(`# mokei_position ${formatNumber(object.position.x)} ${formatNumber(object.position.y)} ${formatNumber(object.position.z)}`);
    lines.push(`# mokei_rotation ${formatNumber(object.rotation.x)} ${formatNumber(object.rotation.y)} ${formatNumber(object.rotation.z)}`);
    lines.push(`# mokei_scale ${formatNumber(object.scale.x)} ${formatNumber(object.scale.y)} ${formatNumber(object.scale.z)}`);
    for (let i = 0; i < position.count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(matrix);
      if (!isFloat32Finite(vertex.x) || !isFloat32Finite(vertex.y) || !isFloat32Finite(vertex.z)) throw new Error('OBJに書き出せない座標値です / OBJ export coordinate is out of range.');
      lines.push(`v ${formatNumber(vertex.x)} ${formatNumber(vertex.y)} ${formatNumber(vertex.z)}`);
    }
    const indexCount = geometry.index ? geometry.index.count : position.count;
    for (let i = 0; i + 2 < indexCount; i += 3) {
      const a = geometry.index ? geometry.index.getX(i) : i;
      const b = geometry.index ? geometry.index.getX(i + 1) : i + 1;
      const c = geometry.index ? geometry.index.getX(i + 2) : i + 2;
      lines.push(`f ${a + offset} ${b + offset} ${c + offset}`);
    }
    offset += position.count;
  }
  return { extension: 'obj', mimeType: 'text/plain', data: lines.finish(), fileName: 'mokei-scene.obj' };
}

interface ObjSection {
  name: string;
  encodedName?: string;
  color?: string;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  positions: number[];
  indices: number[];
}

function readVecComment(parts: string[]): Vec3 | undefined {
  const values = parts.map(Number);
  return values.length === 3 && values.every(isFloat32Finite) ? { x: values[0], y: values[1], z: values[2] } : undefined;
}

function* textLines(text: string): Iterable<string> {
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline;
    let line = text.slice(start, end);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    yield line;
    start = end + 1;
  }
}

function createObjSection(name: string): ObjSection {
  return { name, positions: [], indices: [] };
}

function appendObjFace(section: ObjSection, face: number[]): void {
  for (let i = 1; i + 1 < face.length; i++) {
    section.indices.push(face[0], face[i], face[i + 1]);
  }
}

function localizeObjSection(section: ObjSection, vertices: number[]): boolean {
  const vertexCount = vertices.length / 3;
  const remap = new Array<number>(vertexCount).fill(-1);
  const positions: number[] = [];
  for (let i = 0; i < section.indices.length; i++) {
    const vertexIndex = section.indices[i];
    const sourceOffset = vertexIndex * 3;
    if (vertexIndex < 0 || sourceOffset + 2 >= vertices.length) return false;
    let localIndex = remap[vertexIndex];
    if (localIndex < 0) {
      localIndex = positions.length / 3;
      remap[vertexIndex] = localIndex;
      positions.push(vertices[sourceOffset], vertices[sourceOffset + 1], vertices[sourceOffset + 2]);
    }
    section.indices[i] = localIndex;
  }
  section.positions = positions;
  return true;
}

export function importObj(text: string): Result<SceneData> {
  const vertices: number[] = [];
  const sections: ObjSection[] = [];
  let current: ObjSection | null = null;
  let totalTriangles = 0;
  const defaultSection = (): ObjSection => {
    if (!current) {
      current = createObjSection('Imported Object');
      sections.push(current);
    }
    return current;
  };

  for (const line of textLines(text)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const parts = trimmed.slice(1).trim().split(/\s+/);
      if (parts[0] === 'mokei_name' && current) current.encodedName = parts.slice(1).join(' ');
      if (parts[0] === 'mokei_color' && current && /^#[0-9a-fA-F]{6}$/.test(parts[1] ?? '')) current.color = parts[1];
      if (parts[0] === 'mokei_position' && current) {
        const parsed = readVecComment(parts.slice(1));
        if (!parsed) return error('OBJの変換が不正です / Invalid OBJ transform.');
        current.position = parsed;
      }
      if (parts[0] === 'mokei_rotation' && current) {
        const parsed = readVecComment(parts.slice(1));
        if (!parsed) return error('OBJの変換が不正です / Invalid OBJ transform.');
        current.rotation = parsed;
      }
      if (parts[0] === 'mokei_scale' && current) {
        const parsed = readVecComment(parts.slice(1));
        if (!parsed) return error('OBJの変換が不正です / Invalid OBJ transform.');
        current.scale = parsed;
      }
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts[0] === 'v') {
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      const z = Number(parts[3]);
      if (!isFloat32Finite(x) || !isFloat32Finite(y) || !isFloat32Finite(z)) return error('OBJの頂点が不正です / Invalid OBJ vertex.');
      vertices.push(x, y, z);
    } else if (parts[0] === 'o' || parts[0] === 'g') {
      current = createObjSection(parts.slice(1).join(' ').replace(/_/g, ' ') || `Object ${sections.length + 1}`);
      sections.push(current);
    } else if (parts[0] === 'f') {
      const face: number[] = [];
      const vertexCount = vertices.length / 3;
      for (const token of parts.slice(1)) {
        const first = token.split('/')[0];
        const index = Number(first);
        if (!Number.isInteger(index) || index === 0) return error('OBJの面参照が不正です / Invalid OBJ face reference.');
        const resolved = index > 0 ? index - 1 : vertexCount + index;
        if (resolved < 0) return error('OBJの面参照が不正です / Invalid OBJ face reference.');
        face.push(resolved);
      }
      if (face.length < 3) return error('OBJの面が不正です / Invalid OBJ face.');
      const trianglesInFace = face.length - 2;
      if (totalTriangles + trianglesInFace > maxImportTriangles) {
        return error('モデルが大きすぎます / The model has too many triangles.');
      }
      totalTriangles += trianglesInFace;
      appendObjFace(defaultSection(), face);
    }
  }

  const objects: ModelObject[] = [];
  for (const section of sections) {
    if (!localizeObjSection(section, vertices)) return error('OBJの面が存在しない頂点を参照しています / OBJ face references a missing vertex.');
    if (section.positions.length === 0) continue;
    let geometry: MeshGeometryData = { positions: section.positions, indices: section.indices };
    const position = section.position ?? vec3();
    const rotation = section.rotation ?? vec3();
    const scale = section.scale ?? vec3(1, 1, 1);
    if (section.position || section.rotation || section.scale) {
      const inverseTransformed = inverseTransformGeometry(geometry, position, rotation, scale);
      if (!inverseTransformed) return error('OBJの変換が不正です / Invalid OBJ transform.');
      geometry = inverseTransformed;
    }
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

function objectTriangleCount(object: ModelObject): number {
  if (object.kind === 'mesh') return object.geometry ? object.geometry.indices.length / 3 : 0;
  const geometry = sharedPrimitiveGeometry(object.kind);
  return (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3;
}

function visitObjectStlFacets(
  object: ModelObject,
  visit: (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, normal: THREE.Vector3) => void
): void {
  const matrix = transformFromObject(object);
  const geometry = meshGeometry(object, false);
  const position = geometry.getAttribute('position');
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const indexCount = geometry.index ? geometry.index.count : position.count;
  for (let i = 0; i + 2 < indexCount; i += 3) {
    const ia = geometry.index ? geometry.index.getX(i) : i;
    const ib = geometry.index ? geometry.index.getX(i + 1) : i + 1;
    const ic = geometry.index ? geometry.index.getX(i + 2) : i + 2;
    a.fromBufferAttribute(position, ia).applyMatrix4(matrix);
    b.fromBufferAttribute(position, ib).applyMatrix4(matrix);
    c.fromBufferAttribute(position, ic).applyMatrix4(matrix);
    if (!isFloat32Finite(a.x) || !isFloat32Finite(a.y) || !isFloat32Finite(a.z)
      || !isFloat32Finite(b.x) || !isFloat32Finite(b.y) || !isFloat32Finite(b.z)
      || !isFloat32Finite(c.x) || !isFloat32Finite(c.y) || !isFloat32Finite(c.z)) {
      throw new Error('STLに書き出せない座標値です / STL export coordinate is out of range.');
    }
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    normal.crossVectors(ab, ac).normalize();
    if (!Number.isFinite(normal.x)) normal.set(0, 0, 0);
    visit(a, b, c, normal);
  }
}

function asciiStlByteLength(scene: SceneData): number {
  let bytes = 0;
  for (const object of scene.objects) {
    const meta = encodeMeta(metadataOf(object));
    bytes += `solid mokei__${meta}\n`.length;
    bytes += `endsolid mokei__${meta}\n`.length;
    visitObjectStlFacets(object, (a, b, c, normal) => {
      bytes += `  facet normal ${formatNumber(normal.x)} ${formatNumber(normal.y)} ${formatNumber(normal.z)}\n`.length;
      bytes += '    outer loop\n'.length;
      for (const vertex of [a, b, c]) bytes += `      vertex ${formatNumber(vertex.x)} ${formatNumber(vertex.y)} ${formatNumber(vertex.z)}\n`.length;
      bytes += '    endloop\n  endfacet\n'.length;
    });
  }
  return bytes;
}

function exportAsciiStl(scene: SceneData): ExportedFile {
  const chunks = createLineBuilder();
  for (const object of scene.objects) {
    const meta = encodeMeta(metadataOf(object));
    chunks.push(`solid mokei__${meta}`);
    visitObjectStlFacets(object, (a, b, c, normal) => {
      chunks.push(`  facet normal ${formatNumber(normal.x)} ${formatNumber(normal.y)} ${formatNumber(normal.z)}`);
      chunks.push('    outer loop');
      for (const vertex of [a, b, c]) chunks.push(`      vertex ${formatNumber(vertex.x)} ${formatNumber(vertex.y)} ${formatNumber(vertex.z)}`);
      chunks.push('    endloop');
      chunks.push('  endfacet');
    });
    chunks.push(`endsolid mokei__${meta}`);
  }
  return { extension: 'stl', mimeType: 'model/stl', data: chunks.finish(), fileName: 'mokei-scene.stl' };
}

function exportBinaryStl(scene: SceneData): ExportedFile {
  const triangleCount = scene.objects.reduce((total, object) => total + objectTriangleCount(object), 0);
  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const header = new TextEncoder().encode('MOKEI-BINARY-STL');
  new Uint8Array(buffer, 0, Math.min(80, header.byteLength)).set(header.slice(0, 80));
  view.setUint32(80, triangleCount, true);
  let offset = 84;
  for (const object of scene.objects) {
    let startsObject = true;
    visitObjectStlFacets(object, (a, b, c, normal) => {
      view.setFloat32(offset, normal.x, true);
      view.setFloat32(offset + 4, normal.y, true);
      view.setFloat32(offset + 8, normal.z, true);
      offset += 12;
      for (const vertex of [a, b, c]) {
        view.setFloat32(offset, vertex.x, true);
        view.setFloat32(offset + 4, vertex.y, true);
        view.setFloat32(offset + 8, vertex.z, true);
        offset += 12;
      }
      view.setUint16(offset, startsObject ? 0x8000 : 0, true);
      startsObject = false;
      offset += 2;
    });
  }
  return { extension: 'stl', mimeType: 'model/stl', data: buffer, fileName: 'mokei-scene.stl' };
}

function exportStl(scene: SceneData): ExportedFile {
  const triangleCount = scene.objects.reduce((total, object) => total + objectTriangleCount(object), 0);
  const minimumAsciiBytes = scene.objects.reduce((total, object) => {
    const meta = encodeMeta(metadataOf(object));
    return total + `solid mokei__${meta}\n`.length + `endsolid mokei__${meta}\n`.length;
  }, triangleCount * 123);
  if (minimumAsciiBytes <= maxImportBytes && asciiStlByteLength(scene) <= maxImportBytes) return exportAsciiStl(scene);
  return exportBinaryStl(scene);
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
  if (!position || !rotation || !scale) return null;
  if (meta) {
    const inverseTransformed = inverseTransformGeometry(geometry, position, rotation, scale);
    if (!inverseTransformed) return null;
    geometry = inverseTransformed;
  }
  const objectName = typeof meta?.name === 'string' ? meta.name : name.trim() || 'Imported STL';
  const color = typeof meta?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(meta.color) ? meta.color : '#8ab4f8';
  return objectFromGeometry(objectName, geometry, color, position, rotation, scale);
}

function importAsciiStl(text: string): Result<SceneData> {
  const objects: ModelObject[] = [];
  let inSolid = false;
  let inFacet = false;
  let inLoop = false;
  let verticesInFacet = 0;
  let solidName = '';
  let positions: number[] = [];
  let totalTriangles = 0;

  for (const line of textLines(text)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const keyword = parts[0].toLowerCase();
    if (!inSolid) {
      if (keyword !== 'solid') return error('STLの形式が不正です / Invalid STL structure.');
      inSolid = true;
      solidName = trimmed.slice(5).trim();
      positions = [];
      continue;
    }

    if (keyword === 'solid') return error('STLの形式が不正です / Invalid STL structure.');
    if (keyword === 'facet') {
      if (inFacet || inLoop) return error('STLの形式が不正です / Invalid STL structure.');
      inFacet = true;
      verticesInFacet = 0;
    } else if (keyword === 'outer') {
      if (!inFacet || inLoop || parts[1]?.toLowerCase() !== 'loop') return error('STLの形式が不正です / Invalid STL structure.');
      inLoop = true;
    } else if (keyword === 'vertex') {
      if (!inLoop) return error('STLの形式が不正です / Invalid STL structure.');
      const values = parts.slice(1, 4).map(Number);
      if (values.length !== 3 || values.some((value) => !isFloat32Finite(value))) return error('STLの頂点が不正です / Invalid STL vertex.');
      verticesInFacet++;
      if (verticesInFacet > 3) return error('STLの形式が不正です / Invalid STL structure.');
      positions.push(values[0], values[1], values[2]);
    } else if (keyword === 'endloop') {
      if (!inLoop || verticesInFacet !== 3) return error('STLの形式が不正です / Invalid STL structure.');
      inLoop = false;
    } else if (keyword === 'endfacet') {
      if (!inFacet || inLoop) return error('STLの形式が不正です / Invalid STL structure.');
      inFacet = false;
      totalTriangles++;
      if (totalTriangles > maxImportTriangles) return error('モデルが大きすぎます / The model has too many triangles.');
    } else if (keyword === 'endsolid') {
      if (inFacet || inLoop) return error('STLが途中で終わっています / STL data is truncated.');
      const object = objectFromAsciiSolid(solidName, positions);
      if (!object) return error('STLに三角形が見つかりません / No triangles were found in the STL.');
      objects.push(object);
      inSolid = false;
    }
  }
  if (inSolid) return error('STLが途中で終わっています / STL data is truncated.');
  if (objects.length === 0) return error('STLに三角形が見つかりません / No triangles were found in the STL.');
  return { ok: true, value: { version: 1, objects } };
}

function hasMokeiBinaryStlHeader(data: ArrayBuffer): boolean {
  const magic = 'MOKEI-BINARY-STL';
  if (data.byteLength < magic.length) return false;
  const bytes = new Uint8Array(data, 0, magic.length);
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

function importBinaryStl(data: ArrayBuffer): Result<SceneData> {
  if (data.byteLength < 84) return error('STLが短すぎます / STL data is too short.');
  const view = new DataView(data);
  const triangles = view.getUint32(80, true);
  if (triangles === 0) return error('STLに三角形がありません / STL contains no triangles.');
  if (triangles > maxImportTriangles) return error('モデルが大きすぎます / The model has too many triangles.');
  if (84 + triangles * 50 !== data.byteLength) return error('バイナリSTLの長さが不正です / Invalid binary STL length.');
  if (!hasMokeiBinaryStlHeader(data)) {
    const positions = new Array<number>(triangles * 9);
    let write = 0;
    let offset = 84;
    for (let i = 0; i < triangles; i++) {
      offset += 12;
      for (let vertex = 0; vertex < 3; vertex++) {
        positions[write++] = view.getFloat32(offset, true);
        positions[write++] = view.getFloat32(offset + 4, true);
        positions[write++] = view.getFloat32(offset + 8, true);
        offset += 12;
      }
      offset += 2;
    }
    if (positions.some((value) => !Number.isFinite(value))) return error('STLの頂点が不正です / Invalid STL vertex.');
    const indices = new Array<number>(triangles * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    const object = objectFromGeometry('Imported STL', { positions, indices });
    return { ok: true, value: { version: 1, objects: [object] } };
  }

  const groupCounts: number[] = [];
  for (let i = 0; i < triangles; i++) {
    const attribute = view.getUint16(84 + i * 50 + 48, true);
    if ((attribute & 0x7fff) !== 0) return error('バイナリSTLの形式が不正です / Invalid binary STL structure.');
    if ((attribute & 0x8000) !== 0) {
      groupCounts.push(1);
    } else if (i === 0 || groupCounts.length === 0) {
      return error('バイナリSTLの形式が不正です / Invalid binary STL structure.');
    } else {
      groupCounts[groupCounts.length - 1]++;
    }
  }
  const groups = groupCounts.map((count) => {
    const indices = new Array<number>(count * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    return { positions: new Array<number>(count * 9), indices, write: 0 };
  });
  let groupIndex = -1;
  for (let i = 0; i < triangles; i++) {
    let offset = 84 + i * 50 + 12;
    const attribute = view.getUint16(offset + 36, true);
    if ((attribute & 0x8000) !== 0) groupIndex++;
    const group = groups[groupIndex];
    if (!group) return error('バイナリSTLの形式が不正です / Invalid binary STL structure.');
    for (let vertex = 0; vertex < 3; vertex++) {
      group.positions[group.write++] = view.getFloat32(offset, true);
      group.positions[group.write++] = view.getFloat32(offset + 4, true);
      group.positions[group.write++] = view.getFloat32(offset + 8, true);
      offset += 12;
    }
  }
  const objects: ModelObject[] = [];
  for (const [index, group] of groups.entries()) {
    if (group.positions.some((value) => !Number.isFinite(value))) return error('STLの頂点が不正です / Invalid STL vertex.');
    const name = groups.length === 1 ? 'Imported STL' : `Imported STL ${index + 1}`;
    objects.push(objectFromGeometry(name, { positions: group.positions, indices: group.indices }));
  }
  return { ok: true, value: { version: 1, objects } };
}

export function importStl(data: ArrayBuffer | string): Result<SceneData> {
  if (typeof data === 'string') return importAsciiStl(data);
  if (data.byteLength >= 84) {
    const triangles = new DataView(data).getUint32(80, true);
    if (84 + triangles * 50 === data.byteLength) return importBinaryStl(data);
    const prefix = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(5, data.byteLength))).toLowerCase();
    if (prefix !== 'solid') return error('バイナリSTLの長さが不正です / Invalid binary STL length.');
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

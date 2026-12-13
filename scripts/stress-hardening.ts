import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { exportScene, importFile } from '../src/core/exchange';
import { parseProject, serializeProject } from '../src/core/project';
import type { MeshGeometryData, SceneData } from '../src/core/types';

class NodeFileReaderShim {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;

  readAsArrayBuffer(blob: Blob): void {
    void blob.arrayBuffer().then((data) => {
      this.result = data;
      this.onloadend?.();
    });
  }

  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((data) => {
      this.result = `data:${blob.type};base64,${Buffer.from(data).toString('base64')}`;
      this.onloadend?.();
    });
  }
}

if (typeof globalThis.FileReader === 'undefined') {
  (globalThis as { FileReader?: unknown }).FileReader = NodeFileReaderShim;
}

const cellsX = 1000;
const cellsZ = 500;
const triangles = cellsX * cellsZ * 2;

function gridPoint(x: number, z: number, width = cellsX, depth = cellsZ): [number, number, number] {
  return [x - width / 2, ((x + z) % 5) * 0.02, z - depth / 2];
}

function* gridTriangles(width = cellsX, depth = cellsZ): Generator<[[number, number, number], [number, number, number], [number, number, number]]> {
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const v00 = gridPoint(x, z, width, depth);
      const v10 = gridPoint(x + 1, z, width, depth);
      const v01 = gridPoint(x, z + 1, width, depth);
      const v11 = gridPoint(x + 1, z + 1, width, depth);
      yield [v00, v10, v01];
      yield [v10, v11, v01];
    }
  }
}

function indexedGridGeometry(width = cellsX, depth = cellsZ): MeshGeometryData {
  const stride = width + 1;
  const vertexCount = stride * (depth + 1);
  const positions = new Array<number>(vertexCount * 3);
  let write = 0;
  for (let z = 0; z <= depth; z++) {
    for (let x = 0; x <= width; x++) {
      const point = gridPoint(x, z, width, depth);
      positions[write++] = point[0];
      positions[write++] = point[1];
      positions[write++] = point[2];
    }
  }
  const indices = new Array<number>(width * depth * 6);
  write = 0;
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const a = z * stride + x;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices[write++] = a;
      indices[write++] = b;
      indices[write++] = c;
      indices[write++] = b;
      indices[write++] = d;
      indices[write++] = c;
    }
  }
  return { positions, indices };
}

function sceneFromGeometry(geometry: MeshGeometryData): SceneData {
  return {
    version: 1,
    objects: [{
      id: 'stress-grid',
      name: 'Stress Grid',
      kind: 'mesh',
      color: '#8ab4f8',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      geometry
    }]
  };
}

function makeLargeGlb(): ArrayBuffer {
  const width = 1000;
  const depth = 485;
  const triangleCount = width * depth * 2;
  const vertexCount = triangleCount * 3;
  const positionBytes = vertexCount * 3 * 4;
  const normalBytes = vertexCount * 3 * 4;
  const uvBytes = vertexCount * 2 * 4;
  const colorBytes = vertexCount * 4;
  const binBytes = positionBytes + normalBytes + uvBytes + colorBytes;
  const json = {
    asset: { version: '2.0', generator: 'mokei-stress-hardening' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Stress Grid' }],
    materials: [{ name: 'Stress Material', pbrMetallicRoughness: { baseColorFactor: [0.54, 0.7, 0.97, 1], metallicFactor: 0, roughnessFactor: 0.72 } }],
    meshes: [{ name: 'Stress Grid', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, COLOR_0: 3 }, material: 0, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3', min: [-width / 2, 0, -depth / 2], max: [width / 2, 0.08, depth / 2] },
      { bufferView: 1, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: vertexCount, type: 'VEC2' },
      { bufferView: 3, componentType: 5121, count: vertexCount, type: 'VEC4', normalized: true }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes },
      { buffer: 0, byteOffset: positionBytes, byteLength: normalBytes },
      { buffer: 0, byteOffset: positionBytes + normalBytes, byteLength: uvBytes },
      { buffer: 0, byteOffset: positionBytes + normalBytes + uvBytes, byteLength: colorBytes }
    ],
    buffers: [{ byteLength: binBytes }]
  };
  const jsonText = JSON.stringify(json);
  const jsonBytes = new TextEncoder().encode(jsonText);
  const jsonPaddedLength = jsonBytes.byteLength + ((4 - (jsonBytes.byteLength % 4)) % 4);
  const binOffset = 12 + 8 + jsonPaddedLength + 8;
  const totalLength = binOffset + binBytes;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonPaddedLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  const jsonTarget = new Uint8Array(buffer, 20, jsonPaddedLength);
  jsonTarget.fill(0x20);
  jsonTarget.set(jsonBytes);
  view.setUint32(20 + jsonPaddedLength, binBytes, true);
  view.setUint32(24 + jsonPaddedLength, 0x004e4942, true);

  const floats = new Float32Array(buffer, binOffset, binBytes / 4);
  const colorOffset = positionBytes + normalBytes + uvBytes;
  const colors = new Uint8Array(buffer, binOffset + colorOffset, colorBytes);
  let write = 0;
  const normalBase = positionBytes / 4;
  const uvBase = (positionBytes + normalBytes) / 4;
  let vertexIndex = 0;
  for (const triangle of gridTriangles(width, depth)) {
    for (const point of triangle) {
      floats[write++] = point[0];
      floats[write++] = point[1];
      floats[write++] = point[2];
      const normalWrite = normalBase + vertexIndex * 3;
      floats[normalWrite] = 0;
      floats[normalWrite + 1] = 1;
      floats[normalWrite + 2] = 0;
      const uvWrite = uvBase + vertexIndex * 2;
      floats[uvWrite] = (point[0] + width / 2) / width;
      floats[uvWrite + 1] = (point[2] + depth / 2) / depth;
      const colorWrite = vertexIndex * 4;
      colors[colorWrite] = 128;
      colors[colorWrite + 1] = 180;
      colors[colorWrite + 2] = 255;
      colors[colorWrite + 3] = 255;
      vertexIndex++;
    }
  }
  return buffer;
}

function makeLargeObj(): string {
  const chunks: string[] = [];
  let chunk = 'o StressGrid\n';
  const stride = cellsX + 1;
  for (let z = 0; z <= cellsZ; z++) {
    for (let x = 0; x <= cellsX; x++) {
      const point = gridPoint(x, z);
      chunk += `v ${point[0]} ${point[1]} ${point[2]}\n`;
      if (chunk.length > 1024 * 1024) {
        chunks.push(chunk);
        chunk = '';
      }
    }
  }
  for (let z = 0; z < cellsZ; z++) {
    for (let x = 0; x < cellsX; x++) {
      const a = z * stride + x + 1;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      chunk += `f ${a} ${b} ${c}\nf ${b} ${d} ${c}\n`;
      if (chunk.length > 1024 * 1024) {
        chunks.push(chunk);
        chunk = '';
      }
    }
  }
  chunks.push(chunk);
  return chunks.join('');
}

function makeLargeBinaryStl(): ArrayBuffer {
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangles, true);
  let offset = 84;
  for (const triangle of gridTriangles()) {
    view.setFloat32(offset, 0, true);
    view.setFloat32(offset + 4, 1, true);
    view.setFloat32(offset + 8, 0, true);
    offset += 12;
    for (const point of triangle) {
      view.setFloat32(offset, point[0], true);
      view.setFloat32(offset + 4, point[1], true);
      view.setFloat32(offset + 8, point[2], true);
      offset += 12;
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
}

function memoryNow() {
  if (globalThis.gc) globalThis.gc();
  const memory = process.memoryUsage();
  return {
    heapAndBuffersMb: (memory.heapUsed + memory.arrayBuffers) / 1048576,
    rssMb: memory.rss / 1048576
  };
}

function geometrySignature(scene: SceneData): { objects: number; triangles: number; hash: number } {
  let hash = 0x811c9dc5;
  let triangleCount = 0;
  const mix = (value: number) => {
    hash ^= value | 0;
    hash = Math.imul(hash, 16777619) | 0;
  };
  for (const object of scene.objects) {
    mix(object.name.length);
    if (!object.geometry) continue;
    triangleCount += object.geometry.indices.length / 3;
    for (const index of object.geometry.indices) {
      const offset = index * 3;
      mix(Math.round(object.geometry.positions[offset] * 100000));
      mix(Math.round(object.geometry.positions[offset + 1] * 100000));
      mix(Math.round(object.geometry.positions[offset + 2] * 100000));
    }
  }
  return { objects: scene.objects.length, triangles: triangleCount, hash };
}

interface Measurement {
  label: string;
  inputMiB?: number;
  outputMiB?: number;
  importMs?: number;
  exportMs?: number;
  reimportMs?: number;
  parseMs?: number;
  serializeMs?: number;
  roundTrip: boolean;
  beforeSignature?: unknown;
  afterSignature?: unknown;
  endRssDeltaMb?: number;
  peakRssDeltaMb?: number;
  error?: string;
}

async function measureRoundTrip(format: 'glb' | 'obj' | 'stl', data: ArrayBuffer | string): Promise<Measurement> {
  const startMemory = memoryNow();
  let peakRss = startMemory.rssMb;
  const sampler = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss / 1048576);
  }, 10);
  const result: Measurement = {
    label: format === 'glb' ? 'glb-970k-triangles-near-100mib' : `${format}-1m-triangles`,
    inputMiB: (typeof data === 'string' ? data.length : data.byteLength) / 1048576,
    roundTrip: false
  };
  let inputData: ArrayBuffer | string | null = data;
  let importedScene: SceneData | null = null;
  let exportedData: ArrayBuffer | string | null = null;
  let reimportedScene: SceneData | null = null;
  try {
    let started = performance.now();
    const imported = await importFile(format, inputData);
    result.importMs = performance.now() - started;
    inputData = null;
    if (!imported.ok) throw new Error(imported.error);
    importedScene = imported.value;
    const beforeSignature = geometrySignature(importedScene);
    result.beforeSignature = beforeSignature;

    started = performance.now();
    const exported = await exportScene(importedScene, format);
    result.exportMs = performance.now() - started;
    exportedData = exported.data;
    result.outputMiB = (typeof exportedData === 'string' ? exportedData.length : exportedData.byteLength) / 1048576;

    started = performance.now();
    const reimported = await importFile(format, exportedData);
    result.reimportMs = performance.now() - started;
    exportedData = null;
    importedScene = null;
    if (!reimported.ok) throw new Error(`reimport: ${reimported.error}`);
    reimportedScene = reimported.value;
    const afterSignature = geometrySignature(reimportedScene);
    result.afterSignature = afterSignature;
    result.roundTrip = JSON.stringify(afterSignature) === JSON.stringify(beforeSignature);
    reimportedScene = null;
  } catch (caught) {
    result.error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    inputData = null;
    importedScene = null;
    exportedData = null;
    reimportedScene = null;
    clearInterval(sampler);
    const endMemory = memoryNow();
    result.endRssDeltaMb = endMemory.rssMb - startMemory.rssMb;
    result.peakRssDeltaMb = Math.max(peakRss, endMemory.rssMb) - startMemory.rssMb;
  }
  return result;
}

async function measureProjectLarge(): Promise<Measurement> {
  const width = 765;
  const depth = 765;
  const json = (() => serializeProject(sceneFromGeometry(indexedGridGeometry(width, depth))))();
  const startMemory = memoryNow();
  let peakRss = startMemory.rssMb;
  const sampler = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss / 1048576);
  }, 10);
  const result: Measurement = { label: 'project-json-near-100mib', roundTrip: false };
  let parsedScene: SceneData | null = null;
  let serialized: string | null = null;
  let reparsedScene: SceneData | null = null;
  try {
    result.inputMiB = json.length / 1048576;

    let started = performance.now();
    const parsed = parseProject(json);
    result.parseMs = performance.now() - started;
    if (!parsed.ok) throw new Error(parsed.error);
    parsedScene = parsed.value;
    const beforeSignature = geometrySignature(parsedScene);

    started = performance.now();
    serialized = serializeProject(parsedScene);
    result.serializeMs = performance.now() - started;

    const reparsed = parseProject(serialized);
    if (!reparsed.ok) throw new Error(`reparse: ${reparsed.error}`);
    reparsedScene = reparsed.value;
    const afterSignature = geometrySignature(reparsedScene);
    result.beforeSignature = beforeSignature;
    result.afterSignature = afterSignature;
    result.roundTrip = serialized === json && JSON.stringify(afterSignature) === JSON.stringify(beforeSignature);
  } catch (caught) {
    result.error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    parsedScene = null;
    serialized = null;
    reparsedScene = null;
    clearInterval(sampler);
    const endMemory = memoryNow();
    result.endRssDeltaMb = endMemory.rssMb - startMemory.rssMb;
    result.peakRssDeltaMb = Math.max(peakRss, endMemory.rssMb) - startMemory.rssMb;
  }
  return result;
}

async function main() {
  const selected = process.argv[2] ?? 'all';
  const results: Measurement[] = [];
  if (selected === 'all' || selected === 'project') results.push(await measureProjectLarge());
  if (selected === 'all' || selected === 'glb') results.push(await measureRoundTrip('glb', makeLargeGlb()));
  if (selected === 'all' || selected === 'obj') results.push(await measureRoundTrip('obj', makeLargeObj()));
  if (selected === 'all' || selected === 'stl') results.push(await measureRoundTrip('stl', makeLargeBinaryStl()));
  mkdirSync('artifacts', { recursive: true });
  writeFileSync('artifacts/stress-results.json', JSON.stringify({ createdAt: new Date().toISOString(), node: process.version, results }, null, 2));
  for (const result of results) console.log(JSON.stringify(result));
  if (results.some((result) => result.error || !result.roundTrip)) process.exitCode = 1;
}

await main();

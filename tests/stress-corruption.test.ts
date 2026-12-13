import { describe, expect, it } from 'vitest';
import { exportScene, importFile, importObj, importStl } from '../src/core/exchange';
import { parseProject } from '../src/core/project';
import type { ModelObject, SceneData } from '../src/core/types';

function smallGlb(): ArrayBuffer {
  const positions = new ArrayBuffer(36);
  const positionView = new DataView(positions);
  for (const [index, point] of [[0, 0, 0], [1, 0, 0], [0, 1, 0]].entries()) {
    positionView.setFloat32(index * 12, point[0], true);
    positionView.setFloat32(index * 12 + 4, point[1], true);
    positionView.setFloat32(index * 12 + 8, point[2], true);
  }
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Triangle' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }]
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = jsonBytes.byteLength + ((4 - (jsonBytes.byteLength % 4)) % 4);
  const totalLength = 12 + 8 + jsonLength + 8 + positions.byteLength;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  const jsonTarget = new Uint8Array(buffer, 20, jsonLength);
  jsonTarget.fill(0x20);
  jsonTarget.set(jsonBytes);
  view.setUint32(20 + jsonLength, positions.byteLength, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  new Uint8Array(buffer, 28 + jsonLength, positions.byteLength).set(new Uint8Array(positions));
  return buffer;
}

function projectWithObject(object: unknown): string {
  return JSON.stringify({
    format: 'mokei-project',
    version: 1,
    scene: { version: 1, objects: [object] }
  });
}

function primitiveObject(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'primitive-1',
    name: 'Primitive',
    kind: 'box',
    color: '#8ab4f8',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    ...patch
  };
}

function meshObject(geometry: unknown): Record<string, unknown> {
  return { ...primitiveObject({ kind: 'mesh' }), geometry };
}

function binaryStl(triangleCount: number, bytesToWrite = triangleCount): ArrayBuffer {
  const buffer = new ArrayBuffer(84 + bytesToWrite * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangleCount, true);
  for (let triangle = 0; triangle < bytesToWrite; triangle++) {
    let offset = 84 + triangle * 50 + 12;
    for (const point of [[0, 0, 0], [1, 0, 0], [0, 1, 0]]) {
      view.setFloat32(offset, point[0], true);
      view.setFloat32(offset + 4, point[1], true);
      view.setFloat32(offset + 8, point[2], true);
      offset += 12;
    }
  }
  return buffer;
}

function mokeiBinaryStlWithOneTrianglePerObject(objectCount: number): ArrayBuffer {
  const buffer = binaryStl(objectCount);
  const bytes = new Uint8Array(buffer);
  const magic = new TextEncoder().encode('MOKEI-BINARY-STL');
  bytes.set(magic, 0);
  const view = new DataView(buffer);
  for (let triangle = 0; triangle < objectCount; triangle++) {
    view.setUint16(84 + triangle * 50 + 48, 0x8000, true);
  }
  return buffer;
}

describe('truncated and length-mismatched model input', () => {
  it('rejects a GLB truncated inside the JSON or binary chunk', async () => {
    const valid = smallGlb();
    for (const length of [12, 30, valid.byteLength - 2]) {
      const result = await importFile('glb', valid.slice(0, length));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/length|長さ|Import failed/);
    }
  });

  it('rejects a GLB whose declared lengths differ from the actual data', async () => {
    const invalidTotal = smallGlb().slice(0);
    new DataView(invalidTotal).setUint32(8, invalidTotal.byteLength + 4, true);
    const totalResult = await importFile('glb', invalidTotal);
    expect(totalResult.ok).toBe(false);
    if (!totalResult.ok) expect(totalResult.error).toMatch(/length|長さ/);

    const invalidChunk = smallGlb().slice(0);
    const view = new DataView(invalidChunk);
    const jsonLength = view.getUint32(12, true);
    view.setUint32(20 + jsonLength, 40, true);
    const chunkResult = await importFile('glb', invalidChunk);
    expect(chunkResult.ok).toBe(false);
    if (!chunkResult.ok) expect(chunkResult.error).toMatch(/length|長さ/);
  });

  it('rejects a GLB containing NaN vertex data', async () => {
    const invalid = smallGlb().slice(0);
    const view = new DataView(invalid);
    const jsonLength = view.getUint32(12, true);
    view.setFloat32(28 + jsonLength, Number.NaN, true);
    const result = await importFile('glb', invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/vertex|頂点/);
  });

  it('rejects OBJ text truncated inside a vertex or face statement', () => {
    expect(importObj('v 0 0 0\nv 1 0\n').ok).toBe(false);
    expect(importObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2\n').ok).toBe(false);
    expect(importObj('v NaN 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').ok).toBe(false);
    expect(importObj('v Infinity 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').ok).toBe(false);
    expect(importObj('v 1e39 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').ok).toBe(false);
    expect(importObj('o Bad\n# mokei_scale 1e39 1 1\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').ok).toBe(false);
  });

  it('accepts OBJ faces that reference vertices declared later in the file', () => {
    const result = importObj('f 1 2 3\nv 0 0 0\nv 1 0 0\nv 0 1 0\n');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.objects[0].geometry?.indices).toEqual([0, 1, 2]);
  });

  it('rejects an ASCII STL truncated after an earlier valid solid', () => {
    const validTriangle = `solid first
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
endsolid first
`;
    const truncated = `${validTriangle}solid partial
facet normal 0 0 1
outer loop
vertex 0 0 0
`;
    const result = importStl(truncated);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/truncated|途中/);
  });

  it('rejects an ASCII STL vertex outside the representable coordinate range', () => {
    const result = importStl(`solid range
facet normal 0 0 1
outer loop
vertex 1e39 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
endsolid range
`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/vertex|頂点/);
  });

  it('rejects binary STL data whose declared triangle count does not match its byte length', () => {
    const truncated = binaryStl(1).slice(0, 84 + 49);
    const truncatedResult = importStl(truncated);
    expect(truncatedResult.ok).toBe(false);
    if (!truncatedResult.ok) expect(truncatedResult.error).toMatch(/length|長さ/);

    const wrongCount = binaryStl(2, 1);
    const wrongCountResult = importStl(wrongCount);
    expect(wrongCountResult.ok).toBe(false);
    if (!wrongCountResult.ok) expect(wrongCountResult.error).toMatch(/length|長さ/);
  });

  it('preserves more than 65,535 object boundaries in Mokei binary STL', () => {
    const result = importStl(mokeiBinaryStlWithOneTrianglePerObject(65_537));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.objects).toHaveLength(65_537);
  });
});

describe('extreme and malformed project input', () => {
  it('rejects project JSON containing NaN or Infinity literals', () => {
    const prefix = '{"format":"mokei-project","version":1,"scene":{"version":1,"objects":';
    const suffix = '}}';
    expect(parseProject(`${prefix}[]${suffix}`).ok).toBe(true);
    expect(parseProject(projectWithObject(primitiveObject()).replace('"x":0', '"x":NaN')).ok).toBe(false);
    expect(parseProject(projectWithObject(primitiveObject()).replace('"x":0', '"x":Infinity')).ok).toBe(false);
  });

  it('rejects huge project coordinates instead of silently replacing them with defaults', () => {
    const overflow = primitiveObject({ position: { x: 1e309, y: 0, z: 0 } });
    const overflowText = projectWithObject(overflow).replace('"x":null', '"x":1e309');
    const overflowResult = parseProject(overflowText);
    expect(overflowResult.ok).toBe(false);

    const float32Overflow = primitiveObject({ position: { x: 1e39, y: 0, z: 0 } });
    expect(parseProject(projectWithObject(float32Overflow)).ok).toBe(false);
  });

  it('rejects mesh geometry with incomplete positions or out-of-range indices', () => {
    expect(parseProject(projectWithObject(meshObject({ positions: [0, 0], indices: [0, 1, 2] }))).ok).toBe(false);
    expect(parseProject(projectWithObject(meshObject({ positions: [0, 0, 0], indices: [0, 1, 2] }))).ok).toBe(false);
    expect(parseProject(projectWithObject(meshObject({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 3] }))).ok).toBe(false);
  });
});

describe('large export regressions', () => {
  it('does not embed editor bookkeeping arrays in exported GLB JSON', async () => {
    const scene: SceneData = {
      version: 1,
      objects: [{
        id: 'mesh-1',
        name: 'Mesh',
        kind: 'mesh',
        color: '#8ab4f8',
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        geometry: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }
      }]
    };
    const exported = await exportScene(scene, 'glb');
    const data = exported.data as ArrayBuffer;
    const jsonLength = new DataView(data).getUint32(12, true);
    const json = new TextDecoder().decode(new Uint8Array(data, 20, jsonLength));
    expect(json).not.toContain('geometryPositions');
    expect(json).not.toContain('geometryIndices');
  });

  it('fails OBJ and STL exports instead of writing coordinates that cannot be represented', async () => {
    const scene: SceneData = {
      version: 1,
      objects: [{
        id: 'overflow-mesh',
        name: 'Overflow Mesh',
        kind: 'mesh',
        color: '#8ab4f8',
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1e38, y: 1, z: 1 },
        geometry: { positions: [0, 0, 0, 1e38, 0, 0, 0, 1, 0], indices: [0, 1, 2] }
      }]
    };
    await expect(exportScene(scene, 'obj')).rejects.toThrow(/out of range|書き出せない/);
    await expect(exportScene(scene, 'stl')).rejects.toThrow(/out of range|書き出せない/);
  });

  it('uses binary STL for scenes whose ASCII STL would exceed the import size limit', async () => {
    const triangleCount = 853_000;
    const indices = new Array<number>(triangleCount * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i % 3;
    const makeObject = (id: string, x: number): ModelObject => ({
      id,
      name: id,
      kind: 'mesh',
      color: '#8ab4f8',
      position: { x, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      geometry: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: indices.slice(0, Math.floor(indices.length / 2)) }
    });
    const scene: SceneData = {
      version: 1,
      objects: [makeObject('large-mesh-1', 0), makeObject('large-mesh-2', 4)]
    };
    const exported = await exportScene(scene, 'stl');
    expect(typeof exported.data).not.toBe('string');
    if (typeof exported.data === 'string') return;
    expect(exported.data.byteLength).toBe(84 + triangleCount * 50);
    const imported = await importFile('stl', exported.data);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.value.objects).toHaveLength(2);
      expect(imported.value.objects[0].geometry?.indices.length).toBe(Math.floor((triangleCount * 3) / 2));
      expect(imported.value.objects[1].geometry?.indices.length).toBe(Math.floor((triangleCount * 3) / 2));
    }
  }, 30_000);
});

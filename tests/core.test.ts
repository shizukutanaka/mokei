import { describe, expect, it, vi } from 'vitest';
import { createPrimitive, SceneStore, sampleScene, validateScene } from '../src/core/scene';
import { parseProject, serializeProject } from '../src/core/project';
import { exportScene, importFile, importObj, importStl } from '../src/core/exchange';
import { worldBounds } from '../src/core/geometry';
import type { SceneData } from '../src/core/types';
import { vec3, vec3NearlyEqual } from '../src/core/types';

function fixtureScene(): SceneData {
  const scene = sampleScene();
  scene.objects[0].position = vec3(1.25, 0.5, -0.75);
  scene.objects[0].rotation = vec3(0.2, 0.4, 0.1);
  scene.objects[0].scale = vec3(1.5, 0.8, 1.2);
  scene.objects[1].position = vec3(-2.2, 0.5, 1.4);
  scene.objects[1].rotation = vec3(-0.1, 0.7, 0.3);
  scene.objects[1].scale = vec3(0.9, 1.4, 0.9);
  scene.objects[2].position = vec3(0.2, 1.1, 2.6);
  scene.objects[2].scale = vec3(1.1, 1.1, 1.1);
  for (const [index, kind] of (['cone', 'torus', 'plane'] as const).entries()) {
    const object = createPrimitive(kind, 1);
    object.position = vec3(2.5 + index * 0.7, kind === 'plane' ? 0 : 0.5, -1.5 + index * 0.4);
    object.rotation = vec3(0.1 * index, 0.2 * index, -0.05 * (index + 1));
    object.scale = vec3(0.8 + index * 0.2, 0.9, 1.1 - index * 0.1);
    object.color = ['#e89af0', '#f0e68c', '#89c9f0'][index];
    scene.objects.push(object);
  }
  return scene;
}


function minimalGlbWithJson(json: unknown): ArrayBuffer {
  const text = JSON.stringify(json);
  const padded = text + ' '.repeat((4 - (text.length % 4)) % 4);
  const jsonBytes = new TextEncoder().encode(padded);
  const buffer = new ArrayBuffer(20 + jsonBytes.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, buffer.byteLength, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buffer, 20).set(jsonBytes);
  return buffer;
}

function expectTransformsClose(before: SceneData, after: SceneData) {
  expect(after.objects.length).toBe(before.objects.length);
  for (let i = 0; i < before.objects.length; i++) {
    expect(vec3NearlyEqual(after.objects[i].position, before.objects[i].position, 1e-4), `position ${i}`).toBe(true);
    expect(vec3NearlyEqual(after.objects[i].rotation, before.objects[i].rotation, 1e-4), `rotation ${i}`).toBe(true);
    expect(vec3NearlyEqual(after.objects[i].scale, before.objects[i].scale, 1e-4), `scale ${i}`).toBe(true);
  }
}

function expectWorldBoundsClose(before: SceneData, after: SceneData) {
  const a = worldBounds(before);
  const b = worldBounds(after);
  expect(b.length).toBe(a.length);
  for (let i = 0; i < a.length; i++) {
    expect(vec3NearlyEqual(b[i].min, a[i].min, 2e-4), `min bound ${i}`).toBe(true);
    expect(vec3NearlyEqual(b[i].max, a[i].max, 2e-4), `max bound ${i}`).toBe(true);
  }
}

describe('project serialization', () => {
  it('round-trips a project exactly', () => {
    const scene = fixtureScene();
    const parsed = parseProject(serializeProject(scene));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual(scene);
  });

  it('rejects malformed, wrong-format, and duplicate-id input without throwing', () => {
    expect(parseProject('not json').ok).toBe(false);
    expect(parseProject('{"format":"other"}').ok).toBe(false);
    const duplicate = fixtureScene();
    duplicate.objects[1].id = duplicate.objects[0].id;
    expect(validateScene(duplicate)).toBeNull();
  });
});

describe('history', () => {
  it('supports undo and redo', () => {
    const store = new SceneStore({ version: 1, objects: [] });
    const added = store.addPrimitive('box');
    expect(store.scene.objects).toHaveLength(1);
    expect(store.undo()).toBe(true);
    expect(store.scene.objects).toHaveLength(0);
    expect(store.redo()).toBe(true);
    expect(store.scene.objects[0].id).toBe(added.id);
  });

  it('caps undo history at 50 entries', () => {
    const store = new SceneStore({ version: 1, objects: [] });
    for (let i = 0; i < 60; i++) store.addPrimitive('box');
    expect(store.historyDepth()).toBe(50);
    let undoCount = 0;
    while (store.undo()) undoCount++;
    expect(undoCount).toBe(50);
  });

  it('duplicates, edits color, and deletes the selected object', () => {
    const store = new SceneStore({ version: 1, objects: [] });
    const original = store.addPrimitive('cone');
    store.updateObject(original.id, { color: '#112233' });
    store.duplicateSelected();
    expect(store.scene.objects).toHaveLength(2);
    const copy = store.scene.objects[1];
    expect(copy.id).not.toBe(original.id);
    expect(copy.color).toBe('#112233');
    expect(copy.position.x).toBeCloseTo(original.position.x + 0.6);
    expect(store.selectedId).toBe(copy.id);
    store.deleteSelected();
    expect(store.scene.objects).toHaveLength(1);
    expect(store.scene.objects[0].id).toBe(original.id);
  });
});

describe('standard format round trips', () => {
  it('GLB preserves object count, transforms, colors, and world bounds', async () => {
    const before = fixtureScene();
    const exported = await exportScene(before, 'glb');
    const imported = await importFile('glb', exported.data);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expectTransformsClose(before, imported.value);
    expectWorldBoundsClose(before, imported.value);
    expect(imported.value.objects[0].color).toBe(before.objects[0].color);
  });

  it('OBJ preserves object count, transforms, colors, and world bounds', async () => {
    const before = fixtureScene();
    const exported = await exportScene(before, 'obj');
    const imported = await importFile('obj', exported.data);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expectTransformsClose(before, imported.value);
    expectWorldBoundsClose(before, imported.value);
    expect(imported.value.objects[0].color).toBe(before.objects[0].color);
  });

  it('STL preserves object count, transforms, colors, and world bounds for Mokei exports', async () => {
    const before = fixtureScene();
    const exported = await exportScene(before, 'stl');
    const imported = await importFile('stl', exported.data);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expectTransformsClose(before, imported.value);
    expectWorldBoundsClose(before, imported.value);
    expect(imported.value.objects[0].color).toBe(before.objects[0].color);
  });

  it('STL metadata round-trips when Node Buffer is unavailable', async () => {
    vi.stubGlobal('Buffer', undefined);
    try {
      const before = fixtureScene();
      const exported = await exportScene(before, 'stl');
      const imported = await importFile('stl', exported.data);
      expect(imported.ok).toBe(true);
      if (!imported.ok) return;
      expectTransformsClose(before, imported.value);
      expectWorldBoundsClose(before, imported.value);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});


describe('first success scenario', () => {
  it('place, transform, export GLB, and reload to the same visible shape within the workflow budget', async () => {
    const started = performance.now();
    const store = new SceneStore({ version: 1, objects: [] });
    const box = store.addPrimitive('box');
    store.updateObject(box.id, {
      position: vec3(1.2, 0.5, -0.4),
      rotation: vec3(0, 0.35, 0),
      scale: vec3(1.6, 0.7, 1.1)
    });
    const exported = await exportScene(store.scene, 'glb');
    const reloaded = await importFile('glb', exported.data);
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.value.objects).toHaveLength(1);
    expectWorldBoundsClose(store.scene, reloaded.value);
    expect(performance.now() - started).toBeLessThan(5 * 60 * 1000);
  });
});

describe('broken input handling', () => {
  it('does not throw for corrupt GLB data', async () => {
    const result = await importFile('glb', new Uint8Array([1, 2, 3, 4, 5]).buffer);
    expect(result.ok).toBe(false);
  });

  it('rejects GLB files that would load external resources', async () => {
    const external = minimalGlbWithJson({
      asset: { version: '2.0' },
      buffers: [{ uri: 'https://example.invalid/model.bin', byteLength: 4 }]
    });
    const result = await importFile('glb', external);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('external references');
  });

  it('does not throw for corrupt OBJ input', () => {
    expect(importObj('v 0 0 0\nf 1 2 3\n').ok).toBe(false);
    expect(importObj('v nope 0 0\n').ok).toBe(false);
    expect(importObj('').ok).toBe(false);
    expect(importObj('v 0 0 0\nv 1 0 0\nv 0 1 0\no Bad\n# mokei_name %\nf 1 2 3\n').ok).toBe(true);
  });

  it('does not throw for corrupt STL input', () => {
    expect(importStl('solid broken\nvertex 0 0\nendsolid').ok).toBe(false);
    expect(importStl(new Uint8Array([1, 2, 3]).buffer).ok).toBe(false);
  });
});


describe('external format input', () => {
  it('imports a plain OBJ without Mokei metadata', () => {
    const result = importObj(`v 0 0 0
v 1 0 0
v 0 1 0
o Triangle
f 1 2 3
`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.objects).toHaveLength(1);
      expect(result.value.objects[0].name).toBe('Triangle');
    }
  });

  it('imports a plain ASCII STL without Mokei metadata', () => {
    const ascii = `solid triangle
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 1 0 0
vertex 0 1 0
endloop
endfacet
endsolid triangle
`;
    const result = importStl(ascii);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.objects).toHaveLength(1);
  });

  it('imports a valid binary STL', () => {
    const buffer = new ArrayBuffer(84 + 50);
    const view = new DataView(buffer);
    view.setUint32(80, 1, true);
    let offset = 84 + 12;
    for (const [x, y, z] of [[0, 0, 0], [1, 0, 0], [0, 1, 0]]) {
      view.setFloat32(offset, x, true);
      view.setFloat32(offset + 4, y, true);
      view.setFloat32(offset + 8, z, true);
      offset += 12;
    }
    const result = importStl(buffer);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.objects).toHaveLength(1);
  });
});

describe('performance fixture', () => {
  it('handles a 100-primitive scene with fast core operations', async () => {
    const store = new SceneStore({ version: 1, objects: [] });
    const started = performance.now();
    for (let i = 0; i < 100; i++) {
      const object = store.addPrimitive(i % 2 ? 'box' : 'sphere');
      store.updateObject(object.id, {
        position: vec3((i % 10) * 1.3, 0.5, Math.floor(i / 10) * 1.3),
        scale: vec3(0.8, 0.8 + (i % 5) * 0.05, 0.8)
      });
    }
    const editingMs = performance.now() - started;
    const serializationStarted = performance.now();
    const project = serializeProject(store.scene);
    const parsed = parseProject(project);
    const serializationMs = performance.now() - serializationStarted;
    expect(parsed.ok).toBe(true);
    expect(editingMs).toBeLessThan(1000);
    expect(serializationMs).toBeLessThan(200);
    console.log(`100-object core editing: ${editingMs.toFixed(2)}ms; project serialize+parse: ${serializationMs.toFixed(2)}ms`);
  });
});

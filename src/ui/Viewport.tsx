import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { SceneStore } from '../core/scene';
import { applyObjectTransform, objectToMesh } from '../core/geometry';
import type { ModelObject } from '../core/types';


function disposeObjectMesh(mesh: THREE.Mesh): void {
  if (mesh.userData.mokeiKind === 'mesh') mesh.geometry.dispose();
  const material = mesh.material as THREE.Material | THREE.Material[];
  if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
  else material?.dispose();
}

function meshMatchesObject(mesh: THREE.Mesh, object: ModelObject): boolean {
  if (mesh.userData.mokeiKind !== object.kind) return false;
  if (object.kind !== 'mesh') return true;
  return mesh.userData.geometryPositions === object.geometry?.positions
    && mesh.userData.geometryIndices === object.geometry?.indices;
}

function updateMeshFromObject(mesh: THREE.Mesh, object: ModelObject): void {
  mesh.name = object.name;
  applyObjectTransform(mesh, object);
  const material = mesh.material as THREE.MeshLambertMaterial;
  material.color.set(object.color);
  material.side = object.kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide;
  mesh.userData.geometryPositions = object.geometry?.positions;
  mesh.userData.geometryIndices = object.geometry?.indices;
}

export type TransformMode = 'translate' | 'rotate' | 'scale';

interface ViewportProps {
  store: SceneStore;
  revision: number;
  mode: TransformMode;
  onSelect: (id: string | null) => void;
}

export function Viewport({ store, revision, mode, onSelect }: ViewportProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const objectRootRef = useRef<THREE.Group | null>(null);
  const transformRef = useRef<TransformControls | null>(null);
  const orbitRef = useRef<OrbitControls | null>(null);
  const meshByIdRef = useRef(new Map<string, THREE.Mesh>());
  const scheduleRenderRef = useRef<() => void>(() => {});
  const storeRef = useRef(store);
  const onSelectRef = useRef(onSelect);
  storeRef.current = store;
  onSelectRef.current = onSelect;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#101418');
    const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 500);
    camera.position.set(5, 4, 7);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const ambient = new THREE.HemisphereLight('#ffffff', '#28303a', 1.7);
    const key = new THREE.DirectionalLight('#ffffff', 2.4);
    key.position.set(4, 7, 5);
    scene.add(ambient, key);

    const grid = new THREE.GridHelper(10, 20, '#4c5968', '#26313d');
    scene.add(grid);
    scene.add(new THREE.AxesHelper(1.4));

    const objectRoot = new THREE.Group();
    scene.add(objectRoot);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.set(0, 0.5, 0);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setMode(mode);
    transform.setSize(0.82);
    scene.add(transform.getHelper());
    transform.addEventListener('mouseDown', () => {
      orbit.enabled = false;
      scheduleRenderRef.current();
    });
    transform.addEventListener('objectChange', () => {
      scheduleRenderRef.current();
    });
    transform.addEventListener('mouseUp', () => {
      orbit.enabled = true;
      scheduleRenderRef.current();
      const mesh = transform.object as THREE.Mesh | undefined;
      const id = mesh?.userData.mokeiId as string | undefined;
      if (!mesh || !id) return;
      storeRef.current.updateObject(id, {
        position: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z },
        rotation: { x: mesh.rotation.x, y: mesh.rotation.y, z: mesh.rotation.z },
        scale: { x: mesh.scale.x, y: mesh.scale.y, z: mesh.scale.z }
      });
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    renderer.domElement.addEventListener('pointerdown', (event) => {
      downX = event.clientX;
      downY = event.clientY;
    });
    renderer.domElement.addEventListener('pointerup', (event) => {
      if (transform.dragging) return;
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects([...meshByIdRef.current.values()], false);
      onSelectRef.current(hits[0]?.object.userData.mokeiId ?? null);
    });

    const resize = () => {
      const width = Math.max(host.clientWidth, 1);
      const height = Math.max(host.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      scheduleRenderRef.current();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    let frame = 0;
    let renderCount = 0;
    const render = () => {
      frame = 0;
      orbit.update();
      const renderStarted = performance.now();
      renderer.render(scene, camera);
      const renderMs = performance.now() - renderStarted;
      renderCount++;
      (window as unknown as { __mokeiRenderStats?: unknown }).__mokeiRenderStats = {
        renderCount,
        lastRenderMs: renderMs,
        lastRenderCompletedAt: performance.now(),
        measuredAt: performance.now()
      };
    };
    const scheduleRender = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };
    scheduleRenderRef.current = scheduleRender;
    orbit.addEventListener('change', scheduleRender);
    scheduleRender();

    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;
    objectRootRef.current = objectRoot;
    transformRef.current = transform;
    orbitRef.current = orbit;

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      orbit.removeEventListener('change', scheduleRender);
      transform.dispose();
      orbit.dispose();
      renderer.dispose();
      host.removeChild(renderer.domElement);
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) disposeObjectMesh(mesh);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    transformRef.current?.setMode(mode);
    scheduleRenderRef.current();
  }, [mode]);

  useEffect(() => {
    const root = objectRootRef.current;
    const transform = transformRef.current;
    if (!root || !transform) return;

    const liveIds = new Set<string>();
    for (const object of store.scene.objects) {
      liveIds.add(object.id);
      let mesh = meshByIdRef.current.get(object.id);
      if (mesh && !meshMatchesObject(mesh, object)) {
        if (transform.object === mesh) transform.detach();
        root.remove(mesh);
        disposeObjectMesh(mesh);
        meshByIdRef.current.delete(object.id);
        mesh = undefined;
      }
      if (!mesh) {
        mesh = objectToMesh(object);
        meshByIdRef.current.set(object.id, mesh);
      } else {
        updateMeshFromObject(mesh, object);
      }
      root.add(mesh);
    }

    for (const [id, mesh] of [...meshByIdRef.current]) {
      if (liveIds.has(id)) continue;
      if (transform.object === mesh) transform.detach();
      root.remove(mesh);
      disposeObjectMesh(mesh);
      meshByIdRef.current.delete(id);
    }

    for (const [id, mesh] of meshByIdRef.current) {
      const material = mesh.material as THREE.MeshLambertMaterial;
      material.emissive.set(id === store.selectedId ? '#233a55' : '#000000');
    }

    const selected = store.selectedId ? meshByIdRef.current.get(store.selectedId) : undefined;
    if (selected) transform.attach(selected);
    else transform.detach();
    scheduleRenderRef.current();
  }, [revision, store, store.selectedId]);

  return <div className="viewport" ref={hostRef} data-testid="viewport" />;
}

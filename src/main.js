import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { ROBLOX_MATERIALS, createTerrainPBRMaterial } from './materials.js';
import { VoxelTerrain } from './voxelTerrain.js';
import { createRobloxWaterMaterial, RobloxGrassSystem } from './waterAndGrass.js';
import { KashReferenceCharacter } from './character.js';
import {
  exportHeightmapPNG,
  exportColormapPNG,
  exportOBJAndMTL,
  exportRobloxLuauScript,
  exportRegionOBJ,
} from './exporters.js';
import { createTerrainBridge } from './bridge.js';
import { listProjects, saveProject, loadProject, deleteProject } from './projects.js';
import { parseObjToBrushTip } from './customMeshTip.js';
import { IslandEnvironmentSystem } from './foliageAndVfx.js';

// ---------- App State ----------
const state = {
  projectId: null,
  projectName: 'My Roblox Terrain',
  editorReady: false,

  tab: 'sculpt',           // 'sculpt' | 'select' | 'shapes' | 'world'
  tool: 'add',             // 'add' | 'subtract' | 'cave' | 'chisel' | 'erode' | 'grow' | 'smooth' | 'flatten' | 'noise' | 'terrace' | 'ramp' | 'paint' | 'grass'
  brushSize: 20,
  brushStrength: 0.65,
  brushShape: 'sphere',    // 'sphere' | 'cube' | 'cylinder' | 'cone' | 'pyramid' | 'custom'
  brushHeightScale: 1.0,
  brushRotDeg: 0,
  brushFalloff: 'smooth',  // 'hard' | 'smooth' | 'soft'
  planeLock: false,
  autoMaterial: false,
  customTip: null,         // { name, res, mask, previewGeometry }
  materialId: 1,           // Grass
  patchGrassLength: 0.9,
  grassErase: false,

  shape: 'mountain',       // 'mountain' | 'wedge' | 'torus' | 'sphere' | 'box' | 'cylinder'
  shapeMode: 'add',        // 'add' | 'carve'
  shapeSize: 48,
  shapeHeight: 44,
  shapeRotDeg: 0,

  procBiome: 'hills',
  procSeed: 42,
  procElev: 1.0,
  procRough: 1.0,
  procOctaves: 4,
  procOcean: true,

  waterLevel: 32,
  grassEnabled: true,
  grassLength: 0.7,
  windSpeed: 12,
  windAngleDeg: 25,
  lighting: 'day',

  placingKash: false,
  wireframe: false,
};

// ---------- Three.js Scene Setup ----------
const viewport = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#8ec2f0');
scene.fog = new THREE.FogExp2('#8ec2f0', 0.00095);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 1, 2800);

// Lighting
const hemiLight = new THREE.HemisphereLight('#cde4ff', '#4b453c', 0.85);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#fff6e5', 2.0);
sunLight.position.set(160, 230, 110);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 20;
sunLight.shadow.camera.far = 1000;
const dShadow = 340;
sunLight.shadow.camera.left = -dShadow;
sunLight.shadow.camera.right = dShadow;
sunLight.shadow.camera.top = dShadow;
sunLight.shadow.camera.bottom = -dShadow;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);

let boundsGrid = null;
function rebuildBoundsGrid(dims) {
  if (boundsGrid) {
    scene.remove(boundsGrid);
    boundsGrid.geometry.dispose();
  }
  const size = Math.max(dims.width, dims.depth);
  boundsGrid = new THREE.GridHelper(size, Math.round(size / 16), '#3a4256', '#252834');
  boundsGrid.position.y = 0.2;
  boundsGrid.material.transparent = true;
  boundsGrid.material.opacity = 0.45;
  scene.add(boundsGrid);
}

const fallbackPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -16);

// ---------- Toast ----------
const toastEl = document.getElementById('toast');
let toastTimer = null;
function showToast(msg, ms = 2200) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), ms);
}

// ---------- Terrain, Water, Grass, Kash ----------
const pbr = createTerrainPBRMaterial();
const waterMat = createRobloxWaterMaterial();
const terrain = new VoxelTerrain(scene, pbr.material, waterMat.material, 128, 40, 128);
const grassSystem = new RobloxGrassSystem(scene);
const envSystem = new IslandEnvironmentSystem(scene);
const kash = new KashReferenceCharacter(scene);

let envRebuildTimer = null;
terrain.onGrassDirty = () => {
  grassSystem.rebuild(terrain.getAllGrassSpots());
  kash.snapToTerrain(terrain);
  clearTimeout(envRebuildTimer);
  envRebuildTimer = setTimeout(() => {
    envSystem.rebuildFromTerrain(terrain);
  }, isSculpting ? 260 : 10);
};

// ---------- Lighting Presets ----------
const LIGHT_PRESETS = {
  day: {
    sky: '#8ec2f0', fog: '#9ec8ed', fogDensity: 0.00095,
    sunColor: '#fff6e5', sunIntensity: 2.0, sunPos: [160, 230, 110],
    hemiSky: '#cde4ff', hemiGround: '#4b453c', hemiIntensity: 0.85,
  },
  sunset: {
    sky: '#d97a54', fog: '#c96f55', fogDensity: 0.00125,
    sunColor: '#ffb36b', sunIntensity: 2.2, sunPos: [260, 75, -120],
    hemiSky: '#ffc49b', hemiGround: '#3d2a33', hemiIntensity: 0.72,
  },
  overcast: {
    sky: '#8c99a8', fog: '#8c99a8', fogDensity: 0.0014,
    sunColor: '#dfe7f2', sunIntensity: 1.15, sunPos: [80, 260, 80],
    hemiSky: '#c6d1de', hemiGround: '#45484f', hemiIntensity: 1.05,
  },
};

function applyLighting(name) {
  const p = LIGHT_PRESETS[name] || LIGHT_PRESETS.day;
  state.lighting = name;
  scene.background.set(p.sky);
  scene.fog.color.set(p.fog);
  scene.fog.density = p.fogDensity;
  sunLight.color.set(p.sunColor);
  sunLight.intensity = p.sunIntensity;
  sunLight.position.set(p.sunPos[0], p.sunPos[1], p.sunPos[2]);
  hemiLight.color.set(p.hemiSky);
  hemiLight.groundColor.set(p.hemiGround);
  hemiLight.intensity = p.hemiIntensity;

  const sunDir = sunLight.position.clone().normalize();
  waterMat.uniforms.uSunDir.value.copy(sunDir);
  waterMat.uniforms.uSkyColor.value.set(p.sky);
  grassSystem.uniforms.uSunDir.value.copy(sunDir);
}

// ---------- 3D Brush / Shape Cursor & Ramp Line ----------
const cursorGroup = new THREE.Group();
scene.add(cursorGroup);

const cursorWireMat = new THREE.MeshBasicMaterial({
  color: '#335fff',
  wireframe: true,
  transparent: true,
  opacity: 0.55,
  depthTest: true,
});
const cursorRingMat = new THREE.MeshBasicMaterial({
  color: '#ffffff',
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0.85,
  depthTest: false,
});

const ringMesh = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 36), cursorRingMat);
ringMesh.rotation.x = -Math.PI / 2;
cursorGroup.add(ringMesh);

const rampLineMat = new THREE.LineBasicMaterial({ color: '#335fff' });
let rampLine = null;
function updateRampLine(a, b) {
  if (rampLine) {
    scene.remove(rampLine);
    rampLine.geometry.dispose();
    rampLine = null;
  }
  if (!a || !b) return;
  const geom = new THREE.BufferGeometry().setFromPoints([a, b]);
  rampLine = new THREE.Line(geom, rampLineMat);
  scene.add(rampLine);
}

let previewMesh = null;
function rebuildPreviewGeometry() {
  if (previewMesh) {
    cursorGroup.remove(previewMesh);
    previewMesh.geometry.dispose();
  }
  let geom;
  if (state.tab === 'shapes') {
    const rx = state.shapeSize * 0.5;
    const ry = state.shapeHeight * 0.5;
    if (state.shape === 'box') {
      geom = new THREE.BoxGeometry(state.shapeSize, state.shapeHeight, state.shapeSize);
    } else if (state.shape === 'cylinder') {
      geom = new THREE.CylinderGeometry(rx, rx, state.shapeHeight, 20);
    } else if (state.shape === 'torus') {
      geom = new THREE.TorusGeometry(rx * 0.72, Math.max(4, rx * 0.28), 12, 28);
    } else if (state.shape === 'wedge') {
      const shape2d = new THREE.Shape();
      shape2d.moveTo(-rx, -ry);
      shape2d.lineTo(rx, -ry);
      shape2d.lineTo(rx, ry);
      shape2d.closePath();
      geom = new THREE.ExtrudeGeometry(shape2d, { depth: state.shapeSize, bevelEnabled: false });
      geom.translate(0, 0, -rx);
      geom.rotateY(-Math.PI / 2);
    } else if (state.shape === 'mountain') {
      geom = new THREE.ConeGeometry(rx, state.shapeHeight * 1.6, 16, 4);
      geom.translate(0, state.shapeHeight * 0.45, 0);
    } else {
      geom = new THREE.SphereGeometry(rx, 16, 12);
      geom.scale(1, ry / rx, 1);
    }
    cursorWireMat.color.set(state.shapeMode === 'carve' ? '#f74b52' : '#335fff');
    ringMesh.visible = false;
  } else {
    const r = state.brushSize;
    const ry = r * state.brushHeightScale;
    if (state.brushShape === 'cube') {
      geom = new THREE.BoxGeometry(r * 2, ry * 2, r * 2);
    } else if (state.brushShape === 'cylinder') {
      geom = new THREE.CylinderGeometry(r, r, ry * 2.2, 20);
    } else if (state.brushShape === 'cone') {
      geom = new THREE.ConeGeometry(r, ry * 2, 18);
    } else if (state.brushShape === 'pyramid') {
      geom = new THREE.ConeGeometry(r * 1.15, ry * 2, 4);
      geom.rotateY(Math.PI / 4);
    } else if (state.brushShape === 'custom' && state.customTip) {
      geom = state.customTip.previewGeometry.clone();
      geom.scale(r, ry, r);
    } else {
      geom = new THREE.SphereGeometry(r, 16, 12);
      geom.scale(1, state.brushHeightScale, 1);
    }
    const isCarve = state.tool === 'subtract' || state.tool === 'cave' || state.tool === 'chisel' || state.tool === 'erode';
    cursorWireMat.color.set(isCarve ? '#f74b52' : state.tool === 'grass' ? '#00b06f' : '#335fff');
    ringMesh.visible = true;
    ringMesh.scale.set(r, r, 1);
  }

  previewMesh = new THREE.Mesh(geom, cursorWireMat);
  cursorGroup.add(previewMesh);
}
rebuildPreviewGeometry();
cursorGroup.visible = false;

// ---------- Camera ----------
const camState = {
  target: new THREE.Vector3(0, 36, 0),
  yaw: 0.72,
  pitch: 0.46,
  distance: 230,
  orbiting: false,
  panning: false,
  lastX: 0,
  lastY: 0,
  keys: new Set(),
};

function updateCameraTransform() {
  const cp = Math.cos(camState.pitch);
  const sp = Math.sin(camState.pitch);
  const sy = Math.sin(camState.yaw);
  const cy = Math.cos(camState.yaw);

  camera.position.set(
    camState.target.x + camState.distance * cp * sy,
    camState.target.y + camState.distance * sp,
    camState.target.z + camState.distance * cp * cy
  );
  camera.lookAt(camState.target);
}
updateCameraTransform();

function resizeViewport() {
  const w = viewport.clientWidth || window.innerWidth;
  const h = viewport.clientHeight || window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}

// ---------- Raycasting & Sculpting Interaction ----------
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let isSculpting = false;
let activeStrokeId = null;
let strokeDabCount = 0;
let flattenPlaneY = 0;
let rampStartPt = null;
let lastHitPoint = null;
let lastHitNormal = new THREE.Vector3(0, 1, 0);
let lastSculptTime = 0;

function raycastTerrain(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);

  const targets = terrain.getRaycastTargets();
  if (targets.length > 0) {
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length > 0) {
      return {
        point: hits[0].point.clone(),
        normal: hits[0].face ? hits[0].face.normal.clone().normalize() : new THREE.Vector3(0, 1, 0),
      };
    }
  }

  const pt = new THREE.Vector3();
  if (raycaster.ray.intersectPlane(fallbackPlane, pt)) {
    const dims = terrain.getWorldDimensions();
    if (Math.abs(pt.x) <= dims.width * 0.55 && Math.abs(pt.z) <= dims.depth * 0.55) {
      return { point: pt, normal: new THREE.Vector3(0, 1, 0) };
    }
  }
  return null;
}

function updateCursorAt(clientX, clientY) {
  if (camState.orbiting || camState.panning) {
    cursorGroup.visible = false;
    return null;
  }
  const hit = raycastTerrain(clientX, clientY);
  if (!hit) {
    cursorGroup.visible = false;
    lastHitPoint = null;
    return null;
  }
  lastHitPoint = hit.point;
  lastHitNormal = hit.normal;

  cursorGroup.visible = !state.placingKash && state.tab !== 'world' && state.tab !== 'select';
  cursorGroup.position.copy(hit.point);
  if (state.tab === 'shapes') {
    cursorGroup.rotation.set(0, (state.shapeRotDeg * Math.PI) / 180, 0);
  } else {
    cursorGroup.rotation.set(0, (state.brushRotDeg * Math.PI) / 180, 0);
  }
  return hit;
}

function doSculptStep(hit) {
  if (!hit) return;
  terrain.applyBrush({
    tool: state.tool,
    center: hit.point,
    normal: hit.normal,
    radius: state.brushSize,
    strength: state.brushStrength,
    shape: state.brushShape,
    falloffType: state.brushFalloff,
    heightScale: state.brushHeightScale,
    rotationY: (state.brushRotDeg * Math.PI) / 180,
    planeLock: state.planeLock,
    autoMaterial: state.autoMaterial,
    customTip: state.customTip,
    materialId: state.materialId,
    flattenY: flattenPlaneY,
    grassLength: state.patchGrassLength,
    grassErase: state.grassErase,
  });
}

// ---------- 3D Region Selection & Interactive Move / Resize / Rotate Gizmo ----------
const selectionGroup = new THREE.Group();
scene.add(selectionGroup);

const selGizmoPivot = new THREE.Group();
scene.add(selGizmoPivot);

const transformControls = new TransformControls(camera, renderer.domElement);
transformControls.setMode('translate');
transformControls.setSize(0.85);
scene.add(transformControls.getHelper ? transformControls.getHelper() : transformControls);

let isDraggingGizmo = false;
transformControls.addEventListener('dragging-changed', (e) => {
  isDraggingGizmo = Boolean(e.value);
});

const selBoxMat = new THREE.LineBasicMaterial({ color: '#335fff' });
let selBoxLines = null;
let selPreviewMesh = null;
let activeRegion = null;
let isSelectingBox = false;
let selStartPt = null;
const selTransform = { mx: 0, my: 0, mz: 0, sx: 1, sy: 1, sz: 1, rx: 0, ry: 0, rz: 0 };

const selInfoEl = document.getElementById('sel-info');
const inpSelMx = document.getElementById('inp-sel-mx');
const inpSelMy = document.getElementById('inp-sel-my');
const inpSelMz = document.getElementById('inp-sel-mz');
const inpSelSxz = document.getElementById('inp-sel-sxz');
const inpSelSy = document.getElementById('inp-sel-sy');
const inpSelRot = document.getElementById('inp-sel-rot');
const outSelMx = document.getElementById('out-sel-mx');
const outSelMy = document.getElementById('out-sel-my');
const outSelMz = document.getElementById('out-sel-mz');
const outSelSxz = document.getElementById('out-sel-sxz');
const outSelSy = document.getElementById('out-sel-sy');
const outSelRot = document.getElementById('out-sel-rot');

function setGizmoMode(mode) {
  transformControls.setMode(mode);
  document.querySelectorAll('#gizmo-mode-group .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.gmode === mode);
  });
}

document.querySelectorAll('#gizmo-mode-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => setGizmoMode(btn.dataset.gmode));
});

function syncSlidersFromTransform() {
  inpSelMx.value = String(Math.round(selTransform.mx));
  outSelMx.textContent = String(Math.round(selTransform.mx));
  inpSelMy.value = String(Math.round(selTransform.my));
  outSelMy.textContent = String(Math.round(selTransform.my));
  inpSelMz.value = String(Math.round(selTransform.mz));
  outSelMz.textContent = String(Math.round(selTransform.mz));
  const avgXZ = (selTransform.sx + selTransform.sz) * 0.5;
  inpSelSxz.value = String(Math.max(0.25, Math.min(2.5, avgXZ)));
  outSelSxz.textContent = `${avgXZ.toFixed(2)}x`;
  inpSelSy.value = String(Math.max(0.25, Math.min(2.5, selTransform.sy)));
  outSelSy.textContent = `${selTransform.sy.toFixed(2)}x`;
  const ryNorm = ((Math.round(selTransform.ry) % 360) + 360) % 360;
  inpSelRot.value = String(ryNorm);
  outSelRot.textContent = `${ryNorm} deg`;
}

function resetSelectionSliders() {
  selTransform.mx = 0; selTransform.my = 0; selTransform.mz = 0;
  selTransform.sx = 1; selTransform.sy = 1; selTransform.sz = 1;
  selTransform.rx = 0; selTransform.ry = 0; selTransform.rz = 0;
  syncSlidersFromTransform();
}

function clearSelection() {
  transformControls.detach();
  if (selBoxLines) {
    selGizmoPivot.remove(selBoxLines);
    selectionGroup.remove(selBoxLines);
    selBoxLines.geometry.dispose();
    selBoxLines = null;
  }
  if (selPreviewMesh) {
    selGizmoPivot.remove(selPreviewMesh);
    selPreviewMesh.geometry.dispose();
    selPreviewMesh = null;
  }
  activeRegion = null;
  resetSelectionSliders();
  selInfoEl.textContent = 'Drag on the terrain to select a 3D area, then Move, Resize, or Rotate it like a mesh.';
}

function updateSelectionBoxVisual(minPt, maxPt) {
  if (selBoxLines) {
    selGizmoPivot.remove(selBoxLines);
    selectionGroup.remove(selBoxLines);
    selBoxLines.geometry.dispose();
  }
  const sx = Math.max(4, Math.abs(maxPt[0] - minPt[0]));
  const sy = Math.max(4, Math.abs(maxPt[1] - minPt[1]));
  const sz = Math.max(4, Math.abs(maxPt[2] - minPt[2]));
  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(sx, sy, sz));
  selBoxLines = new THREE.LineSegments(edges, selBoxMat);
  selBoxLines.position.set(
    (minPt[0] + maxPt[0]) * 0.5,
    (minPt[1] + maxPt[1]) * 0.5,
    (minPt[2] + maxPt[2]) * 0.5
  );
  selectionGroup.add(selBoxLines);
}

function updateSelectionPreviewTransform() {
  if (!activeRegion) return;
  const [cx, cy, cz] = activeRegion.centerWorld;
  selGizmoPivot.position.set(cx + selTransform.mx, cy + selTransform.my, cz + selTransform.mz);
  selGizmoPivot.scale.set(selTransform.sx, selTransform.sy, selTransform.sz);
  selGizmoPivot.rotation.set(
    (selTransform.rx * Math.PI) / 180,
    (selTransform.ry * Math.PI) / 180,
    (selTransform.rz * Math.PI) / 180,
    'XYZ'
  );
  if (selPreviewMesh) {
    const transformed =
      Math.abs(selTransform.mx) > 0.1 || Math.abs(selTransform.my) > 0.1 || Math.abs(selTransform.mz) > 0.1 ||
      Math.abs(selTransform.sx - 1) > 0.01 || Math.abs(selTransform.sy - 1) > 0.01 || Math.abs(selTransform.sz - 1) > 0.01 ||
      Math.abs(selTransform.rx) > 0.1 || Math.abs(selTransform.ry) > 0.1 || Math.abs(selTransform.rz) > 0.1;
    selPreviewMesh.visible = transformed;
  }
}

transformControls.addEventListener('objectChange', () => {
  if (!activeRegion) return;
  const [cx, cy, cz] = activeRegion.centerWorld;
  selTransform.mx = selGizmoPivot.position.x - cx;
  selTransform.my = selGizmoPivot.position.y - cy;
  selTransform.mz = selGizmoPivot.position.z - cz;
  selTransform.sx = Math.max(0.2, Math.min(3.5, selGizmoPivot.scale.x));
  selTransform.sy = Math.max(0.2, Math.min(3.5, selGizmoPivot.scale.y));
  selTransform.sz = Math.max(0.2, Math.min(3.5, selGizmoPivot.scale.z));
  selTransform.rx = (selGizmoPivot.rotation.x * 180) / Math.PI;
  selTransform.ry = (selGizmoPivot.rotation.y * 180) / Math.PI;
  selTransform.rz = (selGizmoPivot.rotation.z * 180) / Math.PI;
  if (selPreviewMesh) selPreviewMesh.visible = true;
  syncSlidersFromTransform();
});

function selectWorldRegion(minPt, maxPt) {
  clearSelection();
  activeRegion = terrain.extractRegion({ min: minPt, max: maxPt });
  const [cx, cy, cz] = activeRegion.centerWorld;
  const [sw, sh, sd] = activeRegion.sizeWorld;

  selGizmoPivot.position.set(cx, cy, cz);
  selGizmoPivot.scale.set(1, 1, 1);
  selGizmoPivot.rotation.set(0, 0, 0);

  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(sw, sh, sd));
  selBoxLines = new THREE.LineSegments(edges, selBoxMat);
  selGizmoPivot.add(selBoxLines);

  if (activeRegion.previewGeometry) {
    const previewMat = new THREE.MeshStandardMaterial({
      color: '#5a82ff',
      roughness: 0.6,
      metalness: 0.1,
      transparent: true,
      opacity: 0.72,
    });
    selPreviewMesh = new THREE.Mesh(activeRegion.previewGeometry.clone(), previewMat);
    selPreviewMesh.visible = false;
    selGizmoPivot.add(selPreviewMesh);
  }

  transformControls.attach(selGizmoPivot);
  updateSelectionPreviewTransform();
  selInfoEl.textContent = `Selected ${sw} x ${sh} x ${sd} studs. Use 3D Move (2), Resize (3), or Rotate (4) gizmo.`;
}

inpSelMx.addEventListener('input', () => { selTransform.mx = Number(inpSelMx.value); outSelMx.textContent = String(selTransform.mx); updateSelectionPreviewTransform(); });
inpSelMy.addEventListener('input', () => { selTransform.my = Number(inpSelMy.value); outSelMy.textContent = String(selTransform.my); updateSelectionPreviewTransform(); });
inpSelMz.addEventListener('input', () => { selTransform.mz = Number(inpSelMz.value); outSelMz.textContent = String(selTransform.mz); updateSelectionPreviewTransform(); });
inpSelSxz.addEventListener('input', () => {
  const v = Number(inpSelSxz.value);
  selTransform.sx = v;
  selTransform.sz = v;
  outSelSxz.textContent = `${v.toFixed(2)}x`;
  updateSelectionPreviewTransform();
});
inpSelSy.addEventListener('input', () => {
  selTransform.sy = Number(inpSelSy.value);
  outSelSy.textContent = `${selTransform.sy.toFixed(2)}x`;
  updateSelectionPreviewTransform();
});
inpSelRot.addEventListener('input', () => {
  selTransform.ry = Number(inpSelRot.value);
  outSelRot.textContent = `${selTransform.ry} deg`;
  updateSelectionPreviewTransform();
});

document.getElementById('btn-sel-rot90').addEventListener('click', () => {
  if (!activeRegion) { showToast('Select a region first'); return; }
  selTransform.ry = (Math.round(selTransform.ry) + 90) % 360;
  syncSlidersFromTransform();
  updateSelectionPreviewTransform();
});

document.getElementById('btn-sel-reset').addEventListener('click', () => {
  resetSelectionSliders();
  updateSelectionPreviewTransform();
});

document.getElementById('btn-sel-clear').addEventListener('click', () => {
  clearSelection();
  showToast('Selection cleared');
});

document.getElementById('btn-sel-apply').addEventListener('click', () => {
  if (!activeRegion) { showToast('Drag on terrain to select an area first'); return; }
  terrain.commitRegion(activeRegion, {
    offset: [selTransform.mx, selTransform.my, selTransform.mz],
    scale: [selTransform.sx, selTransform.sy, selTransform.sz],
    rotationDeg: [selTransform.rx, selTransform.ry, selTransform.rz],
    duplicate: false,
  });
  clearSelection();
  showToast('Applied 3D region transform');
});

document.getElementById('btn-sel-dup').addEventListener('click', () => {
  if (!activeRegion) { showToast('Drag on terrain to select an area first'); return; }
  terrain.commitRegion(activeRegion, {
    offset: [selTransform.mx, selTransform.my, selTransform.mz],
    scale: [selTransform.sx, selTransform.sy, selTransform.sz],
    rotationDeg: [selTransform.rx, selTransform.ry, selTransform.rz],
    duplicate: true,
  });
  clearSelection();
  showToast('Duplicated region');
});

document.getElementById('btn-sel-delete').addEventListener('click', () => {
  if (!activeRegion) { showToast('No region selected'); return; }
  terrain.deleteRegion(activeRegion);
  clearSelection();
  showToast('Deleted selected terrain');
});

document.getElementById('btn-sel-fill').addEventListener('click', () => {
  if (!activeRegion) { showToast('No region selected'); return; }
  terrain.fillRegion(activeRegion, state.materialId);
  clearSelection();
  showToast('Filled selected region');
});

document.getElementById('btn-sel-obj').addEventListener('click', () => {
  if (!activeRegion) { showToast('No region selected'); return; }
  exportRegionOBJ(activeRegion);
  showToast('Exported selected region OBJ + MTL');
});

// ---------- Pointer Events ----------
renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

renderer.domElement.addEventListener('pointerdown', async (e) => {
  if (e.button === 2 && !e.shiftKey) {
    camState.orbiting = true;
    camState.lastX = e.clientX;
    camState.lastY = e.clientY;
    cursorGroup.visible = false;
    return;
  }
  if (e.button === 1 || (e.button === 2 && e.shiftKey)) {
    camState.panning = true;
    camState.lastX = e.clientX;
    camState.lastY = e.clientY;
    cursorGroup.visible = false;
    return;
  }
  if (e.button !== 0) return;
  if (isDraggingGizmo || transformControls.axis) return;

  const hit = updateCursorAt(e.clientX, e.clientY);
  if (!hit) return;

  if (state.placingKash) {
    await kash.showAt(hit.point.x, hit.point.y, hit.point.z);
    state.placingKash = false;
    document.getElementById('btn-kash-place').classList.remove('active-toggle');
    showToast('Placed KashTheKing on terrain');
    return;
  }

  if (state.tab === 'select') {
    isSelectingBox = true;
    selStartPt = hit.point.clone();
    updateSelectionBoxVisual(
      [hit.point.x - 4, 4, hit.point.z - 4],
      [hit.point.x + 4, terrain.getWorldDimensions().height - 4, hit.point.z + 4]
    );
    return;
  }

  if (state.tab === 'shapes') {
    terrain.stampShape({
      shape: state.shape,
      center: hit.point,
      size: state.shapeSize,
      height: state.shapeHeight,
      rotationY: (state.shapeRotDeg * Math.PI) / 180,
      mode: state.shapeMode,
      materialId: state.materialId,
    });
    showToast(`${state.shapeMode === 'carve' ? 'Carved' : 'Stamped'} ${state.shape}`);
    return;
  }

  if (state.tab === 'sculpt' && state.tool === 'ramp') {
    rampStartPt = hit.point.clone();
    updateRampLine(rampStartPt, rampStartPt);
    return;
  }

  if (state.tab === 'sculpt') {
    activeStrokeId = terrain.beginStroke();
    strokeDabCount = 0;
    flattenPlaneY = hit.point.y;
    isSculpting = true;
    lastSculptTime = performance.now();
    doSculptStep(hit);
  }
});

window.addEventListener('pointermove', (e) => {
  if (camState.orbiting) {
    const dx = e.clientX - camState.lastX;
    const dy = e.clientY - camState.lastY;
    camState.lastX = e.clientX;
    camState.lastY = e.clientY;
    camState.yaw -= dx * 0.0055;
    camState.pitch = Math.max(-1.42, Math.min(1.48, camState.pitch + dy * 0.0055));
    updateCameraTransform();
    return;
  }
  if (camState.panning) {
    const dx = e.clientX - camState.lastX;
    const dy = e.clientY - camState.lastY;
    camState.lastX = e.clientX;
    camState.lastY = e.clientY;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const scale = camState.distance * 0.0014;
    camState.target.addScaledVector(right, -dx * scale);
    camState.target.addScaledVector(up, dy * scale);
    updateCameraTransform();
    return;
  }

  const hit = updateCursorAt(e.clientX, e.clientY);
  if (isSelectingBox && hit && selStartPt) {
    const h = terrain.getWorldDimensions().height;
    updateSelectionBoxVisual(
      [Math.min(selStartPt.x, hit.point.x), 4, Math.min(selStartPt.z, hit.point.z)],
      [Math.max(selStartPt.x, hit.point.x), h - 4, Math.max(selStartPt.z, hit.point.z)]
    );
    return;
  }
  if (rampStartPt && hit) {
    updateRampLine(rampStartPt, hit.point);
    return;
  }
  if (isSculpting && hit) {
    const now = performance.now();
    if (now - lastSculptTime >= 28) {
      lastSculptTime = now;
      strokeDabCount++;
      // Record incremental undo checkpoint every 5 dabs so Ctrl+Z steps back along the stroke
      if (strokeDabCount % 5 === 0 && activeStrokeId !== null) {
        terrain.pushIncrementalStep(activeStrokeId);
      }
      doSculptStep(hit);
    }
  }
});

window.addEventListener('pointerup', () => {
  if (rampStartPt && lastHitPoint) {
    terrain.applyRamp(rampStartPt, lastHitPoint, state.brushSize, state.materialId);
    updateRampLine(null, null);
    rampStartPt = null;
    showToast('Sculpted ramp');
  }
  if (isSelectingBox && selStartPt && lastHitPoint) {
    const h = terrain.getWorldDimensions().height;
    const minX = Math.min(selStartPt.x, lastHitPoint.x);
    const maxX = Math.max(selStartPt.x, lastHitPoint.x);
    const minZ = Math.min(selStartPt.z, lastHitPoint.z);
    const maxZ = Math.max(selStartPt.z, lastHitPoint.z);
    if (maxX - minX >= 4 && maxZ - minZ >= 4) {
      selectWorldRegion([minX, 4, minZ], [maxX, h - 4, maxZ]);
      showToast('Selected terrain region');
    } else {
      clearSelection();
    }
  }
  isSelectingBox = false;
  selStartPt = null;
  isSculpting = false;
  activeStrokeId = null;
  camState.orbiting = false;
  camState.panning = false;
});

renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = e.deltaY > 0 ? 1.1 : 0.91;
  const maxZoom = Math.max(1400, terrain.getWorldDimensions().width * 1.8);
  camState.distance = Math.max(18, Math.min(maxZoom, camState.distance * factor));
  updateCameraTransform();
}, { passive: false });

// ---------- Build Real Roblox Material Thumbnail Palette ----------
const matGrid = document.getElementById('material-grid');
for (const m of ROBLOX_MATERIALS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mat-btn' + (m.id === state.materialId ? ' active' : '');
  btn.dataset.matId = String(m.id);
  btn.title = `${m.label} (RGB ${m.rgb.join(', ')})`;

  const swatch = document.createElement('span');
  swatch.className = 'mat-swatch';
  if (m.isWater) {
    swatch.style.background = 'linear-gradient(135deg, #2794a8, #0c545c)';
  } else {
    swatch.style.backgroundImage = `url(./materials/${m.name}/color.jpg)`;
    swatch.style.backgroundColor = m.hex;
  }

  const lbl = document.createElement('span');
  lbl.className = 'mat-label';
  lbl.textContent = m.label;

  btn.append(swatch, lbl);
  btn.addEventListener('click', () => {
    state.materialId = m.id;
    matGrid.querySelectorAll('.mat-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
  matGrid.appendChild(btn);
}

// ---------- Project Launcher & Persistence ----------
const launcherEl = document.getElementById('launcher');
const appEl = document.getElementById('app');
const btnLauncherClose = document.getElementById('btn-launcher-close');
const projectNameLabel = document.getElementById('project-name-label');
const selTerrainSize = document.getElementById('sel-terrain-size');
const statusDims = document.getElementById('status-dims');

function syncWorldScale() {
  const d = terrain.getWorldDimensions();
  const maxSpan = Math.max(d.width, d.depth);

  camera.far = Math.max(4000, maxSpan * 4.0);
  camera.updateProjectionMatrix();

  // Scale fog inversely with world span so 10,240-stud worlds stay crisp with gentle horizon haze
  const p = LIGHT_PRESETS[state.lighting] || LIGHT_PRESETS.day;
  scene.fog.density = p.fogDensity * (512 / Math.max(512, maxSpan * 0.72));

  // Scale directional sun & shadow frustum to cover the whole world
  const sunScale = Math.max(1, maxSpan / 512);
  sunLight.position.set(p.sunPos[0] * sunScale, p.sunPos[1] * sunScale, p.sunPos[2] * sunScale);
  sunLight.shadow.camera.far = Math.max(1200, maxSpan * 3.5);
  const sh = Math.max(340, maxSpan * 0.62);
  sunLight.shadow.camera.left = -sh;
  sunLight.shadow.camera.right = sh;
  sunLight.shadow.camera.top = sh;
  sunLight.shadow.camera.bottom = -sh;
  sunLight.shadow.camera.updateProjectionMatrix();

  // Scale brush, shape, and water slider ranges cleanly for giant worlds
  const maxBrush = Math.max(96, Math.round(maxSpan * 0.08));
  const stepBrush = Math.max(2, Math.round(terrain.voxelSizeXZ * 0.5));
  inpBrushSize.max = String(maxBrush);
  inpBrushSize.step = String(stepBrush);
  if (state.brushSize < terrain.voxelSizeXZ * 2) {
    state.brushSize = Math.round(terrain.voxelSizeXZ * 4);
    inpBrushSize.value = String(state.brushSize);
    outBrushSize.textContent = String(state.brushSize);
  }

  inpShapeSize.max = String(Math.max(160, Math.round(maxSpan * 0.25)));
  inpShapeHeight.max = String(Math.max(120, Math.round(d.height * 0.9)));
  inpWaterLevel.max = String(Math.max(120, Math.round(d.height * 0.85)));
  inpWaterLevel.step = String(Math.max(4, Math.round(terrain.voxelSizeY)));
  state.waterLevel = Math.round(d.height * 0.18);
  inpWaterLevel.value = String(state.waterLevel);
  outWaterLevel.textContent = String(state.waterLevel);

  rebuildBoundsGrid(d);
  rebuildPreviewGeometry();
}

function updateDimsDisplay() {
  const d = terrain.getWorldDimensions();
  statusDims.textContent = `${d.width} x ${d.height} x ${d.depth} studs`;
  const val = `${terrain.nx},${terrain.ny},${terrain.nz},${terrain.voxelSizeXZ},${terrain.voxelSizeY}`;
  if ([...selTerrainSize.options].some((o) => o.value === val)) {
    selTerrainSize.value = val;
  }
}

function captureThumbnail() {
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/jpeg', 0.65);
}

async function saveCurrentProject(silent = false) {
  if (!state.projectId) {
    state.projectId = `proj_${Date.now().toString(36)}`;
  }
  const data = {
    id: state.projectId,
    name: state.projectName,
    ...terrain.serialize(),
    preset: state.procBiome,
    ocean: state.procOcean,
    waterLevel: state.waterLevel,
    grassEnabled: state.grassEnabled,
    grassLength: state.grassLength,
    windSpeed: state.windSpeed,
    windAngleDeg: state.windAngleDeg,
    lighting: state.lighting,
    thumbnail: captureThumbnail(),
  };
  await saveProject(data);
  if (!silent) showToast(`Saved "${state.projectName}"`);
}

function openEditorUI() {
  launcherEl.classList.add('hidden');
  appEl.classList.remove('hidden');
  btnLauncherClose.classList.remove('hidden');
  state.editorReady = true;
  projectNameLabel.textContent = state.projectName;
  resizeViewport();
  updateDimsDisplay();
}

async function renderRecentProjects() {
  const listEl = document.getElementById('recent-list');
  const projects = await listProjects();
  listEl.innerHTML = '';
  if (projects.length === 0) {
    listEl.innerHTML = '<p class="empty-msg">No saved projects yet. Create a new terrain project to get started.</p>';
    return;
  }
  for (const p of projects) {
    const item = document.createElement('div');
    item.className = 'recent-item';

    const thumb = document.createElement('img');
    thumb.className = 'recent-thumb';
    thumb.alt = '';
    thumb.src = p.thumbnail || './icons/Terrain.png';

    const meta = document.createElement('div');
    meta.className = 'recent-meta';
    const title = document.createElement('strong');
    title.textContent = p.name || 'Untitled Terrain';
    const sub = document.createElement('span');
    sub.textContent = `${p.nx * 4} x ${p.ny * 4} x ${p.nz * 4} studs`;
    meta.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'recent-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'primary';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', async () => {
      const full = await loadProject(p.id);
      if (!full) return;
      state.projectId = full.id;
      state.projectName = full.name;
      terrain.deserialize(full);
      syncWorldScale();
      if (full.grassEnabled !== undefined) {
        state.grassEnabled = full.grassEnabled;
        chkGrassEnabled.checked = full.grassEnabled;
        grassSystem.setEnabled(full.grassEnabled);
      }
      if (full.grassLength !== undefined) {
        state.grassLength = full.grassLength;
        inpGlobalGrass.value = String(full.grassLength);
        outGlobalGrass.textContent = full.grassLength.toFixed(2);
        grassSystem.setGlobalGrassLength(full.grassLength);
      }
      if (full.lighting) applyLighting(full.lighting);
      openEditorUI();
      showToast(`Opened "${state.projectName}"`);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'danger-btn';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      await deleteProject(p.id);
      renderRecentProjects();
    });

    actions.append(openBtn, delBtn);
    item.append(thumb, meta, actions);
    listEl.appendChild(item);
  }
}

document.getElementById('btn-create-project').addEventListener('click', async () => {
  const name = document.getElementById('inp-new-name').value.trim() || 'My Roblox Terrain';
  const parts = document.getElementById('sel-new-size').value.split(',').map(Number);
  const [nx, ny, nz] = parts;
  const vxz = parts[3] || 4;
  const vy = parts[4] || 4;
  const preset = document.getElementById('sel-new-preset').value;
  const ocean = document.getElementById('chk-new-ocean').checked;

  state.projectId = `proj_${Date.now().toString(36)}`;
  state.projectName = name;
  state.procBiome = preset === 'clear' ? 'hills' : preset;
  state.procOcean = ocean;
  document.getElementById('sel-proc-biome').value = state.procBiome;
  document.getElementById('chk-proc-ocean').checked = ocean;

  terrain.resize(nx, ny, nz, false, vxz, vy);
  const seed = Math.floor(Math.random() * 9000) + 100;
  state.procSeed = seed;
  document.getElementById('inp-proc-seed').value = String(seed);
  terrain.generatePreset(preset, seed, ocean);
  syncWorldScale();
  const dims = terrain.getWorldDimensions();
  camState.target.set(0, dims.height * 0.18, 0);
  camState.distance = Math.max(220, dims.width * 0.92);
  camState.pitch = 0.52;
  camState.yaw = 0.72;
  updateCameraTransform();

  openEditorUI();
  await saveCurrentProject(true);
  showToast(`Created "${name}" (${dims.width} x ${dims.height} x ${dims.depth} studs)`);
});

document.getElementById('btn-projects').addEventListener('click', async () => {
  if (state.editorReady) await saveCurrentProject(true);
  await renderRecentProjects();
  launcherEl.classList.remove('hidden');
});

btnLauncherClose.addEventListener('click', () => {
  launcherEl.classList.add('hidden');
});

document.getElementById('btn-save-project').addEventListener('click', () => {
  saveCurrentProject(false);
});

renderRecentProjects();

// ---------- Sidebar Tabs ----------
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    state.tab = tab;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-pane').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tab}`);
    });
    rebuildPreviewGeometry();
  });
});

// ---------- Brushes, Tips & Brush Controls ----------
const grassBrushSection = document.getElementById('grass-brush-section');
const rampHint = document.getElementById('ramp-hint');
document.querySelectorAll('#brush-grid .tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.tool = btn.dataset.tool;
    document.querySelectorAll('#brush-grid .tool-btn').forEach((b) => b.classList.toggle('active', b === btn));
    grassBrushSection.classList.toggle('hidden', state.tool !== 'grass');
    rampHint.classList.toggle('hidden', state.tool !== 'ramp');
    rebuildPreviewGeometry();
  });
});

const customTipRow = document.getElementById('custom-tip-row');
const customTipName = document.getElementById('custom-tip-name');
const inpCustomTipFile = document.getElementById('inp-custom-tip-file');

document.querySelectorAll('#brush-shape-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.brushShape = btn.dataset.bshape;
    document.querySelectorAll('#brush-shape-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    customTipRow.classList.toggle('hidden', state.brushShape !== 'custom');
    rebuildPreviewGeometry();
  });
});

document.getElementById('btn-import-tip').addEventListener('click', () => inpCustomTipFile.click());
inpCustomTipFile.addEventListener('change', async () => {
  const file = inpCustomTipFile.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    state.customTip = parseObjToBrushTip(text, file.name);
    customTipName.textContent = state.customTip.name;
    rebuildPreviewGeometry();
    showToast(`Loaded custom OBJ brush tip: ${state.customTip.name}`);
  } catch (err) {
    showToast(`OBJ import failed: ${err.message}`);
  }
  inpCustomTipFile.value = '';
});

const inpBrushSize = document.getElementById('inp-brush-size');
const outBrushSize = document.getElementById('out-brush-size');
inpBrushSize.addEventListener('input', () => {
  state.brushSize = Number(inpBrushSize.value);
  outBrushSize.textContent = String(state.brushSize);
  rebuildPreviewGeometry();
});

const inpBrushStrength = document.getElementById('inp-brush-strength');
const outBrushStrength = document.getElementById('out-brush-strength');
inpBrushStrength.addEventListener('input', () => {
  state.brushStrength = Number(inpBrushStrength.value);
  outBrushStrength.textContent = `${Math.round(state.brushStrength * 100)}%`;
});

const inpBrushHScale = document.getElementById('inp-brush-hscale');
const outBrushHScale = document.getElementById('out-brush-hscale');
inpBrushHScale.addEventListener('input', () => {
  state.brushHeightScale = Number(inpBrushHScale.value);
  outBrushHScale.textContent = `${state.brushHeightScale.toFixed(2)}x`;
  rebuildPreviewGeometry();
});

const inpBrushRot = document.getElementById('inp-brush-rot');
const outBrushRot = document.getElementById('out-brush-rot');
inpBrushRot.addEventListener('input', () => {
  state.brushRotDeg = Number(inpBrushRot.value);
  outBrushRot.textContent = `${state.brushRotDeg} deg`;
});

document.querySelectorAll('#falloff-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.brushFalloff = btn.dataset.falloff;
    document.querySelectorAll('#falloff-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  });
});

document.getElementById('chk-plane-lock').addEventListener('change', (e) => {
  state.planeLock = e.target.checked;
});
document.getElementById('chk-auto-mat').addEventListener('change', (e) => {
  state.autoMaterial = e.target.checked;
});

const inpPatchGrass = document.getElementById('inp-patch-grass');
const outPatchGrass = document.getElementById('out-patch-grass');
inpPatchGrass.addEventListener('input', () => {
  state.patchGrassLength = Number(inpPatchGrass.value);
  outPatchGrass.textContent = state.patchGrassLength.toFixed(2);
});

document.querySelectorAll('#grass-mode-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.grassErase = btn.dataset.gmode === 'erase';
    document.querySelectorAll('#grass-mode-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  });
});

// ---------- Shapes & Presets ----------
document.querySelectorAll('#shape-grid .tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.shape = btn.dataset.shape;
    document.querySelectorAll('#shape-grid .tool-btn').forEach((b) => b.classList.toggle('active', b === btn));
    rebuildPreviewGeometry();
  });
});

document.querySelectorAll('#shape-mode-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.shapeMode = btn.dataset.smode;
    document.querySelectorAll('#shape-mode-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    rebuildPreviewGeometry();
  });
});

const inpShapeSize = document.getElementById('inp-shape-size');
const outShapeSize = document.getElementById('out-shape-size');
inpShapeSize.addEventListener('input', () => {
  state.shapeSize = Number(inpShapeSize.value);
  outShapeSize.textContent = String(state.shapeSize);
  rebuildPreviewGeometry();
});

const inpShapeHeight = document.getElementById('inp-shape-height');
const outShapeHeight = document.getElementById('out-shape-height');
inpShapeHeight.addEventListener('input', () => {
  state.shapeHeight = Number(inpShapeHeight.value);
  outShapeHeight.textContent = String(state.shapeHeight);
  rebuildPreviewGeometry();
});

const inpShapeRot = document.getElementById('inp-shape-rot');
const outShapeRot = document.getElementById('out-shape-rot');
inpShapeRot.addEventListener('input', () => {
  state.shapeRotDeg = Number(inpShapeRot.value);
  outShapeRot.textContent = `${state.shapeRotDeg} deg`;
});

document.querySelectorAll('#preset-grid button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.preset;
    terrain.pushUndo();
    const seed = Math.floor(Math.random() * 9000) + 100;
    terrain.generatePreset(preset, seed, state.procOcean);
    showToast(`Generated ${btn.textContent}`);
  });
});

// ---------- Procedural Generator Controls ----------
const selProcBiome = document.getElementById('sel-proc-biome');
const inpProcSeed = document.getElementById('inp-proc-seed');
const inpProcElev = document.getElementById('inp-proc-elev');
const outProcElev = document.getElementById('out-proc-elev');
const inpProcRough = document.getElementById('inp-proc-rough');
const outProcRough = document.getElementById('out-proc-rough');
const inpProcOctaves = document.getElementById('inp-proc-octaves');
const outProcOctaves = document.getElementById('out-proc-octaves');
const chkProcOcean = document.getElementById('chk-proc-ocean');

selProcBiome.addEventListener('change', () => { state.procBiome = selProcBiome.value; });
inpProcSeed.addEventListener('change', () => { state.procSeed = Number(inpProcSeed.value) || 42; });
inpProcElev.addEventListener('input', () => { state.procElev = Number(inpProcElev.value); outProcElev.textContent = state.procElev.toFixed(2); });
inpProcRough.addEventListener('input', () => { state.procRough = Number(inpProcRough.value); outProcRough.textContent = state.procRough.toFixed(1); });
inpProcOctaves.addEventListener('input', () => { state.procOctaves = Number(inpProcOctaves.value); outProcOctaves.textContent = String(state.procOctaves); });
chkProcOcean.addEventListener('change', () => { state.procOcean = chkProcOcean.checked; });

function runProcedural(onlyUnedited) {
  terrain.pushUndo();
  if (!onlyUnedited) terrain.editedChunks.clear();
  terrain.generateProcedural({
    seed: state.procSeed,
    biome: state.procBiome,
    elevation: state.procElev,
    roughness: state.procRough,
    octaves: state.procOctaves,
    ocean: state.procOcean,
    seaLevel: state.waterLevel,
    onlyUnedited,
  });
  showToast(onlyUnedited ? `Generated unloaded areas (seed ${state.procSeed})` : `Generated full map (seed ${state.procSeed})`);
}

document.getElementById('btn-proc-reroll').addEventListener('click', () => {
  state.procSeed = Math.floor(Math.random() * 99000) + 1;
  inpProcSeed.value = String(state.procSeed);
  runProcedural(true);
});

document.getElementById('btn-proc-unloaded').addEventListener('click', () => runProcedural(true));
document.getElementById('btn-proc-clear').addEventListener('click', () => {
  terrain.clearGenerated();
  showToast('Cleared generated areas (kept sculpted chunks)');
});
document.getElementById('btn-proc-full').addEventListener('click', () => runProcedural(false));

// ---------- Water, Grass, Wind, Lighting ----------
const inpWaterLevel = document.getElementById('inp-water-level');
const outWaterLevel = document.getElementById('out-water-level');
inpWaterLevel.addEventListener('input', () => {
  state.waterLevel = Number(inpWaterLevel.value);
  outWaterLevel.textContent = String(state.waterLevel);
});

document.getElementById('btn-water-fill').addEventListener('click', () => {
  terrain.fillWaterLevel(state.waterLevel);
  showToast(`Filled Roblox water to ${state.waterLevel} studs`);
});

document.getElementById('btn-water-clear').addEventListener('click', () => {
  terrain.clearWater();
  showToast('Cleared all water');
});

const chkGrassEnabled = document.getElementById('chk-grass-enabled');
chkGrassEnabled.addEventListener('change', () => {
  state.grassEnabled = chkGrassEnabled.checked;
  grassSystem.setEnabled(state.grassEnabled);
});

const chkFoliageEnabled = document.getElementById('chk-foliage-enabled');
chkFoliageEnabled.addEventListener('change', () => {
  envSystem.setFoliageEnabled(chkFoliageEnabled.checked);
});

const chkVfxEnabled = document.getElementById('chk-vfx-enabled');
chkVfxEnabled.addEventListener('change', () => {
  envSystem.setVfxEnabled(chkVfxEnabled.checked);
});

const inpGlobalGrass = document.getElementById('inp-global-grass');
const outGlobalGrass = document.getElementById('out-global-grass');
inpGlobalGrass.addEventListener('input', () => {
  state.grassLength = Number(inpGlobalGrass.value);
  outGlobalGrass.textContent = state.grassLength.toFixed(2);
  grassSystem.setGlobalGrassLength(state.grassLength);
});

const inpWindSpeed = document.getElementById('inp-wind-speed');
const outWindSpeed = document.getElementById('out-wind-speed');
const inpWindDir = document.getElementById('inp-wind-dir');
const outWindDir = document.getElementById('out-wind-dir');

function syncWind() {
  state.windSpeed = Number(inpWindSpeed.value);
  state.windAngleDeg = Number(inpWindDir.value);
  outWindSpeed.textContent = String(state.windSpeed);
  outWindDir.textContent = `${state.windAngleDeg} deg`;
  grassSystem.setWind(state.windSpeed, state.windAngleDeg);
  const rad = (state.windAngleDeg * Math.PI) / 180;
  waterMat.uniforms.uWindSpeed.value = state.windSpeed;
  waterMat.uniforms.uWindDir.value.set(Math.cos(rad), Math.sin(rad));
}
inpWindSpeed.addEventListener('input', syncWind);
inpWindDir.addEventListener('input', syncWind);

document.querySelectorAll('#lighting-group .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#lighting-group .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    applyLighting(btn.dataset.light);
  });
});

// ---------- Topbar Resize Anytime (Preserves Sculpted Terrain) ----------
selTerrainSize.addEventListener('change', (e) => {
  const parts = e.target.value.split(',').map(Number);
  const [nx, ny, nz] = parts;
  const vxz = parts[3] || 4;
  const vy = parts[4] || 4;
  terrain.resizePreserve(nx, ny, nz, vxz, vy);
  syncWorldScale();
  updateDimsDisplay();
  const d = terrain.getWorldDimensions();
  camState.distance = Math.max(220, d.width * 0.92);
  updateCameraTransform();
  showToast(`Resized to ${d.width} x ${d.height} x ${d.depth} studs (existing terrain preserved)`);
});

document.getElementById('btn-undo').addEventListener('click', () => {
  if (terrain.undo()) showToast('Incremental Undo');
});

document.getElementById('btn-undo-stroke').addEventListener('click', () => {
  if (terrain.undoFullStroke()) showToast('Full Stroke Undo');
});

document.getElementById('btn-redo').addEventListener('click', () => {
  if (terrain.redo()) showToast('Redo');
});

const btnKashToggle = document.getElementById('btn-kash-toggle');
const btnKashPlace = document.getElementById('btn-kash-place');
btnKashToggle.addEventListener('click', async () => {
  if (kash.isVisible()) {
    kash.hide();
    state.placingKash = false;
    btnKashToggle.classList.remove('active-toggle');
    btnKashPlace.classList.add('hidden');
    btnKashPlace.classList.remove('active-toggle');
    showToast('Hidden KashTheKing');
  } else {
    showToast('Loading KashTheKing...');
    const spot = terrain.findDryLandPoint();
    await kash.showAt(spot.x, spot.y, spot.z);
    btnKashToggle.classList.add('active-toggle');
    btnKashPlace.classList.remove('hidden');
    showToast('Added KashTheKing (6 studs tall)');
  }
});

btnKashPlace.addEventListener('click', () => {
  state.placingKash = !state.placingKash;
  btnKashPlace.classList.toggle('active-toggle', state.placingKash);
  if (state.placingKash) showToast('Click on the terrain to place KashTheKing');
});

const btnWireframe = document.getElementById('btn-wireframe');
btnWireframe.addEventListener('click', () => {
  state.wireframe = !state.wireframe;
  terrain.setWireframe(state.wireframe);
  btnWireframe.classList.toggle('active-toggle', state.wireframe);
});

// ---------- Export Panel & Ctrl+S ----------
const exportDialog = document.getElementById('export-dialog');
const expStudsReadout = document.getElementById('exp-studs-readout');
const expPxReadout = document.getElementById('exp-px-readout');

function openExportPanel() {
  if (!state.editorReady) return;
  const d = terrain.getWorldDimensions();
  const pxW = Math.min(2560, Math.max(terrain.nx, Math.round(d.width / 4)));
  const pxH = Math.min(2560, Math.max(terrain.nz, Math.round(d.depth / 4)));
  expStudsReadout.textContent = `${d.width} x ${d.height} x ${d.depth} studs`;
  expPxReadout.textContent = `${pxW} x ${pxH} px (1 px = 4 studs)`;
  if (!exportDialog.open) exportDialog.showModal();
}

document.getElementById('btn-export').addEventListener('click', openExportPanel);
document.getElementById('btn-export-close').addEventListener('click', () => exportDialog.close());
document.getElementById('btn-export-cancel').addEventListener('click', () => exportDialog.close());

document.getElementById('btn-export-run').addEventListener('click', async () => {
  const doHeight = document.getElementById('exp-heightmap').checked;
  const doColor = document.getElementById('exp-colormap').checked;
  const doObj = document.getElementById('exp-obj').checked;
  const doLua = document.getElementById('exp-lua').checked;
  const includeWater = document.getElementById('exp-obj-water').checked;

  if (!doHeight && !doColor && !doObj && !doLua) {
    showToast('Select at least one export format');
    return;
  }

  let count = 0;
  if (doHeight) { await exportHeightmapPNG(terrain); count++; }
  if (doColor) { await exportColormapPNG(terrain); count++; }
  if (doObj) { exportOBJAndMTL(terrain, { includeWater }); count++; }
  if (doLua) {
    exportRobloxLuauScript(terrain, {
      grassEnabled: state.grassEnabled,
      grassLength: state.grassLength,
      windSpeed: state.windSpeed,
      windAngleDeg: state.windAngleDeg,
    });
    count++;
  }

  exportDialog.close();
  showToast(`Exported ${count} Roblox terrain file${count > 1 ? 's' : ''}`, 2800);
});

// ---------- Keyboard Shortcuts ----------
window.addEventListener('keydown', (e) => {
  const tag = e.target?.tagName;
  const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    openExportPanel();
    return;
  }

  // Ctrl+Shift+Z: full stroke undo
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (terrain.undoFullStroke()) showToast('Full Stroke Undo');
    return;
  }

  // Ctrl+Z: incremental undo
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (terrain.undo()) showToast('Incremental Undo');
    return;
  }

  // Ctrl+Y: redo
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    if (terrain.redo()) showToast('Redo');
    return;
  }

  if (isInput || !state.editorReady) return;

  if (e.key === '[') {
    state.brushSize = Math.max(6, state.brushSize - 4);
    inpBrushSize.value = String(state.brushSize);
    outBrushSize.textContent = String(state.brushSize);
    rebuildPreviewGeometry();
    return;
  }
  if (e.key === ']') {
    state.brushSize = Math.min(96, state.brushSize + 4);
    inpBrushSize.value = String(state.brushSize);
    outBrushSize.textContent = String(state.brushSize);
    rebuildPreviewGeometry();
    return;
  }
  if (e.key === 'Escape' && activeRegion) {
    clearSelection();
    showToast('Selection cleared');
    return;
  }
  if (state.tab === 'select') {
    if (e.key === '2') { setGizmoMode('translate'); return; }
    if (e.key === '3') { setGizmoMode('scale'); return; }
    if (e.key === '4') { setGizmoMode('rotate'); return; }
  }

  camState.keys.add(e.key.toLowerCase());
});

window.addEventListener('keyup', (e) => {
  camState.keys.delete(e.key.toLowerCase());
});

window.addEventListener('resize', resizeViewport);

// ---------- Render Loop ----------
const clock = new THREE.Clock();
const moveFwd = new THREE.Vector3();
const moveRight = new THREE.Vector3();

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;

  if (state.editorReady && camState.keys.size > 0 && !exportDialog.open) {
    const baseFly = Math.max(110, terrain.getWorldDimensions().width * 0.14);
    const speed = (camState.keys.has('shift') ? baseFly * 2.4 : baseFly) * dt;
    camera.getWorldDirection(moveFwd);
    moveRight.crossVectors(moveFwd, camera.up).normalize();
    let moved = false;
    if (camState.keys.has('w')) { camState.target.addScaledVector(moveFwd, speed); moved = true; }
    if (camState.keys.has('s')) { camState.target.addScaledVector(moveFwd, -speed); moved = true; }
    if (camState.keys.has('d')) { camState.target.addScaledVector(moveRight, speed); moved = true; }
    if (camState.keys.has('a')) { camState.target.addScaledVector(moveRight, -speed); moved = true; }
    if (camState.keys.has('e')) { camState.target.y += speed; moved = true; }
    if (camState.keys.has('q')) { camState.target.y -= speed; moved = true; }
    if (moved) updateCameraTransform();
  }

  waterMat.uniforms.uTime.value = elapsed;
  grassSystem.update(dt, elapsed);
  envSystem.update(elapsed, state.windSpeed, state.windAngleDeg);

  if (state.editorReady) {
    renderer.render(scene, camera);
  }
}

animate();

// ---------- MCP Connector Bridge ----------
createTerrainBridge({
  terrain_status: () => ({
    projectName: state.projectName,
    editorReady: state.editorReady,
    dimensionsStuds: terrain.getWorldDimensions(),
    voxels: { nx: terrain.nx, ny: terrain.ny, nz: terrain.nz },
    tab: state.tab,
    tool: state.tool,
    brushShape: state.brushShape,
    materialId: state.materialId,
    waterLevel: state.waterLevel,
    grassEnabled: state.grassEnabled,
    grassLength: state.grassLength,
    windSpeed: state.windSpeed,
    windAngleDeg: state.windAngleDeg,
    lighting: state.lighting,
    kashVisible: kash.isVisible(),
    selection: activeRegion ? { center: activeRegion.centerWorld, size: activeRegion.sizeWorld } : null,
  }),
  generate_preset: ({ preset, seed, ocean = state.procOcean }) => {
    if (!state.editorReady) openEditorUI();
    terrain.pushUndo();
    terrain.generatePreset(preset, seed, ocean);
    rebuildBoundsGrid(terrain.getWorldDimensions());
    return `Generated ${preset}`;
  },
  resize_terrain: ({ nx, ny, nz }) => {
    if (!state.editorReady) openEditorUI();
    terrain.resizePreserve(nx, ny, nz);
    rebuildBoundsGrid(terrain.getWorldDimensions());
    updateDimsDisplay();
    return `Resized to ${nx * 4} x ${ny * 4} x ${nz * 4} studs`;
  },
  sculpt_brush: ({ tool, center, radius = 20, strength = 0.7, shape = 'sphere', materialId = state.materialId, grassLength = 0.8, grassErase = false }) => {
    if (!state.editorReady) openEditorUI();
    terrain.beginStroke();
    terrain.applyBrush({
      tool,
      center: new THREE.Vector3(center[0], center[1], center[2]),
      normal: new THREE.Vector3(0, 1, 0),
      radius,
      strength,
      shape,
      materialId,
      flattenY: center[1],
      grassLength,
      grassErase,
    });
    return `Applied ${tool} brush at [${center.join(', ')}]`;
  },
  stamp_shape: ({ shape, center, size = 48, height = 44, rotationYDeg = 0, mode = 'add', materialId = state.materialId }) => {
    if (!state.editorReady) openEditorUI();
    terrain.stampShape({
      shape,
      center: new THREE.Vector3(center[0], center[1], center[2]),
      size,
      height,
      rotationY: (rotationYDeg * Math.PI) / 180,
      mode,
      materialId,
    });
    return `${mode === 'carve' ? 'Carved' : 'Stamped'} ${shape} at [${center.join(', ')}]`;
  },
  select_region: ({ min, max }) => {
    if (!state.editorReady) openEditorUI();
    selectWorldRegion(min, max);
    return { center: activeRegion.centerWorld, size: activeRegion.sizeWorld };
  },
  transform_selection: ({ action, offset = [0, 0, 0], scale = [1, 1, 1], rotationYDeg = 0, materialId = state.materialId }) => {
    if (action === 'clear') { clearSelection(); return 'Cleared selection'; }
    if (!activeRegion) throw new Error('No active selection. Call select_region first.');
    if (action === 'delete') { terrain.deleteRegion(activeRegion); clearSelection(); return 'Deleted region'; }
    if (action === 'fill') { terrain.fillRegion(activeRegion, materialId); clearSelection(); return 'Filled region'; }
    if (action === 'move' || action === 'duplicate') {
      terrain.commitRegion(activeRegion, { offset, scale, rotationYDeg, duplicate: action === 'duplicate' });
      clearSelection();
      return `${action === 'duplicate' ? 'Duplicated' : 'Moved'} selection`;
    }
    throw new Error(`Unknown action "${action}"`);
  },
  set_world: ({ waterLevel, fillWater, clearWater, grassEnabled, grassLength, windSpeed, windAngleDeg, lighting }) => {
    if (waterLevel !== undefined) { state.waterLevel = waterLevel; inpWaterLevel.value = String(waterLevel); outWaterLevel.textContent = String(waterLevel); }
    if (fillWater) terrain.fillWaterLevel(state.waterLevel);
    if (clearWater) terrain.clearWater();
    if (grassEnabled !== undefined) { state.grassEnabled = grassEnabled; chkGrassEnabled.checked = grassEnabled; grassSystem.setEnabled(grassEnabled); }
    if (grassLength !== undefined) { state.grassLength = grassLength; inpGlobalGrass.value = String(grassLength); outGlobalGrass.textContent = grassLength.toFixed(2); grassSystem.setGlobalGrassLength(grassLength); }
    if (windSpeed !== undefined) { inpWindSpeed.value = String(windSpeed); syncWind(); }
    if (windAngleDeg !== undefined) { inpWindDir.value = String(windAngleDeg); syncWind(); }
    if (lighting) applyLighting(lighting);
    return 'Updated world settings';
  },
  place_kash: async ({ visible = true, position }) => {
    if (!visible) { kash.hide(); return 'Hidden KashTheKing'; }
    const pt = position
      ? { x: position[0], y: position[1] ?? terrain.getSurfaceHeightAt(position[0], position[2]), z: position[2] }
      : terrain.findDryLandPoint();
    await kash.showAt(pt.x, pt.y, pt.z);
    btnKashToggle.classList.add('active-toggle');
    btnKashPlace.classList.remove('hidden');
    return `Placed KashTheKing at [${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}, ${pt.z.toFixed(1)}]`;
  },
  set_camera: ({ target, yaw, pitch, distance }) => {
    if (target) camState.target.set(target[0], target[1], target[2]);
    if (yaw !== undefined) camState.yaw = yaw;
    if (pitch !== undefined) camState.pitch = pitch;
    if (distance !== undefined) camState.distance = distance;
    updateCameraTransform();
    return 'Updated camera';
  },
  screenshot: () => {
    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/jpeg', 0.88);
    return { image: dataUrl.replace(/^data:image\/jpeg;base64,/, '') };
  },
  export_files: async ({ heightmap = true, colormap = true, obj = false, lua = true, includeWater = true }) => {
    const saved = [];
    if (heightmap) { await exportHeightmapPNG(terrain); saved.push('roblox_heightmap.png'); }
    if (colormap) { await exportColormapPNG(terrain); saved.push('roblox_colormap.png'); }
    if (obj) { exportOBJAndMTL(terrain, { includeWater }); saved.push('roblox_terrain.obj', 'roblox_terrain.mtl'); }
    if (lua) {
      exportRobloxLuauScript(terrain, {
        grassEnabled: state.grassEnabled,
        grassLength: state.grassLength,
        windSpeed: state.windSpeed,
        windAngleDeg: state.windAngleDeg,
      });
      saved.push('import_roblox_terrain.lua');
    }
    return { exported: saved };
  },
  undo: () => (terrain.undo() ? 'Incremental Undo' : 'Nothing to undo'),
  redo: () => (terrain.redo() ? 'Redone' : 'Nothing to redo'),
});

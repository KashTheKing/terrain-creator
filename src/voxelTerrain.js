import * as THREE from 'three';
import { AIR_ID, WATER_ID, getMaterialById } from './materials.js';
import { fbm2D, ridged2D } from './noise.js';
import { runHydraulicErosion } from './erosion.js';

export const VOXEL_SIZE = 4; // 1 Roblox terrain voxel = 4x4x4 studs
const CHUNK_SIZE = 16;

// 12 edges of a unit cube connecting corners (0..7)
// Corner index bit layout: x = (i & 1), y = (i >> 1) & 1, z = (i >> 2) & 1
const CUBE_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7], // X edges
  [0, 2], [1, 3], [4, 6], [5, 7], // Y edges
  [0, 4], [1, 5], [2, 6], [3, 7], // Z edges
];

export class VoxelTerrain {
  constructor(scene, solidMaterial, waterMaterial, sizeX = 128, sizeY = 40, sizeZ = 128, voxelSizeXZ = VOXEL_SIZE, voxelSizeY = VOXEL_SIZE) {
    this.scene = scene;
    this.solidMaterial = solidMaterial;
    this.waterMaterial = waterMaterial;

    this.group = new THREE.Group();
    this.group.name = 'RobloxTerrain';
    this.scene.add(this.group);

    this.chunks = new Map(); // key "cx,cz" -> { solidMesh, waterMesh, grassSpots }
    this.dirtyChunks = new Set();

    this.undoStack = [];
    this.redoStack = [];
    this.maxUndo = 60;
    this.strokeCounter = 0;
    this.editedChunks = new Set(); // tracks manually sculpted/stamped chunks
    this.onGrassDirty = null;

    this.voxelSizeXZ = voxelSizeXZ;
    this.voxelSizeY = voxelSizeY;
    this.resize(sizeX, sizeY, sizeZ, false, voxelSizeXZ, voxelSizeY);
  }

  resize(sizeX, sizeY, sizeZ, generate = true, voxelSizeXZ = this.voxelSizeXZ, voxelSizeY = this.voxelSizeY) {
    this.disposeChunks();
    this.nx = sizeX;
    this.ny = sizeY;
    this.nz = sizeZ;
    this.voxelSizeXZ = voxelSizeXZ;
    this.voxelSizeY = voxelSizeY;
    this.total = sizeX * sizeY * sizeZ;
    this.occupancy = new Uint8Array(this.total);
    this.material = new Uint8Array(this.total);
    // grassMap: 0 = automatic (for Grass/LeafyGrass), 1 = explicitly cleared, 2..255 = custom patch length (0.1..1.5)
    this.grassMap = new Uint8Array(this.total);

    this.chunksX = Math.ceil(this.nx / CHUNK_SIZE);
    this.chunksZ = Math.ceil(this.nz / CHUNK_SIZE);

    this.originX = -(this.nx * this.voxelSizeXZ) * 0.5;
    this.originZ = -(this.nz * this.voxelSizeXZ) * 0.5;

    this.undoStack = [];
    this.redoStack = [];
    this.editedChunks.clear();

    if (generate) {
      this.generatePreset('hills');
    }
  }

  // Resize terrain while preserving existing sculpted voxels centered in the new grid
  resizePreserve(newNx, newNy, newNz, newVoxelXZ = this.voxelSizeXZ, newVoxelY = this.voxelSizeY) {
    const oldNx = this.nx, oldNy = this.ny, oldNz = this.nz;
    const oldOcc = this.occupancy;
    const oldMat = this.material;
    const oldGrass = this.grassMap;
    const oldEdited = new Set(this.editedChunks);

    this.disposeChunks();
    this.nx = newNx;
    this.ny = newNy;
    this.nz = newNz;
    this.voxelSizeXZ = newVoxelXZ;
    this.voxelSizeY = newVoxelY;
    this.total = newNx * newNy * newNz;
    this.occupancy = new Uint8Array(this.total);
    this.material = new Uint8Array(this.total);
    this.grassMap = new Uint8Array(this.total);

    this.chunksX = Math.ceil(this.nx / CHUNK_SIZE);
    this.chunksZ = Math.ceil(this.nz / CHUNK_SIZE);
    this.originX = -(this.nx * this.voxelSizeXZ) * 0.5;
    this.originZ = -(this.nz * this.voxelSizeXZ) * 0.5;

    const offX = Math.floor((newNx - oldNx) * 0.5);
    const offZ = Math.floor((newNz - oldNz) * 0.5);

    for (let y = 0; y < Math.min(oldNy, newNy); y++) {
      for (let z = 0; z < oldNz; z++) {
        const nz = z + offZ;
        if (nz < 2 || nz >= newNz - 2) continue;
        for (let x = 0; x < oldNx; x++) {
          const nx = x + offX;
          if (nx < 2 || nx >= newNx - 2) continue;
          const oi = (y * oldNz + z) * oldNx + x;
          const ni = this.idx(nx, y, nz);
          this.occupancy[ni] = oldOcc[oi];
          this.material[ni] = oldMat[oi];
          this.grassMap[ni] = oldGrass[oi];
        }
      }
    }

    // Remap edited chunks to new chunk coordinates
    this.editedChunks.clear();
    const cOffX = Math.round(offX / CHUNK_SIZE);
    const cOffZ = Math.round(offZ / CHUNK_SIZE);
    for (const key of oldEdited) {
      const [cx, cz] = key.split(',').map(Number);
      const ncx = cx + cOffX;
      const ncz = cz + cOffZ;
      if (ncx >= 0 && ncx < this.chunksX && ncz >= 0 && ncz < this.chunksZ) {
        this.editedChunks.add(`${ncx},${ncz}`);
      }
    }

    this.undoStack = [];
    this.redoStack = [];
    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  serialize() {
    return {
      nx: this.nx,
      ny: this.ny,
      nz: this.nz,
      voxelSizeXZ: this.voxelSizeXZ,
      voxelSizeY: this.voxelSizeY,
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
      editedChunks: Array.from(this.editedChunks),
    };
  }

  deserialize(data) {
    this.resize(data.nx, data.ny, data.nz, false, data.voxelSizeXZ || VOXEL_SIZE, data.voxelSizeY || VOXEL_SIZE);
    this.occupancy.set(data.occupancy);
    this.material.set(data.material);
    if (data.grassMap) this.grassMap.set(data.grassMap);
    this.editedChunks = new Set(data.editedChunks || []);
    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  disposeChunks() {
    for (const c of this.chunks.values()) {
      if (c.solidMesh) {
        this.group.remove(c.solidMesh);
        c.solidMesh.geometry.dispose();
      }
      if (c.waterMesh) {
        this.group.remove(c.waterMesh);
        c.waterMesh.geometry.dispose();
      }
    }
    this.chunks.clear();
    this.dirtyChunks.clear();
  }

  idx(x, y, z) {
    return (y * this.nz + z) * this.nx + x;
  }

  inBounds(x, y, z) {
    return x >= 0 && x < this.nx && y >= 0 && y < this.ny && z >= 0 && z < this.nz;
  }

  worldToVoxel(wx, wy, wz) {
    return [
      (wx - this.originX) / this.voxelSizeXZ,
      wy / this.voxelSizeY,
      (wz - this.originZ) / this.voxelSizeXZ,
    ];
  }

  voxelToWorld(vx, vy, vz) {
    return [
      this.originX + vx * this.voxelSizeXZ,
      vy * this.voxelSizeY,
      this.originZ + vz * this.voxelSizeXZ,
    ];
  }

  getWorldDimensions() {
    return {
      width: Math.round(this.nx * this.voxelSizeXZ),
      height: Math.round(this.ny * this.voxelSizeY),
      depth: Math.round(this.nz * this.voxelSizeXZ),
    };
  }

  // Incremental + Full-Stroke Undo/Redo
  beginStroke() {
    this.strokeCounter++;
    this.pushUndo(this.strokeCounter, true);
    return this.strokeCounter;
  }

  pushUndo(strokeId = null, isStrokeStart = true) {
    const sid = strokeId ?? ++this.strokeCounter;
    this.undoStack.push({
      strokeId: sid,
      isStrokeStart,
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    if (this.undoStack.length > this.maxUndo) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  pushIncrementalStep(strokeId) {
    this.undoStack.push({
      strokeId,
      isStrokeStart: false,
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    if (this.undoStack.length > this.maxUndo) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  // Ctrl+Z: incremental undo (steps back one dab checkpoint at a time)
  undo() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push({
      strokeId: this.undoStack[this.undoStack.length - 1].strokeId,
      isStrokeStart: false,
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    const snap = this.undoStack.pop();
    this.occupancy.set(snap.occupancy);
    this.material.set(snap.material);
    this.grassMap.set(snap.grassMap);
    this.markAllDirty();
    this.rebuildDirtyChunks();
    return true;
  }

  // Ctrl+Shift+Z: full stroke undo (jumps all the way back to before the entire stroke started)
  undoFullStroke() {
    if (this.undoStack.length === 0) return false;
    const targetStroke = this.undoStack[this.undoStack.length - 1].strokeId;
    this.redoStack.push({
      strokeId: targetStroke,
      isStrokeStart: true,
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    let snap = this.undoStack.pop();
    while (this.undoStack.length > 0 && !snap.isStrokeStart && this.undoStack[this.undoStack.length - 1].strokeId === targetStroke) {
      snap = this.undoStack.pop();
    }
    this.occupancy.set(snap.occupancy);
    this.material.set(snap.material);
    this.grassMap.set(snap.grassMap);
    this.markAllDirty();
    this.rebuildDirtyChunks();
    return true;
  }

  redo() {
    if (this.redoStack.length === 0) return false;
    const snap = this.redoStack.pop();
    this.undoStack.push({
      strokeId: snap.strokeId,
      isStrokeStart: true,
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    this.occupancy.set(snap.occupancy);
    this.material.set(snap.material);
    this.grassMap.set(snap.grassMap);
    this.markAllDirty();
    this.rebuildDirtyChunks();
    return true;
  }

  markEditedBox(minVx, minVz, maxVx, maxVz) {
    const cx0 = Math.max(0, Math.floor(minVx / CHUNK_SIZE));
    const cz0 = Math.max(0, Math.floor(minVz / CHUNK_SIZE));
    const cx1 = Math.min(this.chunksX - 1, Math.floor(maxVx / CHUNK_SIZE));
    const cz1 = Math.min(this.chunksZ - 1, Math.floor(maxVz / CHUNK_SIZE));
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        this.editedChunks.add(`${cx},${cz}`);
      }
    }
  }

  markAllDirty() {
    for (let cz = 0; cz < this.chunksZ; cz++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        this.dirtyChunks.add(`${cx},${cz}`);
      }
    }
  }

  markBoxDirty(minVx, minVz, maxVx, maxVz) {
    const cx0 = Math.max(0, Math.floor((minVx - 2) / CHUNK_SIZE));
    const cz0 = Math.max(0, Math.floor((minVz - 2) / CHUNK_SIZE));
    const cx1 = Math.min(this.chunksX - 1, Math.floor((maxVx + 2) / CHUNK_SIZE));
    const cz1 = Math.min(this.chunksZ - 1, Math.floor((maxVz + 2) / CHUNK_SIZE));
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        this.dirtyChunks.add(`${cx},${cz}`);
      }
    }
  }

  setVoxel(x, y, z, occ, mat) {
    if (!this.inBounds(x, y, z)) return;
    const i = this.idx(x, y, z);
    const clamped = occ < 0 ? 0 : occ > 255 ? 255 : occ | 0;
    this.occupancy[i] = clamped;
    if (clamped === 0) {
      this.material[i] = AIR_ID;
    } else if (mat !== undefined && mat !== AIR_ID) {
      this.material[i] = mat;
    }
  }

  getSolidOcc(x, y, z) {
    if (x < 0 || x >= this.nx || y < 0 || y >= this.ny || z < 0 || z >= this.nz) return 0;
    const i = this.idx(x, y, z);
    if (this.material[i] === WATER_ID) return 0;
    return this.occupancy[i];
  }

  getWaterOcc(x, y, z) {
    if (x < 0 || x >= this.nx || y < 0 || y >= this.ny || z < 0 || z >= this.nz) return 0;
    const i = this.idx(x, y, z);
    if (this.material[i] === WATER_ID) return this.occupancy[i];
    // Solid voxels count as filled in the water field so no underwater seabed shell is generated
    if (this.material[i] !== AIR_ID && this.occupancy[i] >= 128) return 255;
    return 0;
  }

  hasWaterVoxel(x, y, z) {
    if (x < 0 || x >= this.nx || y < 0 || y >= this.ny || z < 0 || z >= this.nz) return false;
    return this.material[this.idx(x, y, z)] === WATER_ID;
  }

  // Find a dry land position near (0, 0) for spawning reference character
  findDryLandPoint() {
    const cx = Math.floor(this.nx * 0.5);
    const cz = Math.floor(this.nz * 0.5);
    for (let r = 0; r < Math.floor(Math.min(this.nx, this.nz) * 0.45); r += 2) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const vx = Math.max(2, Math.min(this.nx - 3, Math.round(cx + Math.cos(ang) * r)));
        const vz = Math.max(2, Math.min(this.nz - 3, Math.round(cz + Math.sin(ang) * r)));
        for (let y = this.ny - 1; y >= 1; y--) {
          const i = this.idx(vx, y, vz);
          if (this.occupancy[i] >= 128) {
            if (this.material[i] !== WATER_ID && this.material[i] !== AIR_ID) {
              const [wx, , wz] = this.voxelToWorld(vx, y, vz);
              return { x: wx, y: this.getSurfaceHeightAt(wx, wz), z: wz };
            }
            break;
          }
        }
      }
    }
    return { x: 0, y: this.getSurfaceHeightAt(0, 0), z: 0 };
  }

  // Query highest solid surface Y in world studs at world (wx, wz)
  getSurfaceHeightAt(wx, wz) {
    const vx = Math.round((wx - this.originX) / this.voxelSizeXZ);
    const vz = Math.round((wz - this.originZ) / this.voxelSizeXZ);
    const cx = Math.max(0, Math.min(this.nx - 1, vx));
    const cz = Math.max(0, Math.min(this.nz - 1, vz));
    for (let y = this.ny - 1; y >= 0; y--) {
      const i = this.idx(cx, y, cz);
      if (this.material[i] !== WATER_ID && this.occupancy[i] >= 128) {
        const frac = (this.occupancy[i] - 128) / 127;
        return (y + 0.5 + frac * 0.5) * this.voxelSizeY;
      }
    }
    return 0;
  }

  // World Creator style 4-biome giant island with hydraulic erosion, snow crevices, river valley, volcano lava veins & 3D caves
  generateEpicIsland(seed = 2026, ocean = true) {
    this.occupancy.fill(0);
    this.material.fill(AIR_ID);
    this.grassMap.fill(0);

    const { nx, ny, nz } = this;
    const hMap = new Float32Array(nx * nz);
    const volMask = new Float32Array(nx * nz);
    const alpMask = new Float32Array(nx * nz);
    const coastMask = new Float32Array(nx * nz);

    const waterY = ocean ? Math.max(4, Math.floor(ny * 0.16)) : 0;

    // 1. Compose organic island silhouette + 4 distinct biome massifs
    for (let z = 0; z < nz; z++) {
      const zn = (z / nz) * 2 - 1; // -1..1 (North = -1, South = +1)
      for (let x = 0; x < nx; x++) {
        const xn = (x / nx) * 2 - 1; // -1..1 (West = -1, East = +1)
        const i = z * nx + x;

        // Domain-warped organic coastline silhouette
        const warpX = fbm2D(xn * 2.1, zn * 2.1, 3, seed + 11) * 0.24;
        const warpZ = fbm2D(xn * 2.1 + 5.2, zn * 2.1 - 3.1, 3, seed + 29) * 0.24;
        const wx = xn + warpX;
        const wz = zn + warpZ;
        const radial = Math.sqrt(wx * wx * 1.05 + wz * wz * 1.05);
        const islandMask = Math.max(0, Math.min(1, 1.0 - Math.pow(radial / 0.88, 2.4)));

        // Biome influence centers matching concept art:
        // NE Alpine Peaks (+0.34, -0.18), NW Volcano (-0.28, -0.34), SW Sandy/Sandstone Coast (-0.42, +0.34), Center Forest Valley
        const dAlp = Math.hypot(xn - 0.30, zn + 0.14);
        const alpine = Math.max(0, 1.0 - dAlp / 0.62);
        alpMask[i] = alpine * alpine;

        const dVol = Math.hypot(xn + 0.26, zn + 0.32);
        const volcano = Math.max(0, 1.0 - dVol / 0.44);
        volMask[i] = volcano;

        const dCoast = Math.hypot(xn + 0.44, zn - 0.34);
        const coast = Math.max(0, 1.0 - dCoast / 0.58);
        coastMask[i] = coast;

        if (islandMask <= 0.001) {
          hMap[i] = 1.5;
          continue;
        }

        // Base valley rolling hills
        const valley = (fbm2D(x * 0.018, z * 0.018, 4, seed) * 0.5 + 0.5) * (ny * 0.16);

        // SW tiered sandstone shelves + curving sandy cove
        const shelfNoise = fbm2D(x * 0.025, z * 0.025, 3, seed + 71) * 0.5 + 0.5;
        const shelfSteps = Math.floor(shelfNoise * 3.5) / 3.5;
        const coastShelf = coast * shelfSteps * (ny * 0.14);

        // NE towering ridged alpine mountain range
        const alpRidge = ridged2D(x * 0.022, z * 0.022, 5, seed + 101);
        const alpDetail = fbm2D(x * 0.055, z * 0.055, 3, seed + 137) * 0.12;
        const alpineH = Math.pow(alpine, 1.35) * (alpRidge * 0.85 + 0.15 + alpDetail) * (ny * 0.78);

        // NW volcanic cone with sunken caldera
        const crater = dVol < 0.10 ? ((0.10 - dVol) / 0.10) * (ny * 0.24) : 0;
        const volRidge = ridged2D(x * 0.032, z * 0.032, 4, seed + 211) * 0.25 + 0.75;
        const volcanoH = Math.pow(volcano, 1.18) * volRidge * (ny * 0.62) - crater;

        // Winding central river channel carving from alpine foothills to SE bay
        const riverCurve = xn - (0.04 + Math.sin(zn * 3.2 + 0.6) * 0.14);
        const riverDist = Math.abs(riverCurve);
        const riverCarve = (zn > -0.25 && zn < 0.75 && riverDist < 0.09)
          ? (1.0 - riverDist / 0.09) * (ny * 0.14)
          : 0;

        let h = 2.0 + islandMask * (waterY + 1.5 + valley + coastShelf + alpineH + volcanoH - riverCarve);
        h = Math.max(1.5, Math.min(ny - 3, h));
        hMap[i] = h;
      }
    }

    // 2. Run particle-based Hydraulic + Thermal Erosion for World Creator dendritic gullies
    const dropletCount = nx >= 200 ? 45000 : 28000;
    const { flowMap, slopeMap, curvatureMap } = runHydraulicErosion(hMap, nx, nz, {
      droplets: dropletCount,
      maxSteps: 46,
      erodeSpeed: 0.34,
      depositSpeed: 0.26,
      seed: seed + 505,
    });

    // 3. Populate 3D Voxels with biome-accurate Roblox materials
    for (let z = 2; z < nz - 2; z++) {
      const zn = (z / nz) * 2 - 1;
      for (let x = 2; x < nx - 2; x++) {
        const xn = (x / nx) * 2 - 1;
        const i = z * nx + x;
        const h = Math.max(2, Math.min(ny - 3, hMap[i]));
        const topY = Math.floor(h);
        const frac = h - topY;

        const slope = slopeMap[i];
        const curv = curvatureMap[i];
        const flow = flowMap[i];
        const vol = volMask[i];
        const alp = alpMask[i];
        const coast = coastMask[i];
        const dVol = Math.hypot(xn + 0.26, zn + 0.32);

        // Determine surface Roblox material from biome, slope, curvature & flow
        let surfMat = 1; // Grass
        const isLavaVein =
          (dVol < 0.095) ||
          (vol > 0.22 && flow > 0.42 && topY > waterY + 2) ||
          (vol > 0.35 && Math.abs(Math.sin(Math.atan2(zn + 0.32, xn + 0.26) * 5.0 + fbm2D(x * 0.06, z * 0.06, 2, seed) * 1.4)) < 0.08 && topY > waterY + 3);

        if (isLavaVein) {
          surfMat = 15; // CrackedLava
        } else if (vol > 0.26) {
          surfMat = slope > 0.8 ? 8 : (topY > waterY + 3 ? 8 : 6); // Dark Basalt & Rock
        } else if (alp > 0.08 && topY > ny * 0.36) {
          // Snow packs into high ridges and concave gullies; steep cliffs expose Rock & Slate
          if ((topY > ny * 0.56 && slope < 1.35) || (topY > ny * 0.44 && curv > 0.08 && slope < 1.1)) {
            surfMat = 11; // Snow
          } else if (slope > 1.05) {
            surfMat = (topY % 5 < 2) ? 7 : 6; // Slate & Rock cliff striations
          } else {
            surfMat = 6; // Rock
          }
        } else if (waterY > 0 && topY <= waterY + 1) {
          surfMat = 5; // Sand beach & riverbed
        } else if (coast > 0.38 && slope > 0.52) {
          surfMat = 10; // Sandstone coastal cliffs
        } else if (coast > 0.55 && topY <= waterY + 5) {
          surfMat = 5; // Wide warm sandy beach
        } else if (slope > 0.95) {
          surfMat = 6; // Exposed cliff rock
        } else if (flow > 0.65 && topY > waterY + 1) {
          surfMat = 3; // Ground / forest trail & stream banks
        } else {
          surfMat = fbm2D(x * 0.04, z * 0.04, 2, seed + 88) > 0.12 ? 2 : 1; // LeafyGrass & Grass
        }

        for (let y = 1; y <= topY + 1 && y < ny - 1; y++) {
          let occ = 0;
          if (y < topY) occ = 255;
          else if (y === topY) occ = Math.round(128 + frac * 127);
          else if (frac > 0.5) occ = Math.round((frac - 0.5) * 200);
          if (occ <= 0) continue;

          const vi = this.idx(x, y, z);
          this.occupancy[vi] = occ;
          this.material[vi] = y >= topY - 1 ? surfMat : (vol > 0.25 ? 8 : (alp > 0.15 ? 6 : 3));
        }

        // Fill turquoise Roblox ocean & central river water
        if (waterY > 0 && topY < waterY) {
          for (let y = topY + 1; y <= waterY; y++) {
            const vi = this.idx(x, y, z);
            if (this.occupancy[vi] < 128) {
              this.occupancy[vi] = y === waterY ? 200 : 255;
              this.material[vi] = WATER_ID;
            }
          }
        }
      }
    }

    // 4. Carve true 3D voxel caves (SW coastal sandstone sea cave + NW volcanic lava tunnel)
    const carveTunnel = (startV, endV, radV) => {
      const steps = 22;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const cx = startV[0] + (endV[0] - startV[0]) * t;
        const cy = startV[1] + (endV[1] - startV[1]) * t;
        const cz = startV[2] + (endV[2] - startV[2]) * t;
        const pad = Math.ceil(radV) + 1;
        for (let y = Math.max(waterY + 1, Math.floor(cy - pad)); y <= Math.min(ny - 2, Math.ceil(cy + pad)); y++) {
          for (let z = Math.max(2, Math.floor(cz - pad)); z <= Math.min(nz - 3, Math.ceil(cz + pad)); z++) {
            for (let x = Math.max(2, Math.floor(cx - pad)); x <= Math.min(nx - 3, Math.ceil(cx + pad)); x++) {
              const d = Math.hypot(x - cx, (y - cy) * 1.15, z - cz) / radV;
              if (d < 1.0) {
                const vi = this.idx(x, y, z);
                if (this.material[vi] !== WATER_ID) {
                  const next = Math.max(0, this.occupancy[vi] - Math.round((1 - d) * 255));
                  this.occupancy[vi] = next;
                  if (next === 0) this.material[vi] = AIR_ID;
                }
              }
            }
          }
        }
      }
    };

    // Coastal sea cave in SW sandstone bluff
    carveTunnel(
      [nx * 0.26, waterY + 2.5, nz * 0.66],
      [nx * 0.34, waterY + 3.5, nz * 0.58],
      2.6
    );

    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  // World presets & Procedural Generator
  generatePreset(preset = 'hills', seed = Math.floor(Math.random() * 10000), ocean = true) {
    if (preset === 'clear') {
      this.occupancy.fill(0);
      this.material.fill(AIR_ID);
      this.grassMap.fill(0);
      this.editedChunks.clear();
      this.markAllDirty();
      this.rebuildDirtyChunks();
      return;
    }

    if (preset === 'epic_island') {
      this.editedChunks.clear();
      this.generateEpicIsland(seed, ocean);
      return;
    }

    const defaults = {
      hills:           { biome: 'hills',           elevation: 1.0, roughness: 1.0, octaves: 4, seaLevel: Math.round(this.ny * 0.22) * VOXEL_SIZE, snowLine: 0.78 },
      islands:         { biome: 'islands',         elevation: 1.0, roughness: 1.0, octaves: 4, seaLevel: Math.round(this.ny * 0.26) * VOXEL_SIZE, snowLine: 0.85 },
      island:          { biome: 'islands',         elevation: 1.0, roughness: 1.0, octaves: 4, seaLevel: Math.round(this.ny * 0.26) * VOXEL_SIZE, snowLine: 0.85 },
      volcano:         { biome: 'volcano',         elevation: 1.15, roughness: 1.0, octaves: 4, seaLevel: Math.round(this.ny * 0.16) * VOXEL_SIZE, snowLine: 0.95 },
      volcano_island:  { biome: 'volcano_island',  elevation: 1.15, roughness: 1.0, octaves: 4, seaLevel: Math.round(this.ny * 0.25) * VOXEL_SIZE, snowLine: 0.95 },
      rocky_mountains: { biome: 'rocky_mountains', elevation: 1.25, roughness: 1.1, octaves: 5, seaLevel: Math.round(this.ny * 0.15) * VOXEL_SIZE, snowLine: 0.56 },
      mountains:       { biome: 'rocky_mountains', elevation: 1.25, roughness: 1.1, octaves: 5, seaLevel: Math.round(this.ny * 0.15) * VOXEL_SIZE, snowLine: 0.56 },
      flat_plains:     { biome: 'flat_plains',     elevation: 0.25, roughness: 0.6, octaves: 2, seaLevel: Math.round(this.ny * 0.16) * VOXEL_SIZE, snowLine: 0.95 },
      flat:            { biome: 'flat_plains',     elevation: 0.0, roughness: 0.5, octaves: 2, seaLevel: Math.round(this.ny * 0.16) * VOXEL_SIZE, snowLine: 0.95 },
      canyon:          { biome: 'canyon',          elevation: 1.1, roughness: 1.0, octaves: 4, seaLevel: Math.round(this.ny * 0.18) * VOXEL_SIZE, snowLine: 0.95 },
    };

    const cfg = defaults[preset] || defaults.hills;
    this.editedChunks.clear();
    this.generateProcedural({
      seed,
      biome: cfg.biome,
      elevation: cfg.elevation,
      roughness: cfg.roughness,
      octaves: cfg.octaves,
      ocean,
      seaLevel: cfg.seaLevel,
      snowLine: cfg.snowLine,
      onlyUnedited: false,
    });
  }

  generateProcedural({
    seed = 42,
    biome = 'hills',
    elevation = 1.0,
    roughness = 1.0,
    octaves = 4,
    ocean = true,
    seaLevel = 32,
    snowLine = 0.62,
    onlyUnedited = false,
  } = {}) {
    if (!onlyUnedited) {
      this.occupancy.fill(0);
      this.material.fill(AIR_ID);
      this.grassMap.fill(0);
    }

    const halfX = this.nx * 0.5;
    const halfZ = this.nz * 0.5;
    const waterY = ocean ? Math.max(1, Math.min(this.ny - 3, Math.round(seaLevel / VOXEL_SIZE))) : 0;
    const freqScale = 0.022 * Math.max(0.3, roughness);

    for (let z = 2; z < this.nz - 2; z++) {
      const cz = Math.floor(z / CHUNK_SIZE);
      for (let x = 2; x < this.nx - 2; x++) {
        const cx = Math.floor(x / CHUNK_SIZE);
        if (onlyUnedited && this.editedChunks.has(`${cx},${cz}`)) continue;

        // Clear column before regenerating
        if (onlyUnedited) {
          for (let y = 0; y < this.ny; y++) {
            const ci = this.idx(x, y, z);
            this.occupancy[ci] = 0;
            this.material[ci] = AIR_ID;
            this.grassMap[ci] = 0;
          }
        }

        const nx = (x - halfX) / this.nx;
        const nz = (z - halfZ) / this.nz;
        const dist = Math.sqrt(nx * nx + nz * nz) * 2.0;

        let h = this.ny * 0.24;
        let slopeHint = 0;
        let isLavaCrater = false;

        if (biome === 'flat_plains') {
          const gentle = elevation > 0.01 ? fbm2D(x * freqScale * 0.7, z * freqScale * 0.7, octaves, seed) * 2.5 * elevation : 0;
          h = this.ny * 0.25 + gentle;
        } else if (biome === 'hills') {
          const base = fbm2D(x * freqScale, z * freqScale, octaves, seed) * 6.5 * elevation;
          const ridge = ridged2D(x * freqScale * 0.8, z * freqScale * 0.8, Math.max(2, octaves - 1), seed + 7) * 8.5 * elevation;
          const lakeMask = ocean ? Math.exp(-((nx + 0.16) * (nx + 0.16) + (nz - 0.14) * (nz - 0.14)) * 26) : 0;
          h = this.ny * 0.32 + base + ridge * 0.55 - lakeMask * 11.5;
          slopeHint = ridge;
        } else if (biome === 'islands') {
          // Multi-island archipelago
          const mask1 = Math.max(0, 1.0 - dist * 1.15);
          const arch = fbm2D(x * freqScale * 1.4, z * freqScale * 1.4, octaves, seed) * 0.65 + 0.45;
          const peak = ridged2D(x * freqScale * 1.2, z * freqScale * 1.2, Math.max(2, octaves - 1), seed + 33) * 12.0 * elevation;
          h = 2 + Math.max(0, mask1 * 0.75 + arch * 0.55 - 0.32) * (this.ny * 0.42 * elevation + peak * 0.5);
          slopeHint = peak;
        } else if (biome === 'volcano' || biome === 'volcano_island') {
          const r = dist;
          const cone = Math.max(0, 1.0 - r * (biome === 'volcano_island' ? 1.18 : 0.95));
          const crater = r < 0.22 ? (0.22 - r) / 0.22 : 0;
          const detail = fbm2D(x * freqScale * 1.5, z * freqScale * 1.5, octaves, seed) * 4.5 * elevation;
          const ridge = ridged2D(x * freqScale * 1.8, z * freqScale * 1.8, 3, seed + 17) * 5.0 * elevation;
          const baseFloor = biome === 'volcano_island' ? 2.5 : this.ny * 0.22;
          h = baseFloor + Math.pow(cone, 1.25) * (this.ny * 0.62 * elevation) + (detail + ridge) * cone - crater * (this.ny * 0.24 * elevation);
          slopeHint = cone * 16;
          if (r < 0.15) isLavaCrater = true;
        } else if (biome === 'rocky_mountains') {
          const ridge = ridged2D(x * freqScale, z * freqScale, octaves, seed) * (this.ny * 0.54 * elevation);
          const detail = fbm2D(x * freqScale * 2.1, z * freqScale * 2.1, 3, seed + 19) * 3.8 * elevation;
          const edgeFade = Math.max(0.18, 1.0 - Math.pow(dist, 2.4) * 0.52);
          h = 4 + (ridge + detail) * edgeFade;
          slopeHint = ridge;
        } else if (biome === 'canyon') {
          const river = Math.abs(nx + fbm2D(x * freqScale * 0.9, z * freqScale * 0.9, 2, seed) * 0.25);
          const cut = Math.min(1, Math.max(0, (river - 0.08) / 0.16));
          const terrace = (Math.floor(cut * 4.5) / 4.5) * 0.45 + cut * 0.55;
          const mesa = fbm2D(x * freqScale * 1.5, z * freqScale * 1.5, octaves, seed + 5) * 4.0 * elevation;
          h = 4 + terrace * (this.ny * 0.48 * elevation) + mesa;
        }

        h = Math.max(2, Math.min(this.ny - 3, h));
        const topY = Math.floor(h);
        const frac = h - topY;

        for (let y = 1; y <= topY + 1 && y < this.ny - 1; y++) {
          let occ = 0;
          if (y < topY) occ = 255;
          else if (y === topY) occ = Math.round(128 + frac * 127);
          else if (frac > 0.5) occ = Math.round((frac - 0.5) * 200);
          if (occ <= 0) continue;

          let mat = 1; // Grass
          if (isLavaCrater && y >= topY - 2) {
            mat = 15; // CrackedLava
          } else if (biome === 'volcano' || biome === 'volcano_island') {
            if (biome === 'volcano_island' && waterY > 0 && y <= waterY + 1) mat = 5; // Sand beach
            else if (y > this.ny * 0.38) mat = 8; // Basalt
            else if (y > this.ny * 0.28) mat = 6; // Rock
            else if (y >= topY - 1) mat = 1; // Grass foothills
            else mat = 3; // Ground
          } else if (biome === 'canyon') {
            mat = y > topY - 2 ? 10 : (y % 4 < 2 ? 10 : 9); // Sandstone & Limestone
          } else if (biome === 'rocky_mountains') {
            if (y > this.ny * snowLine) mat = 11; // Snow
            else if (y > this.ny * 0.34 || slopeHint > 13) mat = 6; // Rock
            else if (y >= topY - 1) mat = 1; // Grass
            else mat = 3;
          } else if (biome === 'islands') {
            if (waterY > 0 && y <= waterY + 1) mat = 5; // Sand
            else if (y > this.ny * 0.48) mat = 6; // Rock
            else if (y >= topY - 1) mat = 1; // Grass
            else mat = 3;
          } else if (biome === 'hills') {
            if (waterY > 0 && y <= waterY && topY <= waterY + 1) mat = 5; // Sand near shore
            else if (y > this.ny * snowLine) mat = 11; // Snow
            else if (y > this.ny * 0.46) mat = 6; // Rock
            else if (y >= topY - 1) mat = 1; // Grass
            else mat = 3;
          } else {
            mat = y >= topY - 1 ? 1 : 3;
          }

          const i = this.idx(x, y, z);
          this.occupancy[i] = occ;
          this.material[i] = mat;
        }

        if (waterY > 0 && topY < waterY) {
          for (let y = topY + 1; y <= waterY; y++) {
            const i = this.idx(x, y, z);
            if (this.occupancy[i] < 128) {
              this.occupancy[i] = y === waterY ? 200 : 255;
              this.material[i] = WATER_ID;
            }
          }
        }
      }
    }

    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  // Clear only procedurally generated (non-edited) chunks so user can re-roll around hand-sculpted work
  clearGenerated() {
    this.pushUndo();
    for (let z = 0; z < this.nz; z++) {
      const cz = Math.floor(z / CHUNK_SIZE);
      for (let x = 0; x < this.nx; x++) {
        const cx = Math.floor(x / CHUNK_SIZE);
        if (this.editedChunks.has(`${cx},${cz}`)) continue;
        for (let y = 0; y < this.ny; y++) {
          const i = this.idx(x, y, z);
          this.occupancy[i] = 0;
          this.material[i] = AIR_ID;
          this.grassMap[i] = 0;
        }
      }
    }
    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  // Fill or clear sea-level Roblox water
  fillWaterLevel(worldY) {
    this.pushUndo();
    const vyMax = Math.max(1, Math.min(this.ny - 2, Math.round(worldY / this.voxelSizeY)));
    for (let z = 2; z < this.nz - 2; z++) {
      for (let x = 2; x < this.nx - 2; x++) {
        for (let y = 1; y <= vyMax; y++) {
          const i = this.idx(x, y, z);
          if (this.material[i] === AIR_ID || this.occupancy[i] < 128) {
            this.occupancy[i] = y === vyMax ? 200 : 255;
            this.material[i] = WATER_ID;
          }
        }
      }
    }
    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  clearWater() {
    this.pushUndo();
    for (let i = 0; i < this.total; i++) {
      if (this.material[i] === WATER_ID) {
        this.material[i] = AIR_ID;
        this.occupancy[i] = 0;
      }
    }
    this.markAllDirty();
    this.rebuildDirtyChunks();
  }

  // Sculpting brush application (supports 12 brushes, 6 tips including Cone, Pyramid & Custom OBJ Mesh)
  applyBrush({
    tool,
    center,
    normal,
    radius = 16,
    strength = 0.65,
    shape = 'sphere',
    falloffType = 'smooth',
    heightScale = 1.0,
    rotationY = 0,
    planeLock = false,
    autoMaterial = false,
    customTip = null,
    materialId = 1,
    flattenY = 0,
    grassLength = 0.7,
    grassErase = false,
  }) {
    const rVox = Math.max(1, radius / this.voxelSizeXZ);
    const ryVox = Math.max(1, (radius * heightScale) / this.voxelSizeY);
    let [cx, cy, cz] = this.worldToVoxel(center.x, center.y, center.z);

    if (planeLock) {
      cy = flattenY / this.voxelSizeY;
    }

    // Cave tool shifts slightly inward along -normal so it tunnels right into hillsides
    if (tool === 'cave' && normal) {
      cx -= normal.x * rVox * 0.45;
      cy -= normal.y * ryVox * 0.35;
      cz -= normal.z * rVox * 0.45;
    }

    const padXZ = Math.ceil(rVox * 1.25) + 1;
    const padY = Math.ceil(ryVox * 1.25) + 1;
    const x0 = Math.max(2, Math.floor(cx - padXZ));
    const x1 = Math.min(this.nx - 3, Math.ceil(cx + padXZ));
    const y0 = Math.max(1, Math.floor(cy - padY));
    const y1 = Math.min(this.ny - 2, Math.ceil(cy + padY));
    const z0 = Math.max(2, Math.floor(cz - padXZ));
    const z1 = Math.min(this.nz - 3, Math.ceil(cz + padXZ));

    const needsCopy = tool === 'smooth' || tool === 'erode' || tool === 'grow';
    let copyGrid = null;
    const sx = x1 - x0 + 3;
    const sy = y1 - y0 + 3;
    const sz = z1 - z0 + 3;
    if (needsCopy) {
      copyGrid = new Uint8Array(sx * sy * sz);
      for (let y = y0 - 1; y <= y1 + 1; y++) {
        for (let z = z0 - 1; z <= z1 + 1; z++) {
          for (let x = x0 - 1; x <= x1 + 1; x++) {
            const li = ((y - (y0 - 1)) * sz + (z - (z0 - 1))) * sx + (x - (x0 - 1));
            copyGrid[li] = this.getSolidOcc(x, y, z);
          }
        }
      }
    }

    const targetVy = flattenY / this.voxelSizeY;
    const cosR = Math.cos(-rotationY);
    const sinR = Math.sin(-rotationY);

    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const dx0 = x - cx;
          const dy = (y - cy) / Math.max(0.2, heightScale);
          const dz0 = z - cz;
          const dx = dx0 * cosR - dz0 * sinR;
          const dz = dx0 * sinR + dz0 * cosR;

          let d = 2.0;
          if (shape === 'cube') {
            d = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / rVox;
          } else if (shape === 'cylinder') {
            d = Math.max(Math.sqrt(dx * dx + dz * dz) / rVox, Math.abs(dy) / (rVox * 1.1));
          } else if (shape === 'cone') {
            // Upright cone pointing +Y
            const nyNorm = (dy / rVox + 1.0) * 0.5; // 0 at base, 1 at tip
            if (nyNorm >= 0 && nyNorm <= 1) {
              const allowedR = Math.max(0.05, 1.0 - nyNorm);
              const rXZ = Math.sqrt(dx * dx + dz * dz) / rVox;
              d = Math.max(rXZ / allowedR, Math.abs(dy / rVox));
            }
          } else if (shape === 'pyramid') {
            const nyNorm = (dy / rVox + 1.0) * 0.5;
            if (nyNorm >= 0 && nyNorm <= 1) {
              const allowedR = Math.max(0.05, 1.0 - nyNorm);
              const rBox = Math.max(Math.abs(dx), Math.abs(dz)) / rVox;
              d = Math.max(rBox / allowedR, Math.abs(dy / rVox));
            }
          } else if (shape === 'custom' && customTip) {
            const u = (dx / rVox + 1.0) * 0.5;
            const v = (dy / rVox + 1.0) * 0.5;
            const w = (dz / rVox + 1.0) * 0.5;
            if (u >= 0 && u < 1 && v >= 0 && v < 1 && w >= 0 && w < 1) {
              const res = customTip.res;
              const ix = Math.floor(u * res);
              const iy = Math.floor(v * res);
              const iz = Math.floor(w * res);
              const inside = customTip.mask[(iy * res + iz) * res + ix] > 0;
              d = inside ? 0.15 : 2.0;
            }
          } else {
            d = Math.sqrt(dx * dx + dy * dy + dz * dz) / rVox;
          }
          if (d >= 1.0) continue;

          let falloff;
          if (falloffType === 'hard') falloff = 1.0;
          else if (falloffType === 'soft') falloff = Math.pow(1.0 - d, 3.0);
          else falloff = (1.0 - d) * (1.0 - d);

          const i = this.idx(x, y, z);
          const curOcc = this.occupancy[i];
          const curMat = this.material[i];
          const chosenMat = autoMaterial
            ? (y > this.ny * 0.65 ? 11 : Math.abs(dy) < rVox * 0.35 && normal && normal.y < 0.65 ? 6 : materialId)
            : materialId;

          if (tool === 'add') {
            const delta = Math.round(falloff * strength * 120);
            if (chosenMat === WATER_ID) {
              if (curMat === AIR_ID || curMat === WATER_ID || curOcc < 128) {
                this.occupancy[i] = Math.min(255, curOcc + delta);
                this.material[i] = WATER_ID;
              }
            } else {
              const base = curMat === WATER_ID ? 0 : curOcc;
              const next = Math.min(255, base + delta);
              this.occupancy[i] = next;
              if (next > 0) this.material[i] = chosenMat;
            }
          } else if (tool === 'subtract' || tool === 'cave') {
            const mult = tool === 'cave' ? 190 : 135;
            const delta = Math.round(falloff * strength * mult);
            const next = Math.max(0, curOcc - delta);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
          } else if (tool === 'chisel') {
            const planeDist = normal ? (dx * normal.x + dy * normal.y + dz * normal.z) : dy;
            if (planeDist > -0.35 * rVox) {
              const sharp = Math.max(0, 1.0 - d * 0.85);
              const delta = Math.round(sharp * strength * 175);
              const next = Math.max(0, curOcc - delta);
              this.occupancy[i] = next;
              if (next === 0) this.material[i] = AIR_ID;
            }
          } else if (tool === 'smooth' && copyGrid) {
            if (curMat === WATER_ID) continue;
            let sum = 0;
            for (let oy = -1; oy <= 1; oy++) {
              for (let oz = -1; oz <= 1; oz++) {
                for (let ox = -1; ox <= 1; ox++) {
                  const li = ((y + oy - (y0 - 1)) * sz + (z + oz - (z0 - 1))) * sx + (x + ox - (x0 - 1));
                  sum += copyGrid[li];
                }
              }
            }
            const avg = sum / 27;
            const blend = falloff * strength * 0.7;
            const next = Math.round(curOcc + (avg - curOcc) * blend);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
            else if (curMat === AIR_ID) this.material[i] = chosenMat;
          } else if (tool === 'erode' && copyGrid) {
            if (curMat === WATER_ID) continue;
            // Wear down exposed peaks & steep faces where neighbors are lower/air
            let solidNeighbors = 0;
            for (let oy = -1; oy <= 1; oy++) {
              for (let oz = -1; oz <= 1; oz++) {
                for (let ox = -1; ox <= 1; ox++) {
                  const li = ((y + oy - (y0 - 1)) * sz + (z + oz - (z0 - 1))) * sx + (x + ox - (x0 - 1));
                  if (copyGrid[li] >= 128) solidNeighbors++;
                }
              }
            }
            if (curOcc > 0 && solidNeighbors < 16) {
              const wear = Math.round(falloff * strength * (16 - solidNeighbors) * 14);
              const next = Math.max(0, curOcc - wear);
              this.occupancy[i] = next;
              if (next === 0) this.material[i] = AIR_ID;
              else if (autoMaterial) this.material[i] = 6; // Expose rock
            }
          } else if (tool === 'grow' && copyGrid) {
            if (curMat === WATER_ID) continue;
            // Expand surface uniformly outward along existing solid neighbors
            let maxN = curOcc;
            for (let oy = -1; oy <= 1; oy++) {
              for (let oz = -1; oz <= 1; oz++) {
                for (let ox = -1; ox <= 1; ox++) {
                  const li = ((y + oy - (y0 - 1)) * sz + (z + oz - (z0 - 1))) * sx + (x + ox - (x0 - 1));
                  if (copyGrid[li] > maxN) maxN = copyGrid[li];
                }
              }
            }
            if (maxN >= 128) {
              const next = Math.min(255, curOcc + Math.round(falloff * strength * 110));
              this.occupancy[i] = next;
              if (curMat === AIR_ID && next > 0) this.material[i] = chosenMat;
            }
          } else if (tool === 'noise') {
            if (curMat === WATER_ID) continue;
            const n = fbm2D(x * 0.22, z * 0.22, 3, 777);
            const delta = Math.round(n * falloff * strength * 145);
            const next = Math.max(0, Math.min(255, curOcc + delta));
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
            else if (curMat === AIR_ID) this.material[i] = chosenMat;
          } else if (tool === 'terrace') {
            if (curMat === WATER_ID) continue;
            const stepV = 3; // 12-stud terrace steps
            const snappedY = Math.round(cy / stepV) * stepV;
            const desired = y < snappedY ? 255 : y > snappedY ? 0 : 180;
            const next = Math.round(curOcc + (desired - curOcc) * falloff * strength * 0.72);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
            else if (curMat === AIR_ID) this.material[i] = chosenMat;
          } else if (tool === 'flatten') {
            if (curMat === WATER_ID) continue;
            const desired = y < targetVy - 0.5 ? 255 : y > targetVy + 0.5 ? 0 : Math.round((targetVy + 0.5 - y) * 255);
            const blend = falloff * strength * 0.65;
            const next = Math.round(curOcc + (desired - curOcc) * blend);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
            else if (curMat === AIR_ID) this.material[i] = chosenMat;
          } else if (tool === 'paint') {
            if (chosenMat === WATER_ID) {
              if (curOcc < 128 || curMat === WATER_ID) {
                this.occupancy[i] = Math.min(255, curOcc + Math.round(falloff * strength * 140));
                this.material[i] = WATER_ID;
              }
            } else if (curOcc > 40 && curMat !== WATER_ID) {
              this.material[i] = chosenMat;
            }
          } else if (tool === 'grass') {
            if (curOcc > 40 && curMat !== WATER_ID) {
              if (grassErase) {
                this.grassMap[i] = 1;
              } else {
                const norm = Math.max(0, Math.min(1, (grassLength - 0.1) / 1.4));
                this.grassMap[i] = 2 + Math.round(norm * 253);
                if (curMat === 3 || curMat === 4) this.material[i] = 1;
              }
            }
          }
        }
      }
    }

    this.markEditedBox(x0, z0, x1, z1);
    this.markEditedBox(x0, z0, x1, z1);
    this.markBoxDirty(x0, z0, x1, z1);
    this.rebuildDirtyChunks();
  }

  // Ramp brush: creates a smooth sloped ramp connecting world startPt to endPt
  applyRamp(startPt, endPt, radius = 16, materialId = 1) {
    this.pushUndo();
    const [sx, sy, sz] = this.worldToVoxel(startPt.x, startPt.y, startPt.z);
    const [ex, ey, ez] = this.worldToVoxel(endPt.x, endPt.y, endPt.z);
    const rVox = Math.max(1.5, radius / this.voxelSizeXZ);

    const vxLen = ex - sx;
    const vzLen = ez - sz;
    const segLenSq = vxLen * vxLen + vzLen * vzLen;
    if (segLenSq < 0.5) return;

    const minX = Math.max(2, Math.floor(Math.min(sx, ex) - rVox - 1));
    const maxX = Math.min(this.nx - 3, Math.ceil(Math.max(sx, ex) + rVox + 1));
    const minZ = Math.max(2, Math.floor(Math.min(sz, ez) - rVox - 1));
    const maxZ = Math.min(this.nz - 3, Math.ceil(Math.max(sz, ez) + rVox + 1));

    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const t = Math.max(0, Math.min(1, ((x - sx) * vxLen + (z - sz) * vzLen) / segLenSq));
        const px = sx + vxLen * t;
        const pz = sz + vzLen * t;
        const distXZ = Math.hypot(x - px, z - pz);
        if (distXZ > rVox) continue;

        const targetY = sy + (ey - sy) * t;
        const topY = Math.floor(targetY);
        const frac = targetY - topY;
        const blend = 1.0 - Math.pow(distXZ / rVox, 2);

        for (let y = 1; y < this.ny - 1; y++) {
          const i = this.idx(x, y, z);
          if (y < topY) {
            if (this.occupancy[i] < 255) {
              this.occupancy[i] = Math.max(this.occupancy[i], Math.round(255 * blend));
              this.material[i] = materialId;
            }
          } else if (y === topY) {
            const desired = Math.round(128 + frac * 127);
            this.occupancy[i] = Math.round(this.occupancy[i] + (desired - this.occupancy[i]) * blend);
            if (this.occupancy[i] > 0) this.material[i] = materialId;
          } else if (y > topY && y <= topY + 4 && distXZ < rVox * 0.85) {
            // Clear overhang directly above ramp surface
            this.occupancy[i] = Math.round(this.occupancy[i] * (1.0 - blend));
            if (this.occupancy[i] === 0) this.material[i] = AIR_ID;
          }
        }
      }
    }

    this.markEditedBox(minX, minZ, maxX, maxZ);
    this.markBoxDirty(minX, minZ, maxX, maxZ);
    this.rebuildDirtyChunks();
  }

  // Stamp or carve custom 3D shapes (mountain, wedge, torus, sphere, box, cylinder)
  stampShape({
    shape = 'mountain',
    center,
    size = 36,
    height = 36,
    rotationY = 0,
    mode = 'add',
    materialId = 6,
  }) {
    this.pushUndo();

    const rx = Math.max(2, (size * 0.5) / this.voxelSizeXZ);
    const ry = Math.max(2, (height * 0.5) / this.voxelSizeY);
    const rz = rx;

    const [cx, cy, cz] = this.worldToVoxel(center.x, center.y, center.z);
    const maxR = Math.ceil(Math.max(rx, ry, rz) * 1.4) + 2;

    const x0 = Math.max(1, Math.floor(cx - maxR));
    const x1 = Math.min(this.nx - 2, Math.ceil(cx + maxR));
    const y0 = Math.max(1, Math.floor(cy - maxR));
    const y1 = Math.min(this.ny - 2, Math.ceil(cy + maxR));
    const z0 = Math.max(1, Math.floor(cz - maxR));
    const z1 = Math.min(this.nz - 2, Math.ceil(cz + maxR));

    const cosR = Math.cos(-rotationY);
    const sinR = Math.sin(-rotationY);
    const seed = Math.floor((cx * 17 + cz * 31) % 997);

    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const dx0 = x - cx;
          const dy = y - cy;
          const dz0 = z - cz;
          const dx = dx0 * cosR - dz0 * sinR;
          const dz = dx0 * sinR + dz0 * cosR;

          let sdf = 10; // negative = inside shape

          if (shape === 'sphere') {
            sdf = Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2 + (dz / rz) ** 2) - 1.0;
            sdf *= Math.min(rx, ry);
          } else if (shape === 'box') {
            const qx = Math.abs(dx) - rx;
            const qy = Math.abs(dy) - ry;
            const qz = Math.abs(dz) - rz;
            sdf = Math.max(qx, qy, qz);
          } else if (shape === 'cylinder') {
            const dRad = Math.sqrt(dx * dx + dz * dz) - rx;
            const dY = Math.abs(dy) - ry;
            sdf = Math.max(dRad, dY);
          } else if (shape === 'wedge') {
            // 3D ramp/wedge: slopes upward along +Z from -rz to +rz
            const qx = Math.abs(dx) - rx;
            const qz = Math.abs(dz) - rz;
            const qyBottom = -ry - dy;
            const slopeY = -ry + ((dz + rz) / (2 * rz)) * (2 * ry);
            const qSlope = (dy - slopeY) * 0.707;
            sdf = Math.max(qx, qz, qyBottom, qSlope);
          } else if (shape === 'torus') {
            // Vertical standing arch / ring torus when rotated, or horizontal ring
            const major = rx * 0.72;
            const minor = Math.max(1.4, rx * 0.28);
            const qx = Math.sqrt(dx * dx + dy * dy) - major;
            sdf = Math.sqrt(qx * qx + dz * dz) - minor;
          } else if (shape === 'mountain') {
            const rad = Math.sqrt(dx * dx + dz * dz) / rx;
            if (rad < 1.25) {
              const cone = Math.max(0, 1.0 - rad) ** 1.35;
              const ridge = ridged2D(x * 0.09, z * 0.09, 3, seed) * 0.55 + 0.45;
              const peakH = cone * ridge * (ry * 2.1);
              sdf = dy - (peakH - ry * 0.3);
            }
          }

          if (sdf > 1.2) continue;
          const occVal = Math.max(0, Math.min(255, Math.round((0.5 - sdf) * 255)));
          const i = this.idx(x, y, z);

          if (mode === 'carve') {
            const next = Math.max(0, this.occupancy[i] - occVal);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
          } else {
            if (occVal > this.occupancy[i] || this.material[i] === WATER_ID) {
              this.occupancy[i] = Math.max(this.material[i] === WATER_ID ? 0 : this.occupancy[i], occVal);
              if (shape === 'mountain') {
                // Automatic snow/rock/grass alpine layering on mountain stamps
                if (dy > ry * 0.95) this.material[i] = 11; // Snow
                else if (dy > ry * 0.25) this.material[i] = materialId;
                else this.material[i] = 1; // Grass base
              } else {
                this.material[i] = materialId;
              }
            }
          }
        }
      }
    }

    this.markEditedBox(x0, z0, x1, z1);
    this.markBoxDirty(x0, z0, x1, z1);
    this.rebuildDirtyChunks();
  }

  rebuildDirtyChunks() {
    if (this.dirtyChunks.size === 0) return;
    for (const key of this.dirtyChunks) {
      const [cx, cz] = key.split(',').map(Number);
      this.buildChunk(cx, cz);
    }
    this.dirtyChunks.clear();
    if (this.onGrassDirty) this.onGrassDirty();
  }

  // Surface Nets mesher for one chunk (solid + water + grass spots)
  buildChunk(cx, cz) {
    const key = `${cx},${cz}`;
    const existing = this.chunks.get(key);
    if (existing) {
      if (existing.solidMesh) {
        this.group.remove(existing.solidMesh);
        existing.solidMesh.geometry.dispose();
      }
      if (existing.waterMesh) {
        this.group.remove(existing.waterMesh);
        existing.waterMesh.geometry.dispose();
      }
    }

    const xStart = cx * CHUNK_SIZE;
    const zStart = cz * CHUNK_SIZE;
    const xEnd = Math.min(this.nx - 1, xStart + CHUNK_SIZE);
    const zEnd = Math.min(this.nz - 1, zStart + CHUNK_SIZE);
    const yEnd = this.ny - 1;

    const grassSpots = [];
    const solidGeom = this.meshRegionSurfaceNets(xStart, zStart, xEnd, yEnd, zEnd, false, grassSpots);
    const waterGeom = this.meshRegionSurfaceNets(xStart, zStart, xEnd, yEnd, zEnd, true, null);

    let solidMesh = null;
    if (solidGeom) {
      solidMesh = new THREE.Mesh(solidGeom, this.solidMaterial);
      solidMesh.castShadow = true;
      solidMesh.receiveShadow = true;
      solidMesh.userData.isTerrain = true;
      this.group.add(solidMesh);
    }

    let waterMesh = null;
    if (waterGeom) {
      waterMesh = new THREE.Mesh(waterGeom, this.waterMaterial);
      waterMesh.receiveShadow = true;
      waterMesh.renderOrder = 2;
      waterMesh.userData.isWater = true;
      this.group.add(waterMesh);
    }

    this.chunks.set(key, { solidMesh, waterMesh, grassSpots });
  }

  meshRegionSurfaceNets(xStart, zStart, xEnd, yEnd, zEnd, isWater, grassSpots) {
    const iso = 127.5;
    const sx = (xEnd - xStart) + 2;
    const sy = yEnd + 1;
    const sz = (zEnd - zStart) + 2;

    const vx0 = Math.max(0, xStart - 1);
    const vz0 = Math.max(0, zStart - 1);
    const vx1 = Math.min(this.nx - 2, xEnd);
    const vz1 = Math.min(this.nz - 2, zEnd);

    const gridW = vx1 - vx0 + 1;
    const gridH = yEnd;
    const gridD = vz1 - vz0 + 1;
    if (gridW <= 0 || gridH <= 0 || gridD <= 0) return null;

    const cellVertIndex = new Int32Array(gridW * gridH * gridD).fill(-1);
    const vertsPos = [];
    const vertsMat = [];
    const vertsGrass = [];

    const getOcc = isWater
      ? (x, y, z) => this.getWaterOcc(x, y, z)
      : (x, y, z) => this.getSolidOcc(x, y, z);

    const cOcc = new Float32Array(8);

    // 1. Place one vertex inside every sign-changing cell
    for (let y = 0; y < gridH; y++) {
      for (let dz = 0; dz < gridD; dz++) {
        const z = vz0 + dz;
        for (let dx = 0; dx < gridW; dx++) {
          const x = vx0 + dx;

          let mask = 0;
          let touchesWater = !isWater;
          for (let c = 0; c < 8; c++) {
            const ox = c & 1;
            const oy = (c >> 1) & 1;
            const oz = (c >> 2) & 1;
            const o = getOcc(x + ox, y + oy, z + oz);
            cOcc[c] = o;
            if (o >= iso) mask |= (1 << c);
            if (isWater && !touchesWater && this.hasWaterVoxel(x + ox, y + oy, z + oz)) {
              touchesWater = true;
            }
          }

          if (mask === 0 || mask === 255 || !touchesWater) continue;

          // Average all edge zero-crossings inside this cell
          let px = 0, py = 0, pz = 0, count = 0;
          for (let e = 0; e < 12; e++) {
            const [a, b] = CUBE_EDGES[e];
            const oa = cOcc[a];
            const ob = cOcc[b];
            if ((oa >= iso) === (ob >= iso)) continue;
            const t = (iso - oa) / (ob - oa);
            const ax = a & 1, ay = (a >> 1) & 1, az = (a >> 2) & 1;
            const bx = b & 1, by = (b >> 1) & 1, bz = (b >> 2) & 1;
            px += ax + (bx - ax) * t;
            py += ay + (by - ay) * t;
            pz += az + (bz - az) * t;
            count++;
          }
          if (count === 0) continue;
          px = this.originX + (x + px / count) * this.voxelSizeXZ;
          py = (y + py / count) * this.voxelSizeY;
          pz = this.originZ + (z + pz / count) * this.voxelSizeXZ;

          // Pick dominant solid material among inside corners
          let bestMat = 1;
          let bestOcc = -1;
          let bestGrass = 0;
          if (!isWater) {
            for (let c = 0; c < 8; c++) {
              if (cOcc[c] >= iso && cOcc[c] > bestOcc) {
                const ox = c & 1, oy = (c >> 1) & 1, oz = (c >> 2) & 1;
                const ii = this.idx(x + ox, y + oy, z + oz);
                const m = this.material[ii];
                if (m > 0 && m !== WATER_ID) {
                  bestOcc = cOcc[c];
                  bestMat = m;
                  bestGrass = this.grassMap[ii];
                }
              }
            }
          }

          const vi = vertsPos.length / 3;
          cellVertIndex[(y * gridD + dz) * gridW + dx] = vi;
          vertsPos.push(px, py, pz);
          vertsMat.push(bestMat - 1); // 0-based layer index for shader
          vertsGrass.push(bestGrass);
        }
      }
    }

    if (vertsPos.length === 0) return null;

    // 2. Emit quads for each sign-changing interior edge
    const quads = [];
    const cellIdx = (dx, y, dz) => cellVertIndex[(y * gridD + dz) * gridW + dx];

    for (let y = 0; y < gridH; y++) {
      for (let dz = 0; dz < gridD; dz++) {
        const z = vz0 + dz;
        if (z < zStart || z >= zEnd) continue;
        for (let dx = 0; dx < gridW; dx++) {
          const x = vx0 + dx;
          if (x < xStart || x >= xEnd) continue;

          const o0 = getOcc(x, y, z) >= iso;

          // X-aligned edge (x, y, z) -> (x+1, y, z)
          if (y > 0 && dz > 0) {
            const ox = getOcc(x + 1, y, z) >= iso;
            if (o0 !== ox && (!isWater || this.hasWaterVoxel(x, y, z) || this.hasWaterVoxel(x + 1, y, z))) {
              const v0 = cellIdx(dx, y - 1, dz - 1);
              const v1 = cellIdx(dx, y, dz - 1);
              const v2 = cellIdx(dx, y, dz);
              const v3 = cellIdx(dx, y - 1, dz);
              if (v0 >= 0 && v1 >= 0 && v2 >= 0 && v3 >= 0) {
                if (o0) quads.push(v0, v1, v2, v3);
                else quads.push(v0, v3, v2, v1);
              }
            }
          }

          // Y-aligned edge (x, y, z) -> (x, y+1, z)
          if (dx > 0 && dz > 0 && y < gridH - 1) {
            const oy = getOcc(x, y + 1, z) >= iso;
            if (o0 !== oy && (!isWater || this.hasWaterVoxel(x, y, z) || this.hasWaterVoxel(x, y + 1, z))) {
              const v0 = cellIdx(dx - 1, y, dz - 1);
              const v1 = cellIdx(dx - 1, y, dz);
              const v2 = cellIdx(dx, y, dz);
              const v3 = cellIdx(dx, y, dz - 1);
              if (v0 >= 0 && v1 >= 0 && v2 >= 0 && v3 >= 0) {
                if (o0) quads.push(v0, v1, v2, v3);
                else quads.push(v0, v3, v2, v1);
              }
            }
          }

          // Z-aligned edge (x, y, z) -> (x, y, z+1)
          if (y > 0 && dx > 0) {
            const oz = getOcc(x, y, z + 1) >= iso;
            if (o0 !== oz && (!isWater || this.hasWaterVoxel(x, y, z) || this.hasWaterVoxel(x, y, z + 1))) {
              const v0 = cellIdx(dx - 1, y - 1, dz);
              const v1 = cellIdx(dx, y - 1, dz);
              const v2 = cellIdx(dx, y, dz);
              const v3 = cellIdx(dx - 1, y, dz);
              if (v0 >= 0 && v1 >= 0 && v2 >= 0 && v3 >= 0) {
                if (o0) quads.push(v0, v1, v2, v3);
                else quads.push(v0, v3, v2, v1);
              }
            }
          }
        }
      }
    }

    if (quads.length === 0) return null;

    // 3. Compute smooth vertex normals from indexed quads
    const vCount = vertsPos.length / 3;
    const smoothNormals = new Float32Array(vCount * 3);

    const addTriNormal = (a, b, c) => {
      const ax = vertsPos[a * 3], ay = vertsPos[a * 3 + 1], az = vertsPos[a * 3 + 2];
      const bx = vertsPos[b * 3], by = vertsPos[b * 3 + 1], bz = vertsPos[b * 3 + 2];
      const cx = vertsPos[c * 3], cy = vertsPos[c * 3 + 1], cz = vertsPos[c * 3 + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      smoothNormals[a * 3] += nx; smoothNormals[a * 3 + 1] += ny; smoothNormals[a * 3 + 2] += nz;
      smoothNormals[b * 3] += nx; smoothNormals[b * 3 + 1] += ny; smoothNormals[b * 3 + 2] += nz;
      smoothNormals[c * 3] += nx; smoothNormals[c * 3 + 1] += ny; smoothNormals[c * 3 + 2] += nz;
    };

    for (let q = 0; q < quads.length; q += 4) {
      const a = quads[q], b = quads[q + 1], c = quads[q + 2], d = quads[q + 3];
      addTriNormal(a, b, c);
      addTriNormal(a, c, d);
    }

    for (let i = 0; i < vCount; i++) {
      const nx = smoothNormals[i * 3];
      const ny = smoothNormals[i * 3 + 1];
      const nz = smoothNormals[i * 3 + 2];
      const len = Math.hypot(nx, ny, nz) || 1;
      smoothNormals[i * 3] = nx / len;
      smoothNormals[i * 3 + 1] = ny / len;
      smoothNormals[i * 3 + 2] = nz / len;

      // Collect grass spots for top-facing grass or custom grass-patch vertices
      if (grassSpots && !isWater && smoothNormals[i * 3 + 1] > 0.62) {
        const matId = vertsMat[i] + 1;
        const gCode = vertsGrass[i];
        const isGrassMat = matId === 1 || matId === 2;
        if (gCode !== 1 && (isGrassMat || gCode >= 2)) {
          let customScale = -1; // -1 = use global GrassLength
          if (gCode >= 2) {
            customScale = 0.1 + ((gCode - 2) / 253) * 1.4;
          }
          grassSpots.push({
            x: vertsPos[i * 3],
            y: vertsPos[i * 3 + 1],
            z: vertsPos[i * 3 + 2],
            ny: smoothNormals[i * 3 + 1],
            matId,
            customScale,
          });
        }
      }
    }

    // 4. Build non-indexed triangle buffers with per-triangle 3-material blending
    const triCount = (quads.length / 4) * 2;
    const positions = new Float32Array(triCount * 9);
    const normals = new Float32Array(triCount * 9);
    const matIds = isWater ? null : new Float32Array(triCount * 9);
    const matWeights = isWater ? null : new Float32Array(triCount * 9);

    let ptr = 0;
    const emitTri = (a, b, c) => {
      const idxArr = [a, b, c];
      let m0 = 0, m1 = 0, m2 = 0;
      if (!isWater) {
        m0 = vertsMat[a];
        m1 = vertsMat[b];
        m2 = vertsMat[c];
      }

      for (let k = 0; k < 3; k++) {
        const vi = idxArr[k];
        positions[ptr] = vertsPos[vi * 3];
        positions[ptr + 1] = vertsPos[vi * 3 + 1];
        positions[ptr + 2] = vertsPos[vi * 3 + 2];

        normals[ptr] = smoothNormals[vi * 3];
        normals[ptr + 1] = smoothNormals[vi * 3 + 1];
        normals[ptr + 2] = smoothNormals[vi * 3 + 2];

        if (!isWater) {
          matIds[ptr] = m0;
          matIds[ptr + 1] = m1;
          matIds[ptr + 2] = m2;

          matWeights[ptr] = k === 0 ? 1 : 0;
          matWeights[ptr + 1] = k === 1 ? 1 : 0;
          matWeights[ptr + 2] = k === 2 ? 1 : 0;
        }
        ptr += 3;
      }
    };

    for (let q = 0; q < quads.length; q += 4) {
      const a = quads[q], b = quads[q + 1], c = quads[q + 2], d = quads[q + 3];
      emitTri(a, b, c);
      emitTri(a, c, d);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    if (!isWater) {
      geom.setAttribute('aMatIds', new THREE.BufferAttribute(matIds, 3));
      geom.setAttribute('aMatWeights', new THREE.BufferAttribute(matWeights, 3));
    }
    geom.computeBoundingSphere();
    return geom;
  }

  getRaycastTargets() {
    const targets = [];
    for (const c of this.chunks.values()) {
      if (c.solidMesh) targets.push(c.solidMesh);
    }
    return targets;
  }

  getAllGrassSpots() {
    const all = [];
    for (const c of this.chunks.values()) {
      if (c.grassSpots && c.grassSpots.length) {
        for (let i = 0; i < c.grassSpots.length; i++) all.push(c.grassSpots[i]);
      }
    }
    return all;
  }

  setWireframe(enabled) {
    this.solidMaterial.wireframe = enabled;
  }

  // ---------- 3D Region Selection & Mesh-Like Transform ----------
  // Extract a snapshot of voxels inside a world-space box { min: [x,y,z], max: [x,y,z] }
  extractRegion(box) {
    const [vx0f, vy0f, vz0f] = this.worldToVoxel(box.min[0], box.min[1], box.min[2]);
    const [vx1f, vy1f, vz1f] = this.worldToVoxel(box.max[0], box.max[1], box.max[2]);
    const x0 = Math.max(1, Math.min(this.nx - 2, Math.floor(Math.min(vx0f, vx1f))));
    const x1 = Math.max(1, Math.min(this.nx - 2, Math.ceil(Math.max(vx0f, vx1f))));
    const y0 = Math.max(1, Math.min(this.ny - 2, Math.floor(Math.min(vy0f, vy1f))));
    const y1 = Math.max(1, Math.min(this.ny - 2, Math.ceil(Math.max(vy0f, vy1f))));
    const z0 = Math.max(1, Math.min(this.nz - 2, Math.floor(Math.min(vz0f, vz1f))));
    const z1 = Math.max(1, Math.min(this.nz - 2, Math.ceil(Math.max(vz0f, vz1f))));

    const sx = Math.max(1, x1 - x0 + 1);
    const sy = Math.max(1, y1 - y0 + 1);
    const sz = Math.max(1, z1 - z0 + 1);
    const occ = new Uint8Array(sx * sy * sz);
    const mat = new Uint8Array(sx * sy * sz);
    const grass = new Uint8Array(sx * sy * sz);

    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        for (let x = 0; x < sx; x++) {
          const gi = this.idx(x0 + x, y0 + y, z0 + z);
          const li = (y * sz + z) * sx + x;
          occ[li] = this.occupancy[gi];
          mat[li] = this.material[gi];
          grass[li] = this.grassMap[gi];
        }
      }
    }

    // Also build a standalone preview Three.js BufferGeometry of the selected region
    const geom = this.meshRegionSurfaceNets(x0, z0, x1 + 1, this.ny - 1, z1 + 1, false, null);
    const [cxW, cyW, czW] = this.voxelToWorld((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
    if (geom) {
      geom.translate(-cxW, -cyW, -czW);
      geom.computeBoundingSphere();
    }

    return {
      x0, y0, z0, x1, y1, z1,
      sx, sy, sz,
      centerWorld: [cxW, cyW, czW],
      sizeWorld: [sx * this.voxelSizeXZ, sy * this.voxelSizeY, sz * this.voxelSizeXZ],
      occ, mat, grass,
      previewGeometry: geom,
    };
  }

  // Commit a transformed region snapshot back into the voxel grid (Move or Duplicate, 3D scale & 3D rotation)
  commitRegion(region, {
    offset = [0, 0, 0],
    scale = [1, 1, 1],
    rotationYDeg = 0,
    rotationDeg = null,
    duplicate = false,
  } = {}) {
    this.pushUndo();

    const { x0, y0, z0, x1, y1, z1, sx, sy, sz, occ, mat, grass } = region;

    // If moving (not duplicating), clear the original source box first
    if (!duplicate) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          for (let x = x0; x <= x1; x++) {
            const gi = this.idx(x, y, z);
            this.occupancy[gi] = 0;
            this.material[gi] = AIR_ID;
            this.grassMap[gi] = 0;
          }
        }
      }
    }

    const srcCx = (x0 + x1) * 0.5;
    const srcCy = (y0 + y1) * 0.5;
    const srcCz = (z0 + z1) * 0.5;

    const dstCx = srcCx + offset[0] / this.voxelSizeXZ;
    const dstCy = srcCy + offset[1] / this.voxelSizeY;
    const dstCz = srcCz + offset[2] / this.voxelSizeXZ;

    const scaleX = Math.max(0.2, scale[0]);
    const scaleY = Math.max(0.2, scale[1]);
    const scaleZ = Math.max(0.2, scale[2]);

    const rxRad = ((rotationDeg ? rotationDeg[0] : 0) * Math.PI) / 180;
    const ryRad = ((rotationDeg ? rotationDeg[1] : rotationYDeg) * Math.PI) / 180;
    const rzRad = ((rotationDeg ? rotationDeg[2] : 0) * Math.PI) / 180;

    const invQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(rxRad, ryRad, rzRad, 'XYZ')).invert();
    const tmpVec = new THREE.Vector3();

    const halfX = (sx * 0.5) * scaleX;
    const halfY = (sy * 0.5) * scaleY;
    const halfZ = (sz * 0.5) * scaleZ;
    const maxRadius = Math.ceil(Math.sqrt(halfX * halfX + halfY * halfY + halfZ * halfZ)) + 2;

    const dx0 = Math.max(2, Math.floor(dstCx - maxRadius));
    const dx1 = Math.min(this.nx - 3, Math.ceil(dstCx + maxRadius));
    const dy0 = Math.max(1, Math.floor(dstCy - maxRadius));
    const dy1 = Math.min(this.ny - 2, Math.ceil(dstCy + maxRadius));
    const dz0 = Math.max(2, Math.floor(dstCz - maxRadius));
    const dz1 = Math.min(this.nz - 3, Math.ceil(dstCz + maxRadius));

    for (let y = dy0; y <= dy1; y++) {
      for (let z = dz0; z <= dz1; z++) {
        for (let x = dx0; x <= dx1; x++) {
          tmpVec.set(x - dstCx, y - dstCy, z - dstCz).applyQuaternion(invQuat);
          const ix = Math.round(tmpVec.x / scaleX + sx * 0.5);
          const iy = Math.round(tmpVec.y / scaleY + sy * 0.5);
          const iz = Math.round(tmpVec.z / scaleZ + sz * 0.5);
          if (ix < 0 || ix >= sx || iy < 0 || iy >= sy || iz < 0 || iz >= sz) continue;

          const li = (iy * sz + iz) * sx + ix;
          const o = occ[li];
          if (o > 0) {
            const gi = this.idx(x, y, z);
            if (o > this.occupancy[gi] || !duplicate) {
              this.occupancy[gi] = o;
              this.material[gi] = mat[li];
              this.grassMap[gi] = grass[li];
            }
          }
        }
      }
    }

    this.markEditedBox(Math.min(x0, dx0), Math.min(z0, dz0), Math.max(x1, dx1), Math.max(z1, dz1));
    this.markBoxDirty(Math.min(x0, dx0), Math.min(z0, dz0), Math.max(x1, dx1), Math.max(z1, dz1));
    this.rebuildDirtyChunks();
  }

  deleteRegion(region) {
    this.pushUndo();
    const { x0, y0, z0, x1, y1, z1 } = region;
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const gi = this.idx(x, y, z);
          this.occupancy[gi] = 0;
          this.material[gi] = AIR_ID;
          this.grassMap[gi] = 0;
        }
      }
    }
    this.markEditedBox(x0, z0, x1, z1);
    this.markBoxDirty(x0, z0, x1, z1);
    this.rebuildDirtyChunks();
  }

  fillRegion(region, materialId) {
    this.pushUndo();
    const { x0, y0, z0, x1, y1, z1 } = region;
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const gi = this.idx(x, y, z);
          this.occupancy[gi] = 255;
          this.material[gi] = materialId;
        }
      }
    }
    this.markEditedBox(x0, z0, x1, z1);
    this.markBoxDirty(x0, z0, x1, z1);
    this.rebuildDirtyChunks();
  }
}

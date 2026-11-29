import * as THREE from 'three';
import { AIR_ID, WATER_ID, getMaterialById } from './materials.js';
import { fbm2D, ridged2D } from './noise.js';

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
  constructor(scene, solidMaterial, waterMaterial, sizeX = 128, sizeY = 40, sizeZ = 128) {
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
    this.maxUndo = 25;
    this.onGrassDirty = null;

    this.resize(sizeX, sizeY, sizeZ, false);
  }

  resize(sizeX, sizeY, sizeZ, generate = true) {
    this.disposeChunks();
    this.nx = sizeX;
    this.ny = sizeY;
    this.nz = sizeZ;
    this.total = sizeX * sizeY * sizeZ;
    this.occupancy = new Uint8Array(this.total);
    this.material = new Uint8Array(this.total);
    // grassMap: 0 = automatic (for Grass/LeafyGrass), 1 = explicitly cleared, 2..255 = custom patch length (0.1..1.5)
    this.grassMap = new Uint8Array(this.total);

    this.chunksX = Math.ceil(this.nx / CHUNK_SIZE);
    this.chunksZ = Math.ceil(this.nz / CHUNK_SIZE);

    this.originX = -(this.nx * VOXEL_SIZE) * 0.5;
    this.originZ = -(this.nz * VOXEL_SIZE) * 0.5;

    this.undoStack = [];
    this.redoStack = [];

    if (generate) {
      this.generatePreset('hills');
    }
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
      (wx - this.originX) / VOXEL_SIZE,
      wy / VOXEL_SIZE,
      (wz - this.originZ) / VOXEL_SIZE,
    ];
  }

  voxelToWorld(vx, vy, vz) {
    return [
      this.originX + vx * VOXEL_SIZE,
      vy * VOXEL_SIZE,
      this.originZ + vz * VOXEL_SIZE,
    ];
  }

  getWorldDimensions() {
    return {
      width: this.nx * VOXEL_SIZE,
      height: this.ny * VOXEL_SIZE,
      depth: this.nz * VOXEL_SIZE,
    };
  }

  // Undo / Redo snapshot of full grid (compact: ~1.5 MB for 128x40x128)
  pushUndo() {
    this.undoStack.push({
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    if (this.undoStack.length > this.maxUndo) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push({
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

  redo() {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push({
      occupancy: new Uint8Array(this.occupancy),
      material: new Uint8Array(this.material),
      grassMap: new Uint8Array(this.grassMap),
    });
    const snap = this.redoStack.pop();
    this.occupancy.set(snap.occupancy);
    this.material.set(snap.material);
    this.grassMap.set(snap.grassMap);
    this.markAllDirty();
    this.rebuildDirtyChunks();
    return true;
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
    const vx = Math.round((wx - this.originX) / VOXEL_SIZE);
    const vz = Math.round((wz - this.originZ) / VOXEL_SIZE);
    const cx = Math.max(0, Math.min(this.nx - 1, vx));
    const cz = Math.max(0, Math.min(this.nz - 1, vz));
    for (let y = this.ny - 1; y >= 0; y--) {
      const i = this.idx(cx, y, cz);
      if (this.material[i] !== WATER_ID && this.occupancy[i] >= 128) {
        const frac = (this.occupancy[i] - 128) / 127;
        return (y + 0.5 + frac * 0.5) * VOXEL_SIZE;
      }
    }
    return 0;
  }

  // World presets
  generatePreset(preset = 'hills', seed = Math.floor(Math.random() * 10000)) {
    this.occupancy.fill(0);
    this.material.fill(AIR_ID);
    this.grassMap.fill(0);

    if (preset === 'clear') {
      this.markAllDirty();
      this.rebuildDirtyChunks();
      return;
    }

    const halfX = this.nx * 0.5;
    const halfZ = this.nz * 0.5;
    const waterY = preset === 'island' ? Math.floor(this.ny * 0.24) : preset === 'hills' ? Math.floor(this.ny * 0.2) : preset === 'canyon' ? Math.floor(this.ny * 0.16) : 0;

    for (let z = 2; z < this.nz - 2; z++) {
      for (let x = 2; x < this.nx - 2; x++) {
        const nx = (x - halfX) / this.nx;
        const nz = (z - halfZ) / this.nz;
        const dist = Math.sqrt(nx * nx + nz * nz) * 2.0;

        let h = 6;
        let slopeHint = 0;

        if (preset === 'flat') {
          h = Math.floor(this.ny * 0.22);
        } else if (preset === 'hills') {
          const base = fbm2D(x * 0.024, z * 0.024, 4, seed) * 6.5;
          const ridge = ridged2D(x * 0.018, z * 0.018, 3, seed + 7) * 8.5;
          const lakeMask = Math.exp(-((nx + 0.16) * (nx + 0.16) + (nz - 0.14) * (nz - 0.14)) * 28);
          h = this.ny * 0.34 + base + ridge * 0.55 - lakeMask * 11.5;
          slopeHint = ridge;
        } else if (preset === 'mountains') {
          const ridge = ridged2D(x * 0.022, z * 0.022, 5, seed) * (this.ny * 0.58);
          const detail = fbm2D(x * 0.05, z * 0.05, 3, seed + 19) * 3.5;
          const edgeFade = Math.max(0.15, 1.0 - Math.pow(dist, 2.4) * 0.55);
          h = 4 + (ridge + detail) * edgeFade;
          slopeHint = ridge;
        } else if (preset === 'island') {
          const islandFalloff = Math.max(0, 1.0 - dist * 1.12);
          const hills = fbm2D(x * 0.032, z * 0.032, 4, seed) * 6.5;
          const peak = ridged2D(x * 0.028, z * 0.028, 3, seed + 33) * 11.0;
          h = 2 + islandFalloff * (this.ny * 0.42 + hills + peak * 0.65);
          slopeHint = peak;
        } else if (preset === 'canyon') {
          const river = Math.abs(nx + fbm2D(x * 0.02, z * 0.02, 2, seed) * 0.25);
          const cut = Math.min(1, Math.max(0, (river - 0.08) / 0.16));
          const terrace = Math.floor(cut * 4.5) / 4.5 * 0.45 + cut * 0.55;
          const mesa = fbm2D(x * 0.035, z * 0.035, 3, seed + 5) * 4.0;
          h = 4 + terrace * (this.ny * 0.48) + mesa;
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
          if (preset === 'canyon') {
            mat = y > topY - 2 ? 10 : (y % 4 < 2 ? 10 : 9); // Sandstone & Limestone layers
          } else if (preset === 'mountains') {
            if (y > this.ny * 0.56) mat = 11; // Snow
            else if (y > this.ny * 0.36 || slopeHint > 14) mat = 6; // Rock
            else if (y === topY || y === topY - 1) mat = 1; // Grass
            else mat = 3; // Ground
          } else if (preset === 'island') {
            if (y <= waterY + 1) mat = 5; // Sand
            else if (y > this.ny * 0.46) mat = 6; // Rock
            else if (y >= topY - 1) mat = 1; // Grass
            else mat = 3; // Ground
          } else if (preset === 'hills') {
            if (y <= waterY && topY <= waterY + 1) mat = 5; // Sand near shore
            else if (y > this.ny * 0.48) mat = 6; // Rock peaks
            else if (y >= topY - 1) mat = 1; // Grass
            else mat = 3; // Ground
          } else {
            mat = y >= topY - 1 ? 1 : 3;
          }

          const i = this.idx(x, y, z);
          this.occupancy[i] = occ;
          this.material[i] = mat;
        }

        // Fill Roblox water up to waterY in open air basins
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

  // Fill or clear sea-level Roblox water
  fillWaterLevel(worldY) {
    this.pushUndo();
    const vyMax = Math.max(1, Math.min(this.ny - 2, Math.round(worldY / VOXEL_SIZE)));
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

  // Sculpting brush application
  applyBrush({
    tool,
    center,
    normal,
    radius = 16,
    strength = 0.65,
    shape = 'sphere',
    materialId = 1,
    flattenY = 0,
    grassLength = 0.7,
    grassErase = false,
  }) {
    const rVox = Math.max(1, radius / VOXEL_SIZE);
    let [cx, cy, cz] = this.worldToVoxel(center.x, center.y, center.z);

    // Cave tool shifts slightly inward along -normal so it tunnels right into hillsides
    if (tool === 'cave' && normal) {
      cx -= normal.x * rVox * 0.45;
      cy -= normal.y * rVox * 0.35;
      cz -= normal.z * rVox * 0.45;
    }

    const pad = Math.ceil(rVox) + 1;
    const x0 = Math.max(1, Math.floor(cx - pad));
    const x1 = Math.min(this.nx - 2, Math.ceil(cx + pad));
    const y0 = Math.max(1, Math.floor(cy - pad));
    const y1 = Math.min(this.ny - 2, Math.ceil(cy + pad));
    const z0 = Math.max(1, Math.floor(cz - pad));
    const z1 = Math.min(this.nz - 2, Math.ceil(cz + pad));

    let smoothCopy = null;
    if (tool === 'smooth') {
      const sx = x1 - x0 + 3;
      const sy = y1 - y0 + 3;
      const sz = z1 - z0 + 3;
      smoothCopy = new Uint8Array(sx * sy * sz);
      for (let y = y0 - 1; y <= y1 + 1; y++) {
        for (let z = z0 - 1; z <= z1 + 1; z++) {
          for (let x = x0 - 1; x <= x1 + 1; x++) {
            const li = ((y - (y0 - 1)) * sz + (z - (z0 - 1))) * sx + (x - (x0 - 1));
            smoothCopy[li] = this.getSolidOcc(x, y, z);
          }
        }
      }
    }

    const sx = x1 - x0 + 3;
    const sz = z1 - z0 + 3;
    const targetVy = flattenY / VOXEL_SIZE;

    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx;
          const dy = y - cy;
          const dz = z - cz;

          let d;
          if (shape === 'cube') {
            d = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / rVox;
          } else if (shape === 'cylinder') {
            d = Math.max(Math.sqrt(dx * dx + dz * dz) / rVox, Math.abs(dy) / (rVox * 1.1));
          } else {
            d = Math.sqrt(dx * dx + dy * dy + dz * dz) / rVox;
          }
          if (d >= 1.0) continue;

          const falloff = (1.0 - d) * (1.0 - d);
          const i = this.idx(x, y, z);
          const curOcc = this.occupancy[i];
          const curMat = this.material[i];

          if (tool === 'add') {
            const delta = Math.round(falloff * strength * 120);
            if (materialId === WATER_ID) {
              if (curMat === AIR_ID || curMat === WATER_ID || curOcc < 128) {
                this.occupancy[i] = Math.min(255, curOcc + delta);
                this.material[i] = WATER_ID;
              }
            } else {
              const base = curMat === WATER_ID ? 0 : curOcc;
              const next = Math.min(255, base + delta);
              this.occupancy[i] = next;
              if (next > 0) this.material[i] = materialId;
            }
          } else if (tool === 'subtract' || tool === 'cave') {
            const mult = tool === 'cave' ? 190 : 135;
            const delta = Math.round(falloff * strength * mult);
            const next = Math.max(0, curOcc - delta);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
          } else if (tool === 'chisel') {
            // Sharp planar / angular chiseling for rocky cliffs and ledges
            const planeDist = normal
              ? (dx * normal.x + dy * normal.y + dz * normal.z)
              : dy;
            if (planeDist > -0.35 * rVox) {
              const sharp = Math.max(0, 1.0 - d * 0.85);
              const delta = Math.round(sharp * strength * 175);
              const next = Math.max(0, curOcc - delta);
              this.occupancy[i] = next;
              if (next === 0) this.material[i] = AIR_ID;
            }
          } else if (tool === 'smooth' && smoothCopy) {
            if (curMat === WATER_ID) continue;
            let sum = 0;
            for (let oy = -1; oy <= 1; oy++) {
              for (let oz = -1; oz <= 1; oz++) {
                for (let ox = -1; ox <= 1; ox++) {
                  const li = ((y + oy - (y0 - 1)) * sz + (z + oz - (z0 - 1))) * sx + (x + ox - (x0 - 1));
                  sum += smoothCopy[li];
                }
              }
            }
            const avg = sum / 27;
            const blend = falloff * strength * 0.7;
            const next = Math.round(curOcc + (avg - curOcc) * blend);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
            else if (curMat === AIR_ID) this.material[i] = materialId;
          } else if (tool === 'flatten') {
            if (curMat === WATER_ID) continue;
            const desired = y < targetVy - 0.5 ? 255 : y > targetVy + 0.5 ? 0 : Math.round((targetVy + 0.5 - y) * 255);
            const blend = falloff * strength * 0.65;
            const next = Math.round(curOcc + (desired - curOcc) * blend);
            this.occupancy[i] = next;
            if (next === 0) this.material[i] = AIR_ID;
            else if (curMat === AIR_ID) this.material[i] = materialId;
          } else if (tool === 'paint') {
            if (materialId === WATER_ID) {
              if (curOcc < 128 || curMat === WATER_ID) {
                this.occupancy[i] = Math.min(255, curOcc + Math.round(falloff * strength * 140));
                this.material[i] = WATER_ID;
              }
            } else if (curOcc > 40 && curMat !== WATER_ID) {
              this.material[i] = materialId;
            }
          } else if (tool === 'grass') {
            if (curOcc > 40 && curMat !== WATER_ID) {
              if (grassErase) {
                this.grassMap[i] = 1; // explicitly cleared
              } else {
                // Encode grassLength 0.1..1.5 into 2..255
                const norm = Math.max(0, Math.min(1, (grassLength - 0.1) / 1.4));
                this.grassMap[i] = 2 + Math.round(norm * 253);
                // Ensure surface looks grassy if painting grass patch on dirt/ground
                if (curMat === 3 || curMat === 4) this.material[i] = 1;
              }
            }
          }
        }
      }
    }

    this.markBoxDirty(x0, z0, x1, z1);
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

    const rx = Math.max(2, (size * 0.5) / VOXEL_SIZE);
    const ry = Math.max(2, (height * 0.5) / VOXEL_SIZE);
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
          px = this.originX + (x + px / count) * VOXEL_SIZE;
          py = (y + py / count) * VOXEL_SIZE;
          pz = this.originZ + (z + pz / count) * VOXEL_SIZE;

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
      sizeWorld: [sx * VOXEL_SIZE, sy * VOXEL_SIZE, sz * VOXEL_SIZE],
      occ, mat, grass,
      previewGeometry: geom,
    };
  }

  // Commit a transformed region snapshot back into the voxel grid (Move or Duplicate)
  commitRegion(region, {
    offset = [0, 0, 0],
    scale = [1, 1, 1],
    rotationYDeg = 0,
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

    const dstCx = srcCx + offset[0] / VOXEL_SIZE;
    const dstCy = srcCy + offset[1] / VOXEL_SIZE;
    const dstCz = srcCz + offset[2] / VOXEL_SIZE;

    const scaleX = Math.max(0.2, scale[0]);
    const scaleY = Math.max(0.2, scale[1]);
    const scaleZ = Math.max(0.2, scale[2]);
    const rad = (rotationYDeg * Math.PI) / 180;
    const cosR = Math.cos(-rad);
    const sinR = Math.sin(-rad);

    const halfX = (sx * 0.5) * scaleX;
    const halfY = (sy * 0.5) * scaleY;
    const halfZ = (sz * 0.5) * scaleZ;
    const boundXZ = Math.ceil(Math.hypot(halfX, halfZ)) + 2;
    const boundY = Math.ceil(halfY) + 2;

    const dx0 = Math.max(2, Math.floor(dstCx - boundXZ));
    const dx1 = Math.min(this.nx - 3, Math.ceil(dstCx + boundXZ));
    const dy0 = Math.max(1, Math.floor(dstCy - boundY));
    const dy1 = Math.min(this.ny - 2, Math.ceil(dstCy + boundY));
    const dz0 = Math.max(2, Math.floor(dstCz - boundXZ));
    const dz1 = Math.min(this.nz - 3, Math.ceil(dstCz + boundXZ));

    for (let y = dy0; y <= dy1; y++) {
      const ly = (y - dstCy) / scaleY + sy * 0.5;
      const iy = Math.round(ly);
      if (iy < 0 || iy >= sy) continue;

      for (let z = dz0; z <= dz1; z++) {
        for (let x = dx0; x <= dx1; x++) {
          const rx = x - dstCx;
          const rz = z - dstCz;
          const ux = (rx * cosR - rz * sinR) / scaleX + sx * 0.5;
          const uz = (rx * sinR + rz * cosR) / scaleZ + sz * 0.5;
          const ix = Math.round(ux);
          const iz = Math.round(uz);
          if (ix < 0 || ix >= sx || iz < 0 || iz >= sz) continue;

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
    this.markBoxDirty(x0, z0, x1, z1);
    this.rebuildDirtyChunks();
  }
}

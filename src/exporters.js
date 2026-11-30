import { AIR_ID, WATER_ID, ROBLOX_MATERIALS, getMaterialById } from './materials.js';
import { VOXEL_SIZE } from './voxelTerrain.js';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 1. Export Roblox Heightmap PNG (1 px = 4 studs, up to 2560x2560 px for 10,240-stud worlds, smooth bilinear upscaling)
export function exportHeightmapPNG(terrain, filename = 'roblox_heightmap.png') {
  const { nx, ny, nz } = terrain;
  const dims = terrain.getWorldDimensions();
  const outW = Math.min(2560, Math.max(nx, Math.round(dims.width / VOXEL_SIZE)));
  const outH = Math.min(2560, Math.max(nz, Math.round(dims.depth / VOXEL_SIZE)));

  // First extract raw float heightfield [nx x nz]
  const rawH = new Float32Array(nx * nz);
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      let heightVoxels = 0;
      for (let y = ny - 1; y >= 0; y--) {
        const i = terrain.idx(x, y, z);
        const occ = terrain.occupancy[i];
        const mat = terrain.material[i];
        if (occ >= 128 && mat !== AIR_ID) {
          heightVoxels = y + (occ / 255);
          break;
        }
      }
      rawH[z * nx + x] = heightVoxels / ny;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(outW, outH);
  const data = img.data;

  for (let pz = 0; pz < outH; pz++) {
    const fz = (pz / Math.max(1, outH - 1)) * (nz - 1);
    const z0 = Math.floor(fz);
    const z1 = Math.min(nz - 1, z0 + 1);
    const tz = fz - z0;
    for (let px = 0; px < outW; px++) {
      const fx = (px / Math.max(1, outW - 1)) * (nx - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(nx - 1, x0 + 1);
      const tx = fx - x0;

      const h00 = rawH[z0 * nx + x0];
      const h10 = rawH[z0 * nx + x1];
      const h01 = rawH[z1 * nx + x0];
      const h11 = rawH[z1 * nx + x1];
      const h = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;

      const val = Math.max(0, Math.min(255, Math.round(h * 255)));
      const p = (pz * outW + px) * 4;
      data[p] = val;
      data[p + 1] = val;
      data[p + 2] = val;
      data[p + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, filename);
      resolve();
    }, 'image/png');
  });
}

// 2. Export Roblox Colormap PNG (hard-edged nearest-neighbor exact official Roblox RGB material keys)
export function exportColormapPNG(terrain, filename = 'roblox_colormap.png') {
  const { nx, ny, nz } = terrain;
  const dims = terrain.getWorldDimensions();
  const outW = Math.min(2560, Math.max(nx, Math.round(dims.width / VOXEL_SIZE)));
  const outH = Math.min(2560, Math.max(nz, Math.round(dims.depth / VOXEL_SIZE)));

  const topMats = new Uint8Array(nx * nz);
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      for (let y = ny - 1; y >= 0; y--) {
        const i = terrain.idx(x, y, z);
        if (terrain.occupancy[i] >= 128 && terrain.material[i] !== AIR_ID) {
          topMats[z * nx + x] = terrain.material[i];
          break;
        }
      }
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const img = ctx.createImageData(outW, outH);
  const data = img.data;

  for (let pz = 0; pz < outH; pz++) {
    const vz = Math.min(nz - 1, Math.round((pz / Math.max(1, outH - 1)) * (nz - 1)));
    for (let px = 0; px < outW; px++) {
      const vx = Math.min(nx - 1, Math.round((px / Math.max(1, outW - 1)) * (nx - 1)));
      const matId = topMats[vz * nx + vx];
      const rgb = matId === AIR_ID ? [255, 255, 255] : getMaterialById(matId).rgb;
      const p = (pz * outW + px) * 4;
      data[p] = rgb[0];
      data[p + 1] = rgb[1];
      data[p + 2] = rgb[2];
      data[p + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, filename);
      resolve();
    }, 'image/png');
  });
}

// 3. Export 3D OBJ + MTL (for Roblox Studio Import 3D / Insert File, preserves caves and custom shapes)
export function exportOBJAndMTL(terrain, { includeWater = true, baseName = 'roblox_terrain' } = {}) {
  const mtlLines = ['# Roblox Terrain Creator MTL'];
  for (const m of ROBLOX_MATERIALS) {
    const r = (m.rgb[0] / 255).toFixed(4);
    const g = (m.rgb[1] / 255).toFixed(4);
    const b = (m.rgb[2] / 255).toFixed(4);
    mtlLines.push(`newmtl ${m.name}`);
    mtlLines.push(`Kd ${r} ${g} ${b}`);
    mtlLines.push(`Ks 0.08 0.08 0.08`);
    mtlLines.push(`Ns 24.0`);
    if (m.isWater) mtlLines.push(`d 0.72`);
    mtlLines.push('');
  }

  const objChunks = [
    `# Roblox Terrain Creator OBJ (1 unit = 1 Roblox stud)`,
    `mtllib ${baseName}.mtl`,
    `o RobloxTerrain`,
  ];

  // Bucket triangles by material name so Roblox Studio Import 3D preserves material groups
  const matTris = new Map();
  const vertices = [];
  const normals = [];
  let vOffset = 1;

  for (const chunk of terrain.chunks.values()) {
    const meshes = [];
    if (chunk.solidMesh) meshes.push({ mesh: chunk.solidMesh, isWater: false });
    if (includeWater && chunk.waterMesh) meshes.push({ mesh: chunk.waterMesh, isWater: true });

    for (const { mesh, isWater } of meshes) {
      const geom = mesh.geometry;
      const pos = geom.getAttribute('position');
      const norm = geom.getAttribute('normal');
      const matIds = geom.getAttribute('aMatIds');
      if (!pos) continue;

      const count = pos.count;
      for (let i = 0; i < count; i += 3) {
        for (let k = 0; k < 3; k++) {
          const idx = i + k;
          vertices.push(`v ${pos.getX(idx).toFixed(3)} ${pos.getY(idx).toFixed(3)} ${pos.getZ(idx).toFixed(3)}`);
          normals.push(`vn ${norm.getX(idx).toFixed(3)} ${norm.getY(idx).toFixed(3)} ${norm.getZ(idx).toFixed(3)}`);
        }

        let matName = 'Water';
        if (!isWater && matIds) {
          const id = Math.round(matIds.getX(i)) + 1;
          matName = getMaterialById(id).name;
        }
        if (!matTris.has(matName)) matTris.set(matName, []);
        const a = vOffset;
        const b = vOffset + 1;
        const c = vOffset + 2;
        matTris.get(matName).push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
        vOffset += 3;
      }
    }
  }

  objChunks.push(vertices.join('\n'));
  objChunks.push(normals.join('\n'));

  for (const [matName, faces] of matTris.entries()) {
    objChunks.push(`g ${matName}`);
    objChunks.push(`usemtl ${matName}`);
    objChunks.push(faces.join('\n'));
  }

  downloadBlob(new Blob([objChunks.join('\n')], { type: 'text/plain' }), `${baseName}.obj`);
  downloadBlob(new Blob([mtlLines.join('\n')], { type: 'text/plain' }), `${baseName}.mtl`);
}

// 4. Export Roblox Studio Luau Voxel Script (WriteVoxels + GrassLength + Decoration + GlobalWind)
export function exportRobloxLuauScript(terrain, envState, filename = 'import_roblox_terrain.lua') {
  const { nx, ny, nz, occupancy, material } = terrain;
  const dims = terrain.getWorldDimensions();

  // Compact RLE over (x, y, z) in Roblox WriteVoxels order: [x][y][z]
  // Each run: [count, matId, occByte]
  const runs = [];
  let curMat = -1;
  let curOcc = -1;
  let curCount = 0;

  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      for (let z = 0; z < nz; z++) {
        const i = terrain.idx(x, y, z);
        const m = material[i];
        const o = occupancy[i];
        // Quantize occupancy to 16 steps for compact script size
        const oq = m === AIR_ID ? 0 : Math.round(o / 16) * 16;
        if (m === curMat && oq === curOcc && curCount < 65000) {
          curCount++;
        } else {
          if (curCount > 0) runs.push(`${curCount},${curMat},${curOcc}`);
          curMat = m;
          curOcc = oq;
          curCount = 1;
        }
      }
    }
  }
  if (curCount > 0) runs.push(`${curCount},${curMat},${curOcc}`);

  const matTable = ROBLOX_MATERIALS.map((m) => `  [${m.id}] = Enum.Material.${m.name},`).join('\n');
  const windRad = (envState.windAngleDeg * Math.PI) / 180;
  const wx = (Math.cos(windRad) * envState.windSpeed).toFixed(2);
  const wz = (Math.sin(windRad) * envState.windSpeed).toFixed(2);

  const lines = [
    `-- Roblox Terrain Creator Voxel Importer`,
    `-- Paste into Roblox Studio Command Bar (View > Command Bar) to import 1:1 voxel terrain`,
    `-- Includes 3D caves, overhangs, water, GrassLength, Decoration, and GlobalWind`,
    `local terrain = workspace.Terrain`,
    `local NX, NY, NZ = ${nx}, ${ny}, ${nz}`,
    `local MAT_MAP = {`,
    `  [0] = Enum.Material.Air,`,
    matTable,
    `}`,
    `local runs = {`,
    runs.join(','),
    `}`,
    `local mats = table.create(NX)`,
    `local occs = table.create(NX)`,
    `for x = 1, NX do`,
    `  mats[x] = table.create(NY)`,
    `  occs[x] = table.create(NY)`,
    `  for y = 1, NY do`,
    `    mats[x][y] = table.create(NZ, Enum.Material.Air)`,
    `    occs[x][y] = table.create(NZ, 0)`,
    `  end`,
    `end`,
    `local idx = 1`,
    `local runLeft, runMat, runOcc = 0, Enum.Material.Air, 0`,
    `for x = 1, NX do`,
    `  for y = 1, NY do`,
    `    for z = 1, NZ do`,
    `      if runLeft == 0 then`,
    `        runLeft = runs[idx]`,
    `        runMat = MAT_MAP[runs[idx + 1]] or Enum.Material.Air`,
    `        runOcc = math.clamp((runs[idx + 2] or 0) / 255, 0, 1)`,
    `        idx += 3`,
    `      end`,
    `      mats[x][y][z] = runMat`,
    `      occs[x][y][z] = runOcc`,
    `      runLeft -= 1`,
    `    end`,
    `  end`,
    `end`,
    `local minV = Vector3.new(${(-dims.width / 2).toFixed(1)}, 0, ${(-dims.depth / 2).toFixed(1)})`,
    `local maxV = Vector3.new(${(dims.width / 2).toFixed(1)}, ${dims.height.toFixed(1)}, ${(dims.depth / 2).toFixed(1)})`,
    `local region = Region3.new(minV, maxV):ExpandToGrid(${VOXEL_SIZE})`,
    `terrain:Clear()`,
    `terrain:WriteVoxels(region, ${VOXEL_SIZE}, mats, occs)`,
    `terrain.Decoration = ${envState.grassEnabled ? 'true' : 'false'}`,
    `terrain.GrassLength = ${envState.grassLength.toFixed(2)}`,
    `workspace.GlobalWind = Vector3.new(${wx}, 0, ${wz})`,
    `print("Imported Roblox Terrain (" .. NX .. "x" .. NY .. "x" .. NZ .. " voxels)")`,
  ];

  downloadBlob(new Blob([lines.join('\n')], { type: 'text/plain' }), filename);
}

// 5. Export ONLY a selected 3D region as standalone OBJ + MTL mesh
export function exportRegionOBJ(region, baseName = 'roblox_selection_mesh') {
  if (!region || !region.previewGeometry) return;
  const geom = region.previewGeometry;
  const pos = geom.getAttribute('position');
  const norm = geom.getAttribute('normal');
  const matIds = geom.getAttribute('aMatIds');
  if (!pos) return;

  const mtlLines = ['# Roblox Terrain Selection Mesh MTL'];
  for (const m of ROBLOX_MATERIALS) {
    mtlLines.push(`newmtl ${m.name}`);
    mtlLines.push(`Kd ${(m.rgb[0] / 255).toFixed(4)} ${(m.rgb[1] / 255).toFixed(4)} ${(m.rgb[2] / 255).toFixed(4)}`);
    mtlLines.push(`Ks 0.08 0.08 0.08`);
    mtlLines.push(`Ns 24.0`);
    mtlLines.push('');
  }

  const vertices = [];
  const normals = [];
  const matTris = new Map();
  let vOffset = 1;

  for (let i = 0; i < pos.count; i += 3) {
    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      vertices.push(`v ${pos.getX(idx).toFixed(3)} ${pos.getY(idx).toFixed(3)} ${pos.getZ(idx).toFixed(3)}`);
      normals.push(`vn ${norm.getX(idx).toFixed(3)} ${norm.getY(idx).toFixed(3)} ${norm.getZ(idx).toFixed(3)}`);
    }
    const id = matIds ? Math.round(matIds.getX(i)) + 1 : 1;
    const matName = getMaterialById(id).name;
    if (!matTris.has(matName)) matTris.set(matName, []);
    matTris.get(matName).push(`f ${vOffset}//${vOffset} ${vOffset + 1}//${vOffset + 1} ${vOffset + 2}//${vOffset + 2}`);
    vOffset += 3;
  }

  const objParts = [
    `# Roblox Terrain Selection Mesh OBJ (1 unit = 1 stud)`,
    `mtllib ${baseName}.mtl`,
    `o SelectionMesh`,
    vertices.join('\n'),
    normals.join('\n'),
  ];
  for (const [matName, faces] of matTris.entries()) {
    objParts.push(`g ${matName}`);
    objParts.push(`usemtl ${matName}`);
    objParts.push(faces.join('\n'));
  }

  downloadBlob(new Blob([objParts.join('\n')], { type: 'text/plain' }), `${baseName}.obj`);
  downloadBlob(new Blob([mtlLines.join('\n')], { type: 'text/plain' }), `${baseName}.mtl`);
}

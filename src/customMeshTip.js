import * as THREE from 'three';

// Parses an imported .obj file into a normalized 3D solid voxel mask for use as a Custom Mesh brush tip
export function parseObjToBrushTip(objText, filename = 'Custom Mesh', gridRes = 24) {
  const rawVerts = [];
  const tris = [];

  const lines = objText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('v ')) {
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 4) {
        rawVerts.push([parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]);
      }
    } else if (trimmed.startsWith('f ')) {
      const parts = trimmed.split(/\s+/).slice(1);
      const idxs = parts.map((p) => {
        const idx = parseInt(p.split('/')[0], 10);
        return idx < 0 ? rawVerts.length + idx : idx - 1;
      });
      for (let i = 1; i + 1 < idxs.length; i++) {
        if (rawVerts[idxs[0]] && rawVerts[idxs[i]] && rawVerts[idxs[i + 1]]) {
          tris.push([rawVerts[idxs[0]], rawVerts[idxs[i]], rawVerts[idxs[i + 1]]]);
        }
      }
    }
  }

  if (tris.length === 0) {
    throw new Error('OBJ file contains no valid triangles');
  }

  // Compute bounding box and normalize to [-1, 1] cube
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of rawVerts) {
    if (v[0] < minX) minX = v[0];
    if (v[1] < minY) minY = v[1];
    if (v[2] < minZ) minZ = v[2];
    if (v[0] > maxX) maxX = v[0];
    if (v[1] > maxY) maxY = v[1];
    if (v[2] > maxZ) maxZ = v[2];
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const halfExtent = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.0001) * 0.5;

  const normTris = tris.map((t) =>
    t.map((v) => [(v[0] - cx) / halfExtent, (v[1] - cy) / halfExtent, (v[2] - cz) / halfExtent])
  );

  // Build Three.js preview geometry (unit radius ~1)
  const positions = new Float32Array(normTris.length * 9);
  let p = 0;
  for (const t of normTris) {
    for (let k = 0; k < 3; k++) {
      positions[p++] = t[k][0];
      positions[p++] = t[k][1];
      positions[p++] = t[k][2];
    }
  }
  const previewGeometry = new THREE.BufferGeometry();
  previewGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  previewGeometry.computeVertexNormals();

  // Voxelize into a 3D occupancy mask [gridRes x gridRes x gridRes] via +X ray parity + surface shell
  const mask = new Uint8Array(gridRes * gridRes * gridRes);

  const rayHitsX = (oy, oz) => {
    const xs = [];
    for (let i = 0; i < normTris.length; i++) {
      const a = normTris[i][0];
      const b = normTris[i][1];
      const c = normTris[i][2];
      // 2D point-in-triangle in YZ plane
      const minTy = Math.min(a[1], b[1], c[1]);
      const maxTy = Math.max(a[1], b[1], c[1]);
      if (oy < minTy || oy > maxTy) continue;
      const minTz = Math.min(a[2], b[2], c[2]);
      const maxTz = Math.max(a[2], b[2], c[2]);
      if (oz < minTz || oz > maxTz) continue;

      const v0y = b[1] - a[1], v0z = b[2] - a[2];
      const v1y = c[1] - a[1], v1z = c[2] - a[2];
      const v2y = oy - a[1], v2z = oz - a[2];
      const denom = v0y * v1z - v1y * v0z;
      if (Math.abs(denom) < 1e-8) continue;
      const u = (v2y * v1z - v1y * v2z) / denom;
      const v = (v0y * v2z - v2y * v0z) / denom;
      if (u >= 0 && v >= 0 && u + v <= 1) {
        const hitX = a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]);
        xs.push(hitX);
      }
    }
    xs.sort((m, n) => m - n);
    return xs;
  };

  for (let iz = 0; iz < gridRes; iz++) {
    const oz = ((iz + 0.5) / gridRes) * 2 - 1;
    for (let iy = 0; iy < gridRes; iy++) {
      const oy = ((iy + 0.5) / gridRes) * 2 - 1;
      const hits = rayHitsX(oy, oz);
      if (hits.length < 2) continue;
      for (let ix = 0; ix < gridRes; ix++) {
        const ox = ((ix + 0.5) / gridRes) * 2 - 1;
        let inside = false;
        for (let h = 0; h < hits.length; h++) {
          if (hits[h] > ox) break;
          inside = !inside;
        }
        if (inside) {
          mask[(iy * gridRes + iz) * gridRes + ix] = 255;
        }
      }
    }
  }

  // Fallback for open/thin meshes: also rasterize triangle vertices/centers into mask
  for (const t of normTris) {
    const pts = [
      t[0], t[1], t[2],
      [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3, (t[0][2] + t[1][2] + t[2][2]) / 3],
    ];
    for (const pt of pts) {
      const ix = Math.max(0, Math.min(gridRes - 1, Math.floor(((pt[0] + 1) * 0.5) * gridRes)));
      const iy = Math.max(0, Math.min(gridRes - 1, Math.floor(((pt[1] + 1) * 0.5) * gridRes)));
      const iz = Math.max(0, Math.min(gridRes - 1, Math.floor(((pt[2] + 1) * 0.5) * gridRes)));
      mask[(iy * gridRes + iz) * gridRes + ix] = 255;
    }
  }

  return {
    name: filename.replace(/\.obj$/i, ''),
    res: gridRes,
    mask,
    previewGeometry,
  };
}

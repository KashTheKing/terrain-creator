// Fast particle-based hydraulic erosion + thermal talus relaxation for World Creator style gullies and ridges

export function runHydraulicErosion(heightmap, nx, nz, {
  droplets = 32000,
  maxSteps = 42,
  inertia = 0.25,
  sedimentCapacityFactor = 4.0,
  minSedimentCapacity = 0.01,
  erodeSpeed = 0.32,
  depositSpeed = 0.28,
  evaporateSpeed = 0.02,
  gravity = 4.0,
  seed = 1337,
} = {}) {
  const flowMap = new Float32Array(nx * nz);
  let rng = seed | 0;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) | 0;
    return ((rng >>> 0) / 4294967296);
  };

  const sampleHeightAndGrad = (px, pz) => {
    const x0 = Math.floor(px);
    const z0 = Math.floor(pz);
    const u = px - x0;
    const v = pz - z0;
    const i00 = z0 * nx + x0;
    const h00 = heightmap[i00];
    const h10 = heightmap[i00 + 1];
    const h01 = heightmap[i00 + nx];
    const h11 = heightmap[i00 + nx + 1];

    const gx = (h10 - h00) * (1 - v) + (h11 - h01) * v;
    const gz = (h01 - h00) * (1 - u) + (h11 - h10) * u;
    const h = h00 * (1 - u) * (1 - v) + h10 * u * (1 - v) + h01 * (1 - u) * v + h11 * u * v;
    return [h, gx, gz];
  };

  for (let d = 0; d < droplets; d++) {
    let px = 3 + rand() * (nx - 7);
    let pz = 3 + rand() * (nz - 7);
    let dirX = 0;
    let dirZ = 0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < maxSteps; step++) {
      const ix = Math.floor(px);
      const iz = Math.floor(pz);
      if (ix < 2 || ix >= nx - 3 || iz < 2 || iz >= nz - 3) break;

      const u = px - ix;
      const v = pz - iz;
      const cellIdx = iz * nx + ix;
      flowMap[cellIdx] += water * 0.12;

      const [hOld, gx, gz] = sampleHeightAndGrad(px, pz);
      dirX = dirX * inertia - gx * (1 - inertia);
      dirZ = dirZ * inertia - gz * (1 - inertia);
      const len = Math.hypot(dirX, dirZ);
      if (len < 1e-5) {
        const ang = rand() * Math.PI * 2;
        dirX = Math.cos(ang);
        dirZ = Math.sin(ang);
      } else {
        dirX /= len;
        dirZ /= len;
      }

      const npx = px + dirX;
      const npz = pz + dirZ;
      if (npx < 2 || npx >= nx - 3 || npz < 2 || npz >= nz - 3) break;

      const [hNew] = sampleHeightAndGrad(npx, npz);
      const deltaH = hNew - hOld;
      const capacity = Math.max(-deltaH * speed * water * sedimentCapacityFactor, minSedimentCapacity);

      if (sediment > capacity || deltaH > 0) {
        const deposit = deltaH > 0
          ? Math.min(deltaH, sediment)
          : (sediment - capacity) * depositSpeed;
        sediment -= deposit;
        heightmap[cellIdx] += deposit * (1 - u) * (1 - v);
        heightmap[cellIdx + 1] += deposit * u * (1 - v);
        heightmap[cellIdx + nx] += deposit * (1 - u) * v;
        heightmap[cellIdx + nx + 1] += deposit * u * v;
      } else {
        const erode = Math.min((capacity - sediment) * erodeSpeed, -deltaH);
        // Distribute erosion softly over a 3x3 cross kernel to avoid jagged spikes
        const wCenter = erode * 0.52;
        const wSide = erode * 0.12;
        heightmap[cellIdx] -= wCenter;
        heightmap[cellIdx - 1] -= wSide;
        heightmap[cellIdx + 1] -= wSide;
        heightmap[cellIdx - nx] -= wSide;
        heightmap[cellIdx + nx] -= wSide;
        sediment += erode;
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed - deltaH * gravity));
      water *= (1 - evaporateSpeed);
      px = npx;
      pz = npz;
    }
  }

  // Light thermal talus pass for crisp cliff bases and smooth scree fans
  const tmp = new Float32Array(heightmap);
  const talus = 1.45;
  for (let pass = 0; pass < 2; pass++) {
    for (let z = 2; z < nz - 2; z++) {
      for (let x = 2; x < nx - 2; x++) {
        const i = z * nx + x;
        const h = tmp[i];
        let maxDiff = 0;
        let maxIdx = -1;
        const neighbors = [i - 1, i + 1, i - nx, i + nx];
        for (let k = 0; k < 4; k++) {
          const diff = h - tmp[neighbors[k]];
          if (diff > maxDiff) {
            maxDiff = diff;
            maxIdx = neighbors[k];
          }
        }
        if (maxDiff > talus && maxIdx >= 0) {
          const transfer = (maxDiff - talus) * 0.25;
          heightmap[i] -= transfer;
          heightmap[maxIdx] += transfer;
        }
      }
    }
    tmp.set(heightmap);
  }

  // Compute slope & curvature maps for realistic snow crevices & cliff rock placement
  const slopeMap = new Float32Array(nx * nz);
  const curvatureMap = new Float32Array(nx * nz);
  for (let z = 1; z < nz - 1; z++) {
    for (let x = 1; x < nx - 1; x++) {
      const i = z * nx + x;
      const hL = heightmap[i - 1];
      const hR = heightmap[i + 1];
      const hD = heightmap[i - nx];
      const hU = heightmap[i + nx];
      slopeMap[i] = Math.hypot(hR - hL, hU - hD) * 0.5;
      // Positive curvature = concave gully/crevice (collects snow & sediment)
      curvatureMap[i] = (hL + hR + hD + hU) * 0.25 - heightmap[i];
    }
  }

  return { flowMap, slopeMap, curvatureMap };
}

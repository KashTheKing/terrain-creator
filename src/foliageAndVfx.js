import * as THREE from 'three';

// GPU-instanced Three.js forest trees, ferns, boulders, drifting alpine clouds, and volcanic smoke/embers
export class IslandEnvironmentSystem {
  constructor(scene) {
    this.scene = scene;
    this.foliageEnabled = true;
    this.vfxEnabled = true;

    this.root = new THREE.Group();
    this.root.name = 'IslandEnvironment';
    this.scene.add(this.root);

    this.foliageGroup = new THREE.Group();
    this.root.add(this.foliageGroup);

    this.vfxGroup = new THREE.Group();
    this.root.add(this.vfxGroup);

    this.maxTrees = 2600;
    this.maxFerns = 3500;
    this.maxBoulders = 900;

    this.initFoliageMeshes();
    this.initVfxMeshes();

    this.lavaLight = new THREE.PointLight('#ff6a1a', 0, 260, 1.4);
    this.vfxGroup.add(this.lavaLight);

    this.volcanoCenters = [];
    this.cloudData = [];
    this.smokeData = [];
    this.emberData = [];
  }

  initFoliageMeshes() {
    // 1. Tree Trunks
    const trunkGeom = new THREE.CylinderGeometry(0.45, 0.85, 9.5, 6);
    trunkGeom.translate(0, 4.75, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#4d3826', roughness: 0.92, metalness: 0.02 });
    this.trunkMesh = new THREE.InstancedMesh(trunkGeom, trunkMat, this.maxTrees);
    this.trunkMesh.castShadow = true;
    this.trunkMesh.receiveShadow = true;
    this.trunkMesh.frustumCulled = false;
    this.trunkMesh.count = 0;
    this.foliageGroup.add(this.trunkMesh);

    // 2. Layered Pine/Forest Canopy (3 stacked cones merged into one crisp low-poly geometry)
    const canopyGeom = this.createLayeredTreeCanopy();
    const canopyMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0.02 });
    this.canopyMesh = new THREE.InstancedMesh(canopyGeom, canopyMat, this.maxTrees);
    this.canopyMesh.castShadow = true;
    this.canopyMesh.receiveShadow = true;
    this.canopyMesh.frustumCulled = false;
    this.canopyMesh.count = 0;
    this.foliageGroup.add(this.canopyMesh);

    // 3. Multi-Frond 3D Ferns (forest undergrowth)
    const fernGeom = this.createFernGeometry();
    const fernMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.78, side: THREE.DoubleSide });
    this.fernMesh = new THREE.InstancedMesh(fernGeom, fernMat, this.maxFerns);
    this.fernMesh.receiveShadow = true;
    this.fernMesh.frustumCulled = false;
    this.fernMesh.count = 0;
    this.foliageGroup.add(this.fernMesh);

    // 4. Angular Talus & Mossy Boulders
    const boulderGeom = new THREE.DodecahedronGeometry(2.2, 0);
    const boulderMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.88, metalness: 0.05 });
    this.boulderMesh = new THREE.InstancedMesh(boulderGeom, boulderMat, this.maxBoulders);
    this.boulderMesh.castShadow = true;
    this.boulderMesh.receiveShadow = true;
    this.boulderMesh.frustumCulled = false;
    this.boulderMesh.count = 0;
    this.foliageGroup.add(this.boulderMesh);
  }

  createLayeredTreeCanopy() {
    const tiers = [
      { r: 4.8, h: 7.2, y: 7.5 },
      { r: 3.8, h: 6.4, y: 11.4 },
      { r: 2.6, h: 5.2, y: 15.0 },
    ];
    const parts = [];
    for (const t of tiers) {
      const g = new THREE.ConeGeometry(t.r, t.h, 7);
      g.translate(0, t.y, 0);
      parts.push(g.toNonIndexed());
      g.dispose();
    }
    const totalVerts = parts.reduce((acc, g) => acc + g.getAttribute('position').count, 0);
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    let offset = 0;
    for (const g of parts) {
      pos.set(g.getAttribute('position').array, offset);
      norm.set(g.getAttribute('normal').array, offset);
      offset += g.getAttribute('position').array.length;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    return merged;
  }

  createFernGeometry() {
    const positions = [];
    const fronds = 5;
    for (let f = 0; f < fronds; f++) {
      const ang = (f / fronds) * Math.PI * 2 + 0.2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const px = -sa;
      const pz = ca;
      const len = 3.2;
      const w = 0.75;
      const archY = 1.65;

      // 2-segment arched fern frond
      const mX = ca * (len * 0.55), mY = archY, mZ = sa * (len * 0.55);
      const tX = ca * len, tY = archY * 0.55, tZ = sa * len;

      positions.push(
        -px * w * 0.4, 0.1, -pz * w * 0.4,
        px * w * 0.4, 0.1, pz * w * 0.4,
        mX + px * w, mY, mZ + pz * w,

        -px * w * 0.4, 0.1, -pz * w * 0.4,
        mX + px * w, mY, mZ + pz * w,
        mX - px * w, mY, mZ - pz * w,

        mX - px * w, mY, mZ - pz * w,
        mX + px * w, mY, mZ + pz * w,
        tX, tY, tZ
      );
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.computeVertexNormals();
    return geom;
  }

  initVfxMeshes() {
    // Soft alpine clouds
    const cloudGeom = new THREE.IcosahedronGeometry(14, 1);
    cloudGeom.scale(1.8, 0.48, 1.3);
    const cloudMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 1.0,
      metalness: 0.0,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.cloudMesh = new THREE.InstancedMesh(cloudGeom, cloudMat, 48);
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.count = 0;
    this.vfxGroup.add(this.cloudMesh);

    // Volcanic smoke puffs
    const smokeGeom = new THREE.IcosahedronGeometry(8, 1);
    const smokeMat = new THREE.MeshStandardMaterial({
      color: '#342c2a',
      emissive: '#381508',
      roughness: 1.0,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });
    this.smokeMesh = new THREE.InstancedMesh(smokeGeom, smokeMat, 36);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.count = 0;
    this.vfxGroup.add(this.smokeMesh);

    // Rising glowing embers
    const emberGeom = new THREE.OctahedronGeometry(0.65, 0);
    const emberMat = new THREE.MeshBasicMaterial({ color: '#ffae33' });
    this.emberMesh = new THREE.InstancedMesh(emberGeom, emberMat, 70);
    this.emberMesh.frustumCulled = false;
    this.emberMesh.count = 0;
    this.vfxGroup.add(this.emberMesh);
  }

  setFoliageEnabled(enabled) {
    this.foliageEnabled = enabled;
    this.foliageGroup.visible = enabled;
  }

  setVfxEnabled(enabled) {
    this.vfxEnabled = enabled;
    this.vfxGroup.visible = enabled;
  }

  // Scatter trees, ferns, boulders, alpine clouds, and volcanic smoke/embers from live voxel terrain
  rebuildFromTerrain(terrain) {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    let treeCount = 0;
    let fernCount = 0;
    let boulderCount = 0;
    let lavaSumX = 0, lavaSumY = 0, lavaSumZ = 0, lavaHits = 0;
    let maxPeakY = 0, peakX = 0, peakZ = 0;

    const { nx, ny, nz } = terrain;
    const dims = terrain.getWorldDimensions();
    const worldScale = Math.max(1, dims.width / 1024);
    const treeScaleMult = Math.min(4.5, Math.pow(worldScale, 0.55));
    const vfxScaleMult = Math.min(8.0, Math.pow(worldScale, 0.85));
    const stride = nx >= 220 ? 3 : 2;

    const hash = (x, z, salt) => {
      const v = Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453;
      return v - Math.floor(v);
    };

    for (let z = 4; z < nz - 4; z += stride) {
      for (let x = 4; x < nx - 4; x += stride) {
        let topY = -1;
        let topMat = 0;
        for (let y = ny - 2; y >= 1; y--) {
          const i = terrain.idx(x, y, z);
          if (terrain.occupancy[i] >= 128) {
            topY = y;
            topMat = terrain.material[i];
            break;
          }
        }
        if (topY < 2 || topMat === 22 || topMat === 0) continue; // Skip air & water

        const [wx, wy, wz] = terrain.voxelToWorld(x, topY + 0.5, z);

        // Track highest peak for alpine cloud ring
        if (wy > maxPeakY && topMat === 11) {
          maxPeakY = wy;
          peakX = wx;
          peakZ = wz;
        }

        // Track volcanic lava center for smoke + glow
        if (topMat === 15) {
          lavaSumX += wx;
          lavaSumY += wy;
          lavaSumZ += wz;
          lavaHits++;
        }

        // Approximate local slope
        const stepS = Math.max(4, terrain.voxelSizeXZ);
        const hL = terrain.getSurfaceHeightAt(wx - stepS, wz);
        const hR = terrain.getSurfaceHeightAt(wx + stepS, wz);
        const hD = terrain.getSurfaceHeightAt(wx, wz - stepS);
        const hU = terrain.getSurfaceHeightAt(wx, wz + stepS);
        const slope = Math.hypot(hR - hL, hU - hD) / (stepS * 2.0);

        const r1 = hash(x, z, 1);
        const r2 = hash(x, z, 2);
        const r3 = hash(x, z, 3);

        // Forest trees & ferns on Grass (1) and LeafyGrass (2)
        if ((topMat === 1 || topMat === 2) && slope < 0.72) {
          if (treeCount < this.maxTrees && r1 > (topMat === 2 ? 0.54 : 0.72)) {
            const jx = (r2 - 0.5) * stepS * 1.5;
            const jz = (r3 - 0.5) * stepS * 1.5;
            const ty = terrain.getSurfaceHeightAt(wx + jx, wz + jz) - 0.4 * treeScaleMult;
            const sc = (0.75 + r2 * 0.95) * treeScaleMult;
            dummy.position.set(wx + jx, ty, wz + jz);
            dummy.rotation.set((r1 - 0.5) * 0.06, r3 * Math.PI * 2, (r2 - 0.5) * 0.06);
            dummy.scale.set(sc * (0.9 + r1 * 0.25), sc, sc * (0.9 + r3 * 0.25));
            dummy.updateMatrix();
            this.trunkMesh.setMatrixAt(treeCount, dummy.matrix);
            this.canopyMesh.setMatrixAt(treeCount, dummy.matrix);

            // Lush varied forest greens
            color.setHSL(0.27 + (r2 - 0.5) * 0.07, 0.44 + r3 * 0.16, 0.20 + r1 * 0.12);
            this.canopyMesh.setColorAt(treeCount, color);
            treeCount++;
          } else if (fernCount < this.maxFerns && r2 > 0.42) {
            const jx = (r1 - 0.5) * stepS * 1.8;
            const jz = (r3 - 0.5) * stepS * 1.8;
            const fy = terrain.getSurfaceHeightAt(wx + jx, wz + jz) - 0.15;
            const sc = (0.65 + r1 * 0.85) * Math.min(3.0, treeScaleMult);
            dummy.position.set(wx + jx, fy, wz + jz);
            dummy.rotation.set(0, r2 * Math.PI * 2, 0);
            dummy.scale.set(sc, sc * (0.8 + r3 * 0.4), sc);
            dummy.updateMatrix();
            this.fernMesh.setMatrixAt(fernCount, dummy.matrix);
            color.setHSL(0.28 + (r3 - 0.5) * 0.06, 0.50 + r1 * 0.18, 0.28 + r2 * 0.14);
            this.fernMesh.setColorAt(fernCount, color);
            fernCount++;
          }
        }

        // Boulders on Rock (6), Slate (7), Basalt (8), Sandstone (10), or mossy forest clearings
        if (boulderCount < this.maxBoulders && r3 > 0.93 && (topMat === 6 || topMat === 7 || topMat === 8 || topMat === 10 || topMat === 2)) {
          const sc = (0.6 + r1 * 1.65) * treeScaleMult;
          dummy.position.set(wx, wy - 0.6, wz);
          dummy.rotation.set(r1 * Math.PI, r2 * Math.PI, r3 * Math.PI);
          dummy.scale.set(sc * 1.15, sc * 0.75, sc);
          dummy.updateMatrix();
          this.boulderMesh.setMatrixAt(boulderCount, dummy.matrix);
          if (topMat === 8) color.set('#2a2a30');
          else if (topMat === 10) color.set('#9e725b');
          else if (topMat === 2) color.set('#5e6b4f');
          else color.set('#6d7378');
          this.boulderMesh.setColorAt(boulderCount, color);
          boulderCount++;
        }
      }
    }

    this.trunkMesh.count = treeCount;
    this.canopyMesh.count = treeCount;
    this.fernMesh.count = fernCount;
    this.boulderMesh.count = boulderCount;
    this.trunkMesh.instanceMatrix.needsUpdate = true;
    this.canopyMesh.instanceMatrix.needsUpdate = true;
    if (this.canopyMesh.instanceColor) this.canopyMesh.instanceColor.needsUpdate = true;
    this.fernMesh.instanceMatrix.needsUpdate = true;
    if (this.fernMesh.instanceColor) this.fernMesh.instanceColor.needsUpdate = true;
    this.boulderMesh.instanceMatrix.needsUpdate = true;
    if (this.boulderMesh.instanceColor) this.boulderMesh.instanceColor.needsUpdate = true;

    // Setup Alpine Clouds around high snow peaks
    this.cloudData = [];
    this.vfxScaleMult = vfxScaleMult;
    if (maxPeakY > dims.height * 0.42) {
      const count = 28;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2;
        const rad = (45 + (i % 5) * 34) * vfxScaleMult;
        this.cloudData.push({
          baseX: peakX + Math.cos(ang) * rad,
          baseY: maxPeakY - 12 * vfxScaleMult + (i % 4) * 14 * vfxScaleMult,
          baseZ: peakZ + Math.sin(ang) * rad,
          scale: (0.85 + (i % 4) * 0.45) * vfxScaleMult,
          phase: i * 1.37,
        });
      }
    }
    this.cloudMesh.count = this.cloudData.length;

    // Setup Volcanic Smoke & Embers over lava caldera
    this.smokeData = [];
    this.emberData = [];
    if (lavaHits > 4) {
      const vx = lavaSumX / lavaHits;
      const vy = lavaSumY / lavaHits + 10 * vfxScaleMult;
      const vz = lavaSumZ / lavaHits;
      this.lavaLight.position.set(vx, vy + 24 * vfxScaleMult, vz);
      this.lavaLight.distance = 320 * vfxScaleMult;
      this.lavaLight.intensity = 220 * vfxScaleMult;

      for (let i = 0; i < 30; i++) {
        this.smokeData.push({
          originX: vx + (Math.sin(i * 4.1) * 22 * vfxScaleMult),
          originY: vy,
          originZ: vz + (Math.cos(i * 3.7) * 22 * vfxScaleMult),
          phase: i / 30,
          speed: 0.07 + (i % 5) * 0.014,
          scale: (1.0 + (i % 4) * 0.65) * vfxScaleMult,
        });
      }
      for (let i = 0; i < 60; i++) {
        this.emberData.push({
          originX: vx + Math.sin(i * 11.3) * 30 * vfxScaleMult,
          originY: vy - 4 * vfxScaleMult,
          originZ: vz + Math.cos(i * 7.9) * 30 * vfxScaleMult,
          phase: i / 60,
          speed: 0.14 + (i % 7) * 0.03,
        });
      }
    } else {
      this.lavaLight.intensity = 0;
    }
    this.smokeMesh.count = this.smokeData.length;
    this.emberMesh.count = this.emberData.length;
  }

  update(elapsed, windSpeed = 12, windAngleDeg = 25) {
    if (!this.vfxEnabled) return;
    const dummy = new THREE.Object3D();
    const rad = (windAngleDeg * Math.PI) / 180;
    const wx = Math.cos(rad);
    const wz = Math.sin(rad);
    const drift = Math.max(0.25, windSpeed / 12);

    const vs = this.vfxScaleMult || 1;
    // Drift alpine clouds softly
    for (let i = 0; i < this.cloudData.length; i++) {
      const c = this.cloudData[i];
      const offset = Math.sin(elapsed * 0.08 * drift + c.phase) * 22 * vs;
      dummy.position.set(c.baseX + wx * offset, c.baseY + Math.cos(elapsed * 0.12 + c.phase) * 2.5 * vs, c.baseZ + wz * offset);
      dummy.rotation.set(0, c.phase * 0.5, 0);
      dummy.scale.setScalar(c.scale);
      dummy.updateMatrix();
      this.cloudMesh.setMatrixAt(i, dummy.matrix);
    }
    if (this.cloudData.length > 0) this.cloudMesh.instanceMatrix.needsUpdate = true;

    // Rise volcanic smoke plume
    for (let i = 0; i < this.smokeData.length; i++) {
      const s = this.smokeData[i];
      const t = (elapsed * s.speed + s.phase) % 1.0;
      const y = s.originY + t * 110 * vs;
      const spread = t * 55 * drift * vs;
      dummy.position.set(
        s.originX + wx * spread + Math.sin(elapsed * 0.7 + i) * 6 * t * vs,
        y,
        s.originZ + wz * spread + Math.cos(elapsed * 0.6 + i) * 6 * t * vs
      );
      dummy.rotation.set(t * 2, i, t);
      const sc = s.scale * (0.6 + t * 2.4) * (1.0 - t * 0.45);
      dummy.scale.setScalar(Math.max(0.1, sc));
      dummy.updateMatrix();
      this.smokeMesh.setMatrixAt(i, dummy.matrix);
    }
    if (this.smokeData.length > 0) this.smokeMesh.instanceMatrix.needsUpdate = true;

    // Rise glowing volcanic embers
    for (let i = 0; i < this.emberData.length; i++) {
      const e = this.emberData[i];
      const t = (elapsed * e.speed + e.phase) % 1.0;
      dummy.position.set(
        e.originX + wx * t * 35 * vs + Math.sin(elapsed * 2.5 + i) * 4 * vs,
        e.originY + t * 90 * vs,
        e.originZ + wz * t * 35 * vs + Math.cos(elapsed * 2.1 + i) * 4 * vs
      );
      dummy.rotation.set(elapsed * 2, i, elapsed);
      const sc = (1.0 - t) * 1.15 * Math.min(3.5, vs);
      dummy.scale.setScalar(Math.max(0.05, sc));
      dummy.updateMatrix();
      this.emberMesh.setMatrixAt(i, dummy.matrix);
    }
    if (this.emberData.length > 0) this.emberMesh.instanceMatrix.needsUpdate = true;
  }
}

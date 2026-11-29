import * as THREE from 'three';

// Animated Roblox Water shader with ripples, Fresnel sky reflection, and shoreline shimmer
export function createRobloxWaterMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.55, 0.75, 0.35).normalize() },
    uDeepColor: { value: new THREE.Color('#0c545c') },
    uShallowColor: { value: new THREE.Color('#2794a8') },
    uSkyColor: { value: new THREE.Color('#9ecbff') },
    uWindSpeed: { value: 12.0 },
    uWindDir: { value: new THREE.Vector2(1.0, 0.35).normalize() },
    uOpacity: { value: 0.76 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: `
      uniform float uTime;
      uniform float uWindSpeed;
      uniform vec2 uWindDir;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float w = 0.14 * (0.4 + clamp(uWindSpeed / 25.0, 0.0, 1.2));
        float phase1 = dot(wp.xz, uWindDir) * 0.22 + uTime * 1.9;
        float phase2 = dot(wp.xz, vec2(-uWindDir.y, uWindDir.x)) * 0.17 - uTime * 1.4;
        if (normal.y > 0.35) {
          wp.y += (sin(phase1) * 0.6 + cos(phase2) * 0.4) * w;
        }
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uSkyColor;
      uniform float uWindSpeed;
      uniform vec2 uWindDir;
      uniform float uOpacity;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      float waveHeight(vec2 p, float t) {
        vec2 d1 = uWindDir;
        vec2 d2 = normalize(vec2(d1.x * 0.65 - d1.y * 0.76, d1.x * 0.76 + d1.y * 0.65));
        vec2 d3 = normalize(vec2(-d1.x * 0.42 - d1.y * 0.91, d1.x * 0.91 - d1.y * 0.42));
        float s = 0.7 + clamp(uWindSpeed / 25.0, 0.0, 1.5);
        float w1 = sin(dot(p, d1) * 0.28 + t * 1.9 * s);
        float w2 = sin(dot(p, d2) * 0.41 - t * 1.5 * s + 1.3);
        float w3 = sin(dot(p, d3) * 0.63 + t * 2.3 * s + 2.7) * 0.55;
        return (w1 + w2 + w3) * 0.32;
      }

      void main() {
        vec2 uv = vWorldPos.xz;
        float camDist = length(cameraPosition - vWorldPos);
        float distFade = 1.0 - smoothstep(140.0, 520.0, camDist);
        float eps = 0.45;
        float h0 = waveHeight(uv, uTime);
        float hx = waveHeight(uv + vec2(eps, 0.0), uTime);
        float hz = waveHeight(uv + vec2(0.0, eps), uTime);

        vec3 baseN = vNormal.y > 0.35 ? vec3(0.0, 1.0, 0.0) : normalize(vNormal);
        vec3 rippleN = normalize(vec3((h0 - hx) * 0.28 * distFade, 1.0, (h0 - hz) * 0.28 * distFade));
        vec3 N = normalize(mix(baseN, rippleN, 0.45 * distFade));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);

        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        float spec = pow(max(dot(N, H), 0.0), 110.0) * 0.75 * (0.3 + 0.7 * distFade);
        float diff = max(dot(N, L), 0.0) * 0.35 + 0.65;

        vec3 baseCol = mix(uDeepColor, uShallowColor, 0.48) * diff;
        vec3 col = mix(baseCol, uSkyColor, fresnel * 0.55) + vec3(1.0, 0.98, 0.92) * spec;

        float alpha = clamp(uOpacity + fresnel * 0.16, 0.45, 0.92);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  return { material, uniforms };
}

// Instanced 3D Roblox Grass Decoration with GlobalWind sway and custom per-patch GrassLength
export class RobloxGrassSystem {
  constructor(scene) {
    this.scene = scene;
    this.enabled = true;
    this.globalGrassLength = 0.7; // Matches Roblox Terrain.GrassLength default (0.1..1.0)
    this.windSpeed = 12.0;        // Matches Workspace.GlobalWind magnitude
    this.windAngleDeg = 25.0;     // Wind direction in degrees

    this.maxInstances = 90000;

    // Build a 3-blade Roblox-style grass tuft geometry (low poly, tapered tips)
    const tuftGeom = this.createGrassTuftGeometry();

    this.uniforms = {
      uTime: { value: 0 },
      uWindDir: { value: new THREE.Vector2(Math.cos(0.44), Math.sin(0.44)) },
      uWindSpeed: { value: this.windSpeed },
      uSunDir: { value: new THREE.Vector3(0.55, 0.75, 0.35).normalize() },
      uBaseColor: { value: new THREE.Color('#4d6329') },
      uTipColor: { value: new THREE.Color('#8cb04a') },
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      vertexShader: `
        attribute float aBladeHeight;
        attribute float aTintMix;
        uniform float uTime;
        uniform vec2 uWindDir;
        uniform float uWindSpeed;
        varying float vTip;
        varying float vTintMix;
        varying vec3 vWorldPos;

        void main() {
          vec3 pos = position;
          float tip = clamp(pos.y / 1.8, 0.0, 1.0);
          vTip = tip;
          vTintMix = aTintMix;

          pos.y *= aBladeHeight;

          vec4 worldOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float windAmp = clamp(uWindSpeed / 22.0, 0.0, 1.8) * aBladeHeight;
          float wave = sin(dot(worldOrigin.xz, uWindDir) * 0.14 - uTime * (1.8 + uWindSpeed * 0.08));
          float gust = sin(dot(worldOrigin.xz, vec2(-uWindDir.y, uWindDir.x)) * 0.09 + uTime * 1.1) * 0.35;
          float bend = (wave * 0.65 + 0.35 + gust) * tip * tip * windAmp * 0.95;

          vec4 wp = instanceMatrix * vec4(pos, 1.0);
          wp.x += uWindDir.x * bend;
          wp.z += uWindDir.y * bend;
          wp.y -= abs(bend) * 0.22;

          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uBaseColor;
        uniform vec3 uTipColor;
        varying float vTip;
        varying float vTintMix;
        varying vec3 vWorldPos;

        void main() {
          vec3 base = mix(uBaseColor, vec3(0.32, 0.42, 0.20), vTintMix);
          vec3 tip = mix(uTipColor, vec3(0.58, 0.72, 0.34), vTintMix);
          vec3 col = mix(base, tip, pow(vTip, 0.85));

          // Subtle sun lift on upper tips
          float sunLift = 0.78 + 0.28 * vTip;
          col *= sunLift;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.mesh = new THREE.InstancedMesh(tuftGeom, this.material, this.maxInstances);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    this.bladeHeights = new Float32Array(this.maxInstances);
    this.tintMixes = new Float32Array(this.maxInstances);
    this.heightAttr = new THREE.InstancedBufferAttribute(this.bladeHeights, 1);
    this.tintAttr = new THREE.InstancedBufferAttribute(this.tintMixes, 1);
    this.mesh.geometry.setAttribute('aBladeHeight', this.heightAttr);
    this.mesh.geometry.setAttribute('aTintMix', this.tintAttr);

    this.scene.add(this.mesh);
    this._lastSpots = [];
  }

  createGrassTuftGeometry() {
    // 3 crossed tapered grass blades in one tuft (9 triangles)
    const positions = [];
    const angles = [0, 2.094, 4.188];
    const offsets = [
      [0, 0],
      [0.35, 0.25],
      [-0.32, 0.22],
    ];

    for (let b = 0; b < 3; b++) {
      const ang = angles[b];
      const ox = offsets[b][0];
      const oz = offsets[b][1];
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);
      const w = 0.22;
      const h = 1.8;
      const lean = 0.26;

      // Bottom segment (quad -> 2 tris)
      const x0 = ox - cx * w, z0 = oz - cz * w;
      const x1 = ox + cx * w, z1 = oz + cz * w;
      const mx0 = ox - cx * (w * 0.55) + cz * (lean * 0.35), mz0 = oz - cz * (w * 0.55) - cx * (lean * 0.35);
      const mx1 = ox + cx * (w * 0.55) + cz * (lean * 0.35), mz1 = oz + cz * (w * 0.55) - cx * (lean * 0.35);
      const tx = ox + cz * lean, tz = oz - cx * lean;

      positions.push(
        x0, 0, z0,   x1, 0, z1,   mx1, h * 0.55, mz1,
        x0, 0, z0,   mx1, h * 0.55, mz1,   mx0, h * 0.55, mz0,
        mx0, h * 0.55, mz0,   mx1, h * 0.55, mz1,   tx, h, tz
      );
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.computeVertexNormals();
    return geom;
  }

  setWind(speed, angleDeg) {
    this.windSpeed = speed;
    this.windAngleDeg = angleDeg;
    const rad = (angleDeg * Math.PI) / 180;
    this.uniforms.uWindDir.value.set(Math.cos(rad), Math.sin(rad));
    this.uniforms.uWindSpeed.value = speed;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    this.mesh.visible = enabled;
  }

  setGlobalGrassLength(len) {
    this.globalGrassLength = len;
    this.rebuild(this._lastSpots);
  }

  rebuild(spots) {
    this._lastSpots = spots || [];
    if (!spots || spots.length === 0) {
      this.mesh.count = 0;
      return;
    }

    const dummy = new THREE.Object3D();
    // Place 2 tufts per grass surface vertex (or fewer if terrain is huge)
    const tuftsPerSpot = spots.length > 35000 ? 1 : 2;
    const step = spots.length * tuftsPerSpot > this.maxInstances
      ? Math.ceil((spots.length * tuftsPerSpot) / this.maxInstances)
      : 1;

    let count = 0;
    for (let i = 0; i < spots.length && count < this.maxInstances; i += step) {
      const s = spots[i];
      const baseLen = s.customScale > 0 ? s.customScale : this.globalGrassLength;

      for (let t = 0; t < tuftsPerSpot && count < this.maxInstances; t++) {
        // Deterministic pseudo-random jitter per spot
        const h1 = Math.sin((s.x * 12.9898 + s.z * 78.233 + t * 43.12)) * 43758.5453;
        const r1 = h1 - Math.floor(h1);
        const h2 = Math.sin((s.z * 39.346 + s.x * 11.135 + t * 19.7)) * 24634.6345;
        const r2 = h2 - Math.floor(h2);

        const jx = (r1 - 0.5) * 3.4;
        const jz = (r2 - 0.5) * 3.4;
        const scaleXZ = 0.75 + r1 * 0.55;

        dummy.position.set(s.x + jx, s.y - 0.12, s.z + jz);
        dummy.rotation.set(0, r2 * Math.PI * 2, 0);
        dummy.scale.set(scaleXZ, 1.0, scaleXZ);
        dummy.updateMatrix();

        this.mesh.setMatrixAt(count, dummy.matrix);
        this.bladeHeights[count] = Math.max(0.1, baseLen * (0.82 + r1 * 0.36));
        this.tintMixes[count] = s.matId === 2 ? 0.85 : r2 * 0.35;
        count++;
      }
    }

    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.heightAttr.needsUpdate = true;
    this.tintAttr.needsUpdate = true;
  }

  update(dt, elapsed) {
    this.uniforms.uTime.value = elapsed;
  }
}

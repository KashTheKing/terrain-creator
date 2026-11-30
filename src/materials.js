import * as THREE from 'three';

// Official Roblox Terrain materials with exact Roblox Heightmap/Colormap Importer RGB keys
export const AIR_ID = 0;
export const WATER_ID = 22;

export const ROBLOX_MATERIALS = [
  { id: 1,  name: 'Grass',       label: 'Grass',        rgb: [106, 127, 63],  hex: '#6A7F3F', rough: 0.88, uvScale: 0.08, grass: true },
  { id: 2,  name: 'LeafyGrass',  label: 'Leafy Grass',  rgb: [115, 132, 74],  hex: '#73844A', rough: 0.86, uvScale: 0.09, grass: true },
  { id: 3,  name: 'Ground',      label: 'Ground',       rgb: [102, 92, 59],   hex: '#665C3B', rough: 0.92, uvScale: 0.08, grass: false },
  { id: 4,  name: 'Mud',         label: 'Mud',          rgb: [114, 98, 79],   hex: '#72624F', rough: 0.65, uvScale: 0.08, grass: false },
  { id: 5,  name: 'Sand',        label: 'Sand',         rgb: [143, 126, 95],  hex: '#8F7E5F', rough: 0.90, uvScale: 0.09, grass: false },
  { id: 6,  name: 'Rock',        label: 'Rock',         rgb: [102, 108, 111], hex: '#666C6F', rough: 0.85, uvScale: 0.06, grass: false },
  { id: 7,  name: 'Slate',       label: 'Slate',        rgb: [63, 127, 107],  hex: '#3F7F6B', rough: 0.82, uvScale: 0.07, grass: false },
  { id: 8,  name: 'Basalt',      label: 'Basalt',       rgb: [30, 30, 37],    hex: '#1E1E25', rough: 0.80, uvScale: 0.07, grass: false },
  { id: 9,  name: 'Limestone',   label: 'Limestone',    rgb: [206, 173, 148], hex: '#CEAD94', rough: 0.86, uvScale: 0.07, grass: false },
  { id: 10, name: 'Sandstone',   label: 'Sandstone',    rgb: [137, 90, 71],   hex: '#895A47', rough: 0.88, uvScale: 0.07, grass: false },
  { id: 11, name: 'Snow',        label: 'Snow',         rgb: [195, 199, 218], hex: '#C3C7DA', rough: 0.82, uvScale: 0.08, grass: false },
  { id: 12, name: 'Ice',         label: 'Ice',          rgb: [129, 194, 224], hex: '#81C2E0', rough: 0.25, uvScale: 0.07, grass: false },
  { id: 13, name: 'Glacier',     label: 'Glacier',      rgb: [101, 176, 234], hex: '#65B0EA', rough: 0.35, uvScale: 0.06, grass: false },
  { id: 14, name: 'Salt',        label: 'Salt',         rgb: [198, 189, 181], hex: '#C6BDB5', rough: 0.88, uvScale: 0.09, grass: false },
  { id: 15, name: 'CrackedLava', label: 'Cracked Lava', rgb: [232, 156, 74],  hex: '#E89C4A', rough: 0.72, uvScale: 0.07, grass: false },
  { id: 16, name: 'Asphalt',     label: 'Asphalt',      rgb: [115, 123, 107], hex: '#737B6B', rough: 0.85, uvScale: 0.10, grass: false },
  { id: 17, name: 'Pavement',    label: 'Pavement',     rgb: [148, 148, 140], hex: '#94948C', rough: 0.84, uvScale: 0.10, grass: false },
  { id: 18, name: 'Concrete',    label: 'Concrete',     rgb: [127, 102, 63],  hex: '#7F663F', rough: 0.86, uvScale: 0.09, grass: false },
  { id: 19, name: 'Cobblestone', label: 'Cobblestone',  rgb: [132, 123, 90],  hex: '#847B5A', rough: 0.85, uvScale: 0.10, grass: false },
  { id: 20, name: 'Brick',       label: 'Brick',        rgb: [138, 86, 62],   hex: '#8A563E', rough: 0.84, uvScale: 0.11, grass: false },
  { id: 21, name: 'WoodPlanks',  label: 'Wood Planks',  rgb: [139, 109, 79],  hex: '#8B6D4F', rough: 0.78, uvScale: 0.10, grass: false },
  { id: 22, name: 'Water',       label: 'Water',        rgb: [12, 84, 92],    hex: '#0C545C', rough: 0.12, uvScale: 0.05, grass: false, isWater: true },
];

export const SOLID_MATERIALS = ROBLOX_MATERIALS.filter((m) => !m.isWater);

export const MATERIAL_BY_ID = new Map();
for (const m of ROBLOX_MATERIALS) MATERIAL_BY_ID.set(m.id, m);

export function getMaterialById(id) {
  return MATERIAL_BY_ID.get(id) || ROBLOX_MATERIALS[0];
}

const TEX_SIZE = 512;
const LAYER_COUNT = SOLID_MATERIALS.length; // 21

function createDefaultArrayTexture(fillFn, isSRGB) {
  const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4 * LAYER_COUNT);
  for (let i = 0; i < LAYER_COUNT; i++) {
    const [r, g, b, a] = fillFn(SOLID_MATERIALS[i]);
    const offset = i * TEX_SIZE * TEX_SIZE * 4;
    for (let p = 0; p < TEX_SIZE * TEX_SIZE * 4; p += 4) {
      data[offset + p] = r;
      data[offset + p + 1] = g;
      data[offset + p + 2] = b;
      data[offset + p + 3] = a;
    }
  }
  const tex = new THREE.DataArrayTexture(data, TEX_SIZE, TEX_SIZE, LAYER_COUNT);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  if (isSRGB) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

export function createTerrainPBRMaterial(onProgress) {
  const colorArray = createDefaultArrayTexture((m) => [m.rgb[0], m.rgb[1], m.rgb[2], 255], true);
  const normalArray = createDefaultArrayTexture(() => [128, 128, 255, 255], false);
  const roughArray = createDefaultArrayTexture((m) => {
    const v = Math.round(m.rough * 255);
    return [v, v, v, 255];
  }, false);

  const uvScales = new Float32Array(LAYER_COUNT);
  const tintColors = [];
  for (let i = 0; i < LAYER_COUNT; i++) {
    uvScales[i] = SOLID_MATERIALS[i].uvScale;
    const [r, g, b] = SOLID_MATERIALS[i].rgb;
    // Convert sRGB Roblox MaterialColor to linear color space for Three.js PBR shader
    tintColors.push(new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace));
  }

  const uniforms = {
    uColorArray: { value: colorArray },
    uNormalArray: { value: normalArray },
    uRoughArray: { value: roughArray },
    uUvScales: { value: uvScales },
    uTintColors: { value: tintColors },
    uNormalStrength: { value: 0.85 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.04,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uColorArray = uniforms.uColorArray;
    shader.uniforms.uNormalArray = uniforms.uNormalArray;
    shader.uniforms.uRoughArray = uniforms.uRoughArray;
    shader.uniforms.uUvScales = uniforms.uUvScales;
    shader.uniforms.uTintColors = uniforms.uTintColors;
    shader.uniforms.uNormalStrength = uniforms.uNormalStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aMatIds;
        attribute vec3 aMatWeights;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec3 vMatIds;
        varying vec3 vMatWeights;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 wp = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = wp.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
        vMatIds = aMatIds;
        vMatWeights = aMatWeights;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2DArray uColorArray;
        uniform sampler2DArray uNormalArray;
        uniform sampler2DArray uRoughArray;
        uniform float uUvScales[${LAYER_COUNT}];
        uniform vec3 uTintColors[${LAYER_COUNT}];
        uniform float uNormalStrength;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec3 vMatIds;
        varying vec3 vMatWeights;

        vec4 sampleTriColor(float layer, vec3 wp, vec3 blend) {
          int idx = clamp(int(layer + 0.5), 0, ${LAYER_COUNT - 1});
          float s = uUvScales[idx];
          vec4 cx = texture(uColorArray, vec3(wp.zy * s, float(idx)));
          vec4 cy = texture(uColorArray, vec3(wp.xz * s, float(idx)));
          vec4 cz = texture(uColorArray, vec3(wp.xy * s, float(idx)));
          vec4 tex = cx * blend.x + cy * blend.y + cz * blend.z;
          // Tint grayscale Roblox PBR albedo with Roblox Terrain MaterialColor
          vec3 tinted = tex.rgb * uTintColors[idx] * 1.65;
          return vec4(tinted, 1.0);
        }

        float sampleTriRough(float layer, vec3 wp, vec3 blend) {
          int idx = clamp(int(layer + 0.5), 0, ${LAYER_COUNT - 1});
          float s = uUvScales[idx];
          float rx = texture(uRoughArray, vec3(wp.zy * s, float(idx))).r;
          float ry = texture(uRoughArray, vec3(wp.xz * s, float(idx))).r;
          float rz = texture(uRoughArray, vec3(wp.xy * s, float(idx))).r;
          return rx * blend.x + ry * blend.y + rz * blend.z;
        }

        vec3 sampleTriNormal(float layer, vec3 wp, vec3 wn, vec3 blend) {
          int idx = clamp(int(layer + 0.5), 0, ${LAYER_COUNT - 1});
          float s = uUvScales[idx];
          vec3 nx = texture(uNormalArray, vec3(wp.zy * s, float(idx))).xyz * 2.0 - 1.0;
          vec3 ny = texture(uNormalArray, vec3(wp.xz * s, float(idx))).xyz * 2.0 - 1.0;
          vec3 nz = texture(uNormalArray, vec3(wp.xy * s, float(idx))).xyz * 2.0 - 1.0;
          vec3 axisSign = sign(wn);
          vec3 tnx = vec3(nx.z * axisSign.x, nx.y, nx.x);
          vec3 tny = vec3(ny.x, ny.z * axisSign.y, ny.y);
          vec3 tnz = vec3(nz.x, nz.y, nz.z * axisSign.z);
          return normalize(tnx * blend.x + tny * blend.y + tnz * blend.z);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec3 triBlend = pow(abs(normalize(vWorldNorm)), vec3(4.0));
        triBlend /= max(triBlend.x + triBlend.y + triBlend.z, 0.0001);
        vec3 mw = vMatWeights / max(vMatWeights.x + vMatWeights.y + vMatWeights.z, 0.0001);

        vec4 tCol = vec4(0.0);
        float tRough = 0.0;
        vec3 tNorm = vec3(0.0);
        if (mw.x > 0.005) {
          tCol += sampleTriColor(vMatIds.x, vWorldPos, triBlend) * mw.x;
          tRough += sampleTriRough(vMatIds.x, vWorldPos, triBlend) * mw.x;
          tNorm += sampleTriNormal(vMatIds.x, vWorldPos, vWorldNorm, triBlend) * mw.x;
        }
        if (mw.y > 0.005) {
          tCol += sampleTriColor(vMatIds.y, vWorldPos, triBlend) * mw.y;
          tRough += sampleTriRough(vMatIds.y, vWorldPos, triBlend) * mw.y;
          tNorm += sampleTriNormal(vMatIds.y, vWorldPos, vWorldNorm, triBlend) * mw.y;
        }
        if (mw.z > 0.005) {
          tCol += sampleTriColor(vMatIds.z, vWorldPos, triBlend) * mw.z;
          tRough += sampleTriRough(vMatIds.z, vWorldPos, triBlend) * mw.z;
          tNorm += sampleTriNormal(vMatIds.z, vWorldPos, vWorldNorm, triBlend) * mw.z;
        }
        // Subtle slope darkening in caves and overhangs for depth readability
        float cavity = clamp(0.72 + 0.28 * vWorldNorm.y, 0.58, 1.04);
        diffuseColor.rgb *= tCol.rgb * cavity;

        // Track CrackedLava weight (layer 14) for molten emissive veins
        float lavaWeight = 0.0;
        if (abs(vMatIds.x - 14.0) < 0.25) lavaWeight += mw.x;
        if (abs(vMatIds.y - 14.0) < 0.25) lavaWeight += mw.y;
        if (abs(vMatIds.z - 14.0) < 0.25) lavaWeight += mw.z;
        float lavaGlowMask = lavaWeight * smoothstep(0.28, 0.72, tCol.r);`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(2.4, 0.72, 0.08) * lavaGlowMask;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = clamp(tRough, 0.12, 0.98);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 perturbedWorld = normalize(mix(normalize(vWorldNorm), normalize(tNorm), uNormalStrength));
        normal = normalize((viewMatrix * vec4(perturbedWorld, 0.0)).xyz);`
      );
  };

  // Async populate PBR textures into the DataArrayTextures
  const canvas = document.createElement('canvas');
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const uploadLayer = (tex, layerIdx, img) => {
    ctx.clearRect(0, 0, TEX_SIZE, TEX_SIZE);
    ctx.drawImage(img, 0, 0, TEX_SIZE, TEX_SIZE);
    const pixels = ctx.getImageData(0, 0, TEX_SIZE, TEX_SIZE).data;
    const offset = layerIdx * TEX_SIZE * TEX_SIZE * 4;
    tex.image.data.set(pixels, offset);
    tex.needsUpdate = true;
  };

  let loadedCount = 0;
  const loadAll = async () => {
    await Promise.all(
      SOLID_MATERIALS.map(async (m, idx) => {
        const base = `./materials/${m.name}`;
        await Promise.all([
          loadImage(`${base}/color.jpg`).then((img) => uploadLayer(colorArray, idx, img)).catch(() => {}),
          loadImage(`${base}/normal.jpg`).then((img) => uploadLayer(normalArray, idx, img)).catch(() => {}),
          loadImage(`${base}/roughness.jpg`).then((img) => uploadLayer(roughArray, idx, img)).catch(() => {}),
        ]);
        loadedCount++;
        if (onProgress) onProgress(loadedCount, LAYER_COUNT);
      })
    );
  };

  loadAll();

  return { material, uniforms, colorArray, normalArray, roughArray };
}

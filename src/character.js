import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';

// Loads KashTheKing (R6 Roblox avatar) from public/avatars/kash_r6 for 1:1 Roblox scale reference (6 studs tall)
export class KashReferenceCharacter {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'KashTheKing';
    this.root.visible = false;
    this.scene.add(this.root);

    this.loaded = false;
    this.loading = false;
    this.position = new THREE.Vector3(0, 0, 0);
    this.rotationY = 0;
  }

  async load() {
    if (this.loaded || this.loading) return;
    this.loading = true;
    try {
      const mtlLoader = new MTLLoader();
      mtlLoader.setResourcePath('./avatars/kash_r6/');
      const mats = await mtlLoader.loadAsync('./avatars/kash_r6/avatar.mtl');
      mats.preload();
      for (const m of Object.values(mats.materials)) {
        m.alphaMap = null;
        m.transparent = false;
        m.opacity = 1;
        m.depthWrite = true;
        if (m.map) {
          m.map.colorSpace = THREE.SRGBColorSpace;
          if (m.color) m.color.setHex(0xffffff);
        }
        m.needsUpdate = true;
      }

      const objLoader = new OBJLoader();
      objLoader.setMaterials(mats);
      const obj = await objLoader.loadAsync('./avatars/kash_r6/avatar.obj');
      obj.rotation.y = Math.PI;

      // Normalize to 6.0 Roblox studs tall and center feet at y = 0
      const box = new THREE.Box3().setFromObject(obj);
      const size = new THREE.Vector3();
      box.getSize(size);
      const scale = 6.0 / Math.max(size.y, 0.001);
      obj.scale.multiplyScalar(scale);

      const box2 = new THREE.Box3().setFromObject(obj);
      const c2 = new THREE.Vector3();
      box2.getCenter(c2);
      obj.position.x -= c2.x;
      obj.position.z -= c2.z;
      obj.position.y -= box2.min.y;

      obj.traverse((ch) => {
        if (ch.isMesh) {
          ch.castShadow = true;
          ch.receiveShadow = true;
        }
      });

      this.root.add(obj);
      this.loaded = true;
    } catch (err) {
      console.error('Failed to load KashTheKing avatar:', err);
    } finally {
      this.loading = false;
    }
  }

  async showAt(wx, wy, wz) {
    if (!this.loaded) await this.load();
    this.position.set(wx, wy, wz);
    this.root.position.copy(this.position);
    this.root.rotation.y = this.rotationY;
    this.root.visible = true;
  }

  hide() {
    this.root.visible = false;
  }

  isVisible() {
    return this.root.visible;
  }

  snapToTerrain(terrain) {
    if (!this.root.visible) return;
    const y = terrain.getSurfaceHeightAt(this.position.x, this.position.z);
    this.position.y = y;
    this.root.position.copy(this.position);
  }
}

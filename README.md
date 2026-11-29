# Roblox Terrain Creator

A minimal Three.js voxel terrain sculptor and generator built for Roblox Studio.

## Features

- **Roblox Voxel Terrain Engine**: 3D voxel grid (1 voxel = 4x4x4 Roblox studs) supporting overhangs, caves, tunnels, and 21 Roblox PBR materials plus Roblox Water.
- **Sculpting Tools**: Add, Subtract, Cave, Chisel, Smooth, Flatten, Paint, and Grass Patch brushing with adjustable size, strength, and brush tip shapes.
- **Custom Shapes & World Presets**: Stamp or carve Mountains, Wedges, Toruses, Spheres, Boxes, and Cylinders, or generate Rolling Hills, Mountain Ranges, Islands, Canyons, and Flat Bases.
- **Roblox Water, Grass, & Wind**: Translucent animated Roblox water, 3D instanced grass decoration (`Terrain.Decoration`), global and per-patch custom `GrassLength`, and `Workspace.GlobalWind` controls.
- **Reference Character**: Toggle and place KashTheKing (6 studs tall R6 scale) anywhere on the terrain.
- **One-Button & Ctrl+S Export**:
  - **Heightmap PNG**: Grayscale elevation map formatted for Roblox Terrain Importer (1 px = 4 studs).
  - **Colormap PNG**: Hard-edged PNG using the official Roblox Terrain material RGB key.
  - **OBJ + MTL Mesh**: Grouped by Roblox material for Roblox Studio Import 3D (Insert File), preserving caves and custom shapes.
  - **Luau Voxel Script (.lua)**: Paste into Roblox Studio Command Bar for 1:1 `WriteVoxels`, `Decoration`, `GrassLength`, and `GlobalWind`.

## Local Development

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5174/`.

#!/usr/bin/env node
// Roblox Terrain Creator MCP Server (stdio JSON-RPC, zero external dependencies).
// Run `npm run dev` and keep http://127.0.0.1:5174 open in a browser so commands execute live.
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_URL = process.env.TERRAIN_URL || 'http://127.0.0.1:5174';

const str = { type: 'string' };
const num = { type: 'number' };
const bool = { type: 'boolean' };
const vec = { type: 'array', items: num, minItems: 3, maxItems: 3 };
const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

export const TOOLS = [
  ['terrain_status', 'Get current terrain dimensions, active tool, material, water/grass/wind settings, selection box, and KashTheKing state.', schema()],
  ['generate_preset', 'Generate a terrain preset: hills, mountains, island, canyon, flat, or clear.', schema({ preset: str, seed: num }, ['preset'])],
  ['resize_terrain', 'Resize voxel grid dimensions (nx, ny, nz). 1 voxel = 4 studs.', schema({ nx: num, ny: num, nz: num }, ['nx', 'ny', 'nz'])],
  ['sculpt_brush', 'Apply a sculpt brush at world [x, y, z] studs. tool: add|subtract|cave|chisel|smooth|flatten|paint|grass.', schema({ tool: str, center: vec, radius: num, strength: num, shape: str, materialId: num, grassLength: num, grassErase: bool }, ['tool', 'center'])],
  ['stamp_shape', 'Stamp or carve a 3D shape at world [x, y, z] studs. shape: mountain|wedge|torus|sphere|box|cylinder, mode: add|carve.', schema({ shape: str, center: vec, size: num, height: num, rotationYDeg: num, mode: str, materialId: num }, ['shape', 'center'])],
  ['select_region', 'Select a 3D terrain region box [minX, minY, minZ] to [maxX, maxY, maxZ] in studs to treat like a mesh.', schema({ min: vec, max: vec }, ['min', 'max'])],
  ['transform_selection', 'Transform or act on the active 3D selection like a mesh. action: move|duplicate|delete|fill|clear.', schema({ action: str, offset: vec, scale: vec, rotationYDeg: num, materialId: num }, ['action'])],
  ['set_world', 'Configure Roblox Water, Grass Decoration, GrassLength, GlobalWind, and Lighting.', schema({ waterLevel: num, fillWater: bool, clearWater: bool, grassEnabled: bool, grassLength: num, windSpeed: num, windAngleDeg: num, lighting: str })],
  ['place_kash', 'Show, hide, or move the KashTheKing reference character to world [x, y, z] studs.', schema({ visible: bool, position: vec })],
  ['set_camera', 'Position the 3D viewport camera using target [x, y, z], yaw, pitch, and distance.', schema({ target: vec, yaw: num, pitch: num, distance: num })],
  ['screenshot', 'Capture a live JPEG screenshot of the 3D terrain viewport.', schema()],
  ['export_files', 'Export terrain files (heightmap, colormap, obj, lua) into the local exports/ folder.', schema({ heightmap: bool, colormap: bool, obj: bool, lua: bool, includeWater: bool })],
  ['undo', 'Undo the last terrain edit.', schema()],
  ['redo', 'Redo the last undone terrain edit.', schema()],
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

async function askApp(command, args) {
  let res;
  try {
    res = await fetch(`${APP_URL}/__terrain/bridge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command, args }),
    });
  } catch {
    throw new Error(`Terrain Creator dev server is not running at ${APP_URL}. Start it with "npm run dev".`);
  }
  const data = await res.json().catch(() => ({ ok: false, error: `Server answered ${res.status}` }));
  if (!data.ok) throw new Error(data.error || 'Command failed');
  return data.result;
}

export async function callTool(name, args = {}) {
  if (!TOOLS.some((t) => t.name === name)) throw new Error(`Unknown tool ${name}`);
  const result = await askApp(name, args);
  if (result?.image) return [{ type: 'image', data: result.image, mimeType: 'image/jpeg' }];
  return [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }];
}

export async function handle(message) {
  const { id, method, params } = message;
  if (id === undefined) return null;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    return reply({
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'roblox-terrain-creator', version: '1.0.0' },
    });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: TOOLS });
  if (method === 'tools/call') {
    try {
      return reply({ content: await callTool(params.name, params.arguments) });
    } catch (err) {
      return reply({ content: [{ type: 'text', text: err.message }], isError: true });
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createInterface({ input: process.stdin }).on('line', async (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const answer = await handle(message);
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  });
}

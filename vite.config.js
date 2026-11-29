import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function terrainBridgePlugin() {
  let reqCounter = 0;
  const pending = new Map();
  let hasClient = false;

  return {
    name: 'terrain-mcp-bridge',
    configureServer(server) {
      server.ws.on('terrain:hello', () => {
        hasClient = true;
      });

      server.ws.on('terrain:result', ({ id, ok, result, error }) => {
        const entry = pending.get(id);
        if (!entry) return;
        pending.delete(id);
        clearTimeout(entry.timer);
        entry.resolve({ ok, result, error });
      });

      server.middlewares.use('/__terrain/bridge', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
          return;
        }
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          let payload;
          try {
            payload = JSON.parse(body || '{}');
          } catch {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
            return;
          }
          if (!hasClient) {
            res.statusCode = 503;
            res.end(JSON.stringify({ ok: false, error: 'Open http://127.0.0.1:5174 in a browser first so the MCP bridge can connect.' }));
            return;
          }

          const id = `cmd_${++reqCounter}`;
          const promise = new Promise((resolve) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              resolve({ ok: false, error: 'Timed out waiting for Terrain Creator page' });
            }, 30000);
            pending.set(id, { resolve, timer });
          });

          server.ws.send('terrain:command', { id, command: payload.command, args: payload.args || {} });
          promise.then((ans) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(ans));
          });
        });
      });

      // Allow the browser page to save exported files directly to exports/ when requested via MCP
      server.middlewares.use('/__terrain/save-export', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method not allowed');
          return;
        }
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          try {
            const { filename, content, base64 } = JSON.parse(body || '{}');
            const safeName = path.basename(String(filename || 'export.txt'));
            const outDir = path.resolve(process.cwd(), 'exports');
            fs.mkdirSync(outDir, { recursive: true });
            const outPath = path.join(outDir, safeName);
            if (base64) {
              fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
            } else {
              fs.writeFileSync(outPath, String(content || ''), 'utf8');
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, path: outPath }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [terrainBridgePlugin()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
  },
});

// Browser-side MCP bridge: receives commands over Vite HMR WebSocket and runs them live
export function createTerrainBridge(api) {
  const hot = import.meta.hot;
  if (!hot) return;

  const hello = () => hot.send('terrain:hello', {});
  hello();
  window.addEventListener('focus', hello);

  hot.on('terrain:command', async ({ id, command, args }) => {
    try {
      const fn = api[command];
      if (!fn) throw new Error(`Unknown MCP command "${command}"`);
      const result = await fn(args || {});
      hot.send('terrain:result', { id, ok: true, result });
    } catch (err) {
      hot.send('terrain:result', { id, ok: false, error: err?.message || String(err) });
    }
  });
}

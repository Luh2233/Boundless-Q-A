import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

// Share the API's HTTP listener, including the hot-reload WebSocket.
export async function attachClient(app, server) {
  const vite = await createServer({
    root: fileURLToPath(new URL('.', import.meta.url)),
    configFile: false,
    plugins: [react()],
    server: {
      middlewareMode: { server }, ws: { server }, cors: false,
      fs: { allow: ['.', '../shared'] },
    },
  })
  app.use(vite.middlewares)
  server.once('close', () => void vite.close())
}

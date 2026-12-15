import { spawn, type ChildProcess } from 'node:child_process'
import { join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

const SERVER_PORT = 8787
const serverDir = normalize(fileURLToPath(new URL('../server', import.meta.url)))

// Boulton is the one Tool Smithy app with a server. In development the web
// app starts it alongside itself (development sign-in on, data in
// %LOCALAPPDATA%\boulton-dev) so one command runs the whole thing.
function boultonServer(): Plugin {
  let child: ChildProcess | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const start = () => {
    child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: serverDir,
      stdio: 'inherit',
      env: { ...process.env, PORT: String(SERVER_PORT), BOULTON_DEV_LOGIN: '1', BOULTON_INSECURE_COOKIES: '1' },
    })
  }
  const stop = () => { child?.kill(); child = null }
  return {
    name: 'boulton-server',
    apply: 'serve',
    configureServer(server) {
      start()
      // Restart only when the server's OWN source changes. (node --watch
      // also follows node_modules, and a file-sync tool touching those files made
      // the server restart at random, dropping every live connection.)
      const src = join(serverDir, 'src')
      server.watcher.add(src)
      server.watcher.on('change', (file) => {
        if (!normalize(file).startsWith(src)) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          const old = child
          if (!old) return start()
          old.once('exit', start)
          stop()
        }, 200)
      })
      server.httpServer?.once('close', stop)
      process.once('exit', stop)
    },
  }
}

// `--mode drive` = the Drive build: no server at all, the engine runs in the page.
export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), ...(mode === 'drive' ? [] : [boultonServer()])],
  resolve: { alias: {
    '@shared': fileURLToPath(new URL('../server/src/shared.ts', import.meta.url)),
    // the engine runs in the browser too (Drive build): its two node:crypto calls get a stand-in
    'node:crypto': fileURLToPath(new URL('./src/local/node-crypto.ts', import.meta.url)),
  } },
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  // Medici = 5173, Cicero = 5174, Playfair = 5175, Priestley = 5176, Boulton = 5177
  server: {
    port: mode === 'drive' ? 5181 : 5177,
    fs: { allow: ['..'] },
    proxy: mode === 'drive' ? undefined : { '/api': { target: `http://localhost:${SERVER_PORT}`, changeOrigin: false } },
  },
  build: { target: 'es2022' },
  // caches live OUTSIDE any synced folder — syncing locks files mid-write and kills dev servers
  cacheDir: `${process.env.LOCALAPPDATA}/boulton-vite/${mode === 'drive' ? 'drive' : 'web'}`,
}))

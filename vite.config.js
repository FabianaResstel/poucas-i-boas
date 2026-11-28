import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'local-products-read-only',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
          if (!pathname.startsWith('/api/products')) return next()
          if (request.method === 'GET') return next()

          response.statusCode = 405
          response.setHeader('Allow', 'GET')
          response.setHeader('Content-Type', 'text/plain; charset=utf-8')
          response.end('Alterações de produtos não são permitidas em modo local.')
        })
      },
    },
  ],
  server: {
    proxy: {
      '/api/products': {
        target: 'https://poucas-i-boas.netlify.app',
        changeOrigin: true,
        secure: true,
      },
    },
  },
})

import { resolve, sep } from 'node:path'

const root = resolve('dist-public')
const index = Bun.file(resolve(root, 'index.html'))
if (!(await index.exists())) {
  throw new Error('dist-public is missing. Run bun run build:public first.')
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(Bun.env.ANSWER_MAP_PUBLIC_PORT ?? 4173),
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/')) {
      return new Response('Not found', { status: 404 })
    }

    const pathname = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const candidate = resolve(root, pathname || 'index.html')
    if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
      return new Response('Invalid path', { status: 400 })
    }

    const file = Bun.file(candidate)
    if (await file.exists()) return new Response(file)
    return new Response(index)
  },
})

console.log(`Static Guided demo is listening on ${server.url}`)

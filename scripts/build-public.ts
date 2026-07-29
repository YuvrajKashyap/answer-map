import { rm } from 'node:fs/promises'
import { basename, relative, resolve } from 'node:path'

const outdir = resolve('dist-public')
const workspace = resolve('.')
if (
  basename(outdir) !== 'dist-public' ||
  relative(workspace, outdir) !== 'dist-public' ||
  outdir === workspace
) {
  throw new Error('Refusing to clean an unexpected public build directory')
}

await rm(outdir, { recursive: true, force: true })
const result = await Bun.build({
  entrypoints: ['src/client/index.html'],
  outdir,
  target: 'browser',
  minify: true,
  define: {
    ANSWER_MAP_PUBLIC_DEMO: 'true',
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
})

if (!result.success) {
  for (const log of result.logs) console.error(log)
  throw new Error('Public Guided build failed')
}

console.log(`Built static Guided demo in ${outdir}`)

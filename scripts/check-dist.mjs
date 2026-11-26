import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')

async function files(directory, prefix = '') {
  const entries = await readdir(join(directory, prefix), { withFileTypes: true })
  const result = []
  for (const entry of entries) {
    const name = join(prefix, entry.name)
    if (entry.isDirectory()) result.push(...await files(directory, name))
    else if (!entry.isFile()) throw new Error(`Not a regular dist file: ${name}`)
    else result.push(name)
  }
  return result.sort()
}

const expected = await mkdtemp(join(tmpdir(), 'dsh-handoff-dist-'))
try {
  for (const project of ['tsconfig.host.json', 'tsconfig.client.json']) {
    const result = spawnSync(process.execPath, [tsc, '-p', project, '--outDir', expected], { cwd: root, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`Compile failed: ${project}`)
  }
  const actual = join(root, 'dist')
  const [a, b] = await Promise.all([files(expected), files(actual)])
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('dist file list differs; rebuild with npm run build')
  for (const name of a) {
    const [fresh, tracked] = await Promise.all([readFile(join(expected, name)), readFile(join(actual, name))])
    if (!fresh.equals(tracked)) throw new Error(`dist bytes differ: ${name}; rebuild with npm run build`)
  }
} finally {
  await rm(expected, { recursive: true, force: true })
}

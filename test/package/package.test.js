import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'
import semver from 'semver'

const root = fileURLToPath(new URL('../../', import.meta.url))
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

test('host and client self-reference exports resolve to the standalone runtime', async () => {
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.version, '1.0.0')
  assert.equal(typeof (await import('dsh-handoff-session')).apply, 'function')
  let loaded
  const client = readFileSync(fileURLToPath(import.meta.resolve('dsh-handoff-session/client')), 'utf8')
  vm.runInNewContext(client, { window: { __ModuleLoader__: { load: module => { loaded = module } } } })
  assert.equal(loaded.id, manifest.name)
  assert.equal(typeof loaded.factory(name => (assert.equal(name, 'react'), {})).apply, 'function')
  for (const name of ['dsh-handoff-session/locale/en.json', 'dsh-handoff-session/locale/ru.json', 'dsh-handoff-session/icon']) {
    assert.ok(statSync(fileURLToPath(import.meta.resolve(name))).isFile())
  }
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
  const patch = readFileSync(resolve(root, manifest.dsh.bundle.patch), 'utf8')
  assert.match(patch, /^\s*name: dsh-handoff-session$/m)
  assert.match(patch, /^\s*language: ru$/m)
  assert.deepEqual(Object.keys(manifest.scripts).sort(), ['build', 'check-dist', 'lint', 'test', 'typecheck', 'verify'])
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.peerDependencies, undefined)
})

test('package declares only the approved DSH support range and ships built assets', () => {
  assert.equal(manifest.engines.dsh, '>=0.2.2-rc.5 <0.3.0')
  const range = manifest.engines.dsh
  const satisfies = value => semver.satisfies(value, range, { includePrerelease: true })
  for (const [v, accepted] of [['0.2.2-rc.4', false], ['0.2.2-rc.5', true], ['0.2.2', true], ['0.2.3', true], ['0.3.0', false]]) {
    assert.equal(satisfies(v), accepted)
  }
  assert.deepEqual(manifest.files.sort(), ['LICENSE', 'README.md', 'cordis.patch.yml', 'dist/', 'icon.svg', 'locale/*.json'])
  const paths = ['LICENSE', 'README.md', 'cordis.patch.yml', 'icon.svg', 'locale/en.json', 'locale/ru.json', ...readdirSync(resolve(root, 'dist')).filter(file => file.endsWith('.js')).map(file => `dist/${file}`)]
  for (const path of paths) assert.ok(statSync(resolve(root, path)).isFile())
  if (process.env.npm_execpath) {
    const proc = spawnSync(process.execPath, [process.env.npm_execpath, 'pack', '--json', '--dry-run', '--ignore-scripts'], { cwd: root, encoding: 'utf8' })
    assert.equal(proc.status, 0, proc.stderr)
    const files = JSON.parse(proc.stdout)[0].files.map(file => file.path)
    for (const path of paths) assert.ok(files.includes(path), path)
    assert.ok(files.every(file => files.includes(file) && !/^(?:src|test|scripts|market)\//u.test(file)))
  }
})

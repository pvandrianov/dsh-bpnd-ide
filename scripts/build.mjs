/**
 * Build the browser bundle: src/client.js plus CodeMirror 6 becomes client.js.
 *
 * esbuild is a platform binary, so this script spawns it with inherited stdio
 * instead of its Node API (the API needs a pipe that a confined environment may
 * refuse). The output keeps the `window.__ModuleLoader__.load` contract DSH
 * reads and leaves `react` to the browser module table.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const isWindows = process.platform === 'win32'
const binary = [
  join(root, 'node_modules', '@esbuild', `${process.platform}-${process.arch}`, isWindows ? 'esbuild.exe' : join('bin', 'esbuild')),
  join(root, 'node_modules', '.bin', isWindows ? 'esbuild.cmd' : 'esbuild'),
].find((candidate) => existsSync(candidate))

if (binary === undefined) {
  console.error('[build] esbuild not found: run `pnpm install` in the plugin directory first')
  process.exit(1)
}

const result = spawnSync(binary, [
  join(root, 'src', 'client.js'),
  '--bundle',
  '--format=iife',
  '--platform=browser',
  '--target=chrome110',
  '--minify',
  '--legal-comments=none',
  '--banner:js=/** dsh-bpnd-ide client bundle. Built from src/client.js by scripts/build.mjs; do not edit. */',
  '--log-level=warning',
  `--outfile=${join(root, 'client.js')}`,
], { cwd: root, stdio: 'inherit' })

process.exit(result.status ?? 1)

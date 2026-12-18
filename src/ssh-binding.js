/**
 * Project-local SSH binding mirror: `<workspace>/.bpnd-ide/workspace.json`.
 *
 * The file holds only connection ids, the chosen roots and timestamps: the
 * profiles and keys stay in `~/.dsh/bpnd-ide/ssh`. Version 1 stored one object
 * under `ssh`; version 2 stores a list, and a v1 file is read as a one-entry
 * list. Project access is authorized by the host-managed attachment list in
 * `connections.json`, not by this mirror alone.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const BINDING_DIR = '.bpnd-ide'
export const BINDING_FILE = 'workspace.json'

/** Shape of a connection id, the same one the SSH host accepts. */
export const CONNECTION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/u

function bindingFile(workspaceBase) {
  return join(workspaceBase, BINDING_DIR, BINDING_FILE)
}

/** Normalize a parsed binding document to `{ version: 2, ssh: [...] }`. */
export function normalizeBinding(parsed) {
  const value = parsed && typeof parsed === 'object' ? parsed : {}
  const source = Array.isArray(value.ssh)
    ? value.ssh
    : (value.ssh && typeof value.ssh === 'object' ? [value.ssh] : [])
  const seen = new Set()
  const ssh = []
  for (const item of source) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.connectionId !== 'string' || !CONNECTION_ID_RE.test(item.connectionId)) continue
    if (seen.has(item.connectionId)) continue
    seen.add(item.connectionId)
    ssh.push({
      connectionId: item.connectionId,
      root: typeof item.root === 'string' ? item.root.slice(0, 1024) : '',
      attachedAt: typeof item.attachedAt === 'string' ? item.attachedAt : '',
    })
  }
  return { version: 2, ssh }
}

/** Read the binding of one workspace; a missing or broken file is empty. */
export async function readBinding(workspaceBase) {
  try {
    return normalizeBinding(JSON.parse(await readFile(bindingFile(workspaceBase), 'utf8')))
  } catch {
    return { version: 2, ssh: [] }
  }
}

/** Replace the binding list atomically, creating `.bpnd-ide` when needed. */
export async function writeBinding(workspaceBase, ssh) {
  const dir = join(workspaceBase, BINDING_DIR)
  const file = bindingFile(workspaceBase)
  await mkdir(dir, { recursive: true })
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temporary, JSON.stringify({ version: 2, ssh }, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
}

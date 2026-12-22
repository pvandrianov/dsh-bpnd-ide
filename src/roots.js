/**
 * Pure helpers for the attached-folder registry (M9).
 *
 * Kept free of fs and Cordis so the host command and the probe tests share the
 * same rules; existence, canonical paths and permissions are checked in index.js.
 */
import { isAbsolute, sep } from 'node:path'

/** Maximum number of attached folders. */
export const MAX_ROOTS = 20

/** Alias grammar used both in the UI and in `@ext/<alias>/...` tokens. */
export const ALIAS_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/u

/** Entry id grammar: short, stable and safe in a Map key. */
export const ROOT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/u

/** Compare two absolute paths the way the platform does. */
export function samePath(left, right) {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

/** Whether `candidate` is `base` or lies below it. */
export function insidePath(candidate, base) {
  if (samePath(candidate, base)) return true
  const prefix = process.platform === 'win32'
    ? `${base.toLowerCase()}${sep}`
    : `${base}${sep}`
  const value = process.platform === 'win32' ? candidate.toLowerCase() : candidate
  return value.startsWith(prefix)
}

/**
 * Derive an alias from a folder name: lowercase ASCII letters, digits, `_` and
 * `-`; anything else (including non-Latin names) collapses to `root`.
 */
export function aliasFromName(name) {
  const cleaned = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32)
  return ALIAS_RE.test(cleaned) ? cleaned : 'root'
}

/** Return `base`, `base-2`, `base-3`, … until the alias is unused. */
export function uniqueAlias(base, used) {
  if (!used.has(base)) return base
  const stem = base.slice(0, 28)
  for (let index = 2; index <= 100; index += 1) {
    const candidate = `${stem}-${index}`
    if (!used.has(candidate)) return candidate
  }
  return `${stem}-${Date.now().toString(36)}`
}

/** Keep valid unique entries from one persisted list. */
function normalizeRootList(data) {
  if (!Array.isArray(data)) return []
  const roots = []
  const ids = new Set()
  const aliases = new Set()
  const paths = new Set()
  for (const item of data.slice(0, MAX_ROOTS)) {
    if (item === null || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id : ''
    const alias = typeof item.alias === 'string' ? item.alias : ''
    const path = typeof item.path === 'string' ? item.path : ''
    if (!ROOT_ID_RE.test(id) || !ALIAS_RE.test(alias)) continue
    if (path === '' || path.includes('\u0000') || !isAbsolute(path)) continue
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (ids.has(id) || aliases.has(alias) || paths.has(key)) continue
    ids.add(id)
    aliases.add(alias)
    paths.add(key)
    roots.push({ id, alias, path, writable: item.writable === true })
  }
  return roots
}

/**
 * Parse one persisted JSON list. Bad entries are dropped rather than throwing,
 * so a hand-edited profile cannot break the panel.
 * @param text - the `Config.roots` string or one project's list.
 * @returns entries with `{ id, alias, path, writable }`.
 */
export function parseRoots(text) {
  if (typeof text !== 'string' || text.trim() === '') return []
  try {
    return normalizeRootList(JSON.parse(text))
  } catch {
    return []
  }
}

/**
 * Parse the profile roots store. Version 1 was one profile-wide array; version
 * 2 keeps a list per project. A legacy list is returned separately so the Host
 * can assign it to the first project that uses the panel, never broadcast it.
 * @param text - contents of the profile `roots.json`.
 * @returns `{ projects, legacy }` with valid entries only.
 */
export function parseRootsStore(text) {
  const result = { projects: {}, legacy: [] }
  if (typeof text !== 'string' || text.trim() === '') return result
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return result
  }
  if (Array.isArray(data)) {
    result.legacy = normalizeRootList(data)
    return result
  }
  if (data === null || typeof data !== 'object' || data.version !== 2
    || data.projects === null || typeof data.projects !== 'object' || Array.isArray(data.projects)) {
    return result
  }
  for (const [key, value] of Object.entries(data.projects)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (key.trim() === '' || !Array.isArray(value)) continue
    const roots = normalizeRootList(value)
    if (roots.length > 0) result.projects[key] = roots
  }
  return result
}

/** Serialize the public shape written back to the profile. */
export function serializeRoots(roots) {
  return JSON.stringify(roots.map(({ id, alias, path, writable }) => ({ id, alias, path, writable })))
}

/** The most specific attached root that contains a canonical path. */
export function findRoot(roots, candidate) {
  let found
  for (const root of roots) {
    if (!insidePath(candidate, root.path)) continue
    if (found === undefined || root.path.length > found.path.length) found = root
  }
  return found
}

/**
 * The model-facing list of attached folders. Absolute paths are spelled out so
 * the model can pass them to file tools; aliases power `@ext/<alias>/...`.
 */
export function rootsPrompt(roots) {
  if (roots.length === 0) {
    return 'No external folders are currently attached to the BPND IDE panel.'
  }
  const lines = roots.map((root) => {
    const access = root.writable ? 'read-write' : 'read-only'
    const suffix = root.available === false ? ', currently unavailable' : ''
    return `- \`${root.alias}\` — \`${root.path}\` — ${access}${suffix}`
  })
  return [
    'The BPND IDE panel can attach external folders as extra roots. Currently attached folders:',
    ...lines,
    'In file tools use the absolute path of the folder. Chat tokens of the form `@ext/<alias>/<relative path>#L...` refer to these roots; resolve them with this list, never as workspace-relative paths. A token `@ext/<alias>` or `@ext/<alias>/` names the attached folder itself; `@ext/<alias>/<relative path>` names a file or folder below it. Read the referenced file or exact line range before acting. Never write, create, rename or delete anything under a read-only attached folder; tell the user it is read-only. The access mode is current and may change between turns. On Windows, shell commands cannot write to attached folders even when access is read-write; write files with `write`/`edit`. Line ranges keep their usual meaning.',
  ].join('\n')
}

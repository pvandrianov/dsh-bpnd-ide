/**
 * Host half of dsh-bpnd-ide.
 *
 * Two duties: the model contract for reference tokens (the core file-reference
 * grammar treats everything up to whitespace as a path, so `@path#L10:5-L12:3`
 * needs its own explanation), and the user-settings schema the panel reads and
 * writes through the Host settings service.
 *
 * File creation rides the human-command registry: the browser has no generic
 * Host-call channel for a plugin, while a command handler runs Host-side with
 * the receiving Session. The command is also visible as `/bpnd-ide`; its input
 * is a JSON operation and `recordInput: false` keeps it out of the session log.
 */

import { lstat, mkdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** Services this plugin waits for before applying. */
export const inject = ['systemPrompt']

/** Slash command used by the panel as its Host-call channel. */
const CREATE_COMMAND = 'bpnd-ide'

/** Windows-reserved device names, with or without an extension. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

/**
 * Validate one workspace-root entry name.
 * @param name - proposed file or folder basename.
 * @returns an error code, or undefined when the name is usable.
 */
function entryNameError(name) {
  if (name.length === 0 || name.length > 255) return 'invalid-name'
  if (name === '.' || name === '..') return 'invalid-name'
  if (/[\\/:*?"<>|\u0000-\u001f]/u.test(name)) return 'invalid-name'
  if (/[. ]$/u.test(name)) return 'invalid-name'
  if (RESERVED_NAME.test(name)) return 'invalid-name'
  return undefined
}

/**
 * Validate the optional destination folder path from the panel.
 * @param dir - workspace-relative folder path, or an empty string for the root.
 * @returns an error code, or undefined when the path is usable.
 */
function relativeDirError(dir) {
  if (dir === '') return undefined
  if (isAbsolute(dir) || dir.includes('\\') || /[\u0000-\u001f]/u.test(dir)) return 'invalid-path'
  for (const part of dir.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'invalid-path'
  }
  return undefined
}

/**
 * Whether a canonical path is the workspace root or inside it.
 * @param parent - canonical path to test.
 * @param base - canonical workspace root.
 * @returns true for the root itself and its descendants.
 */
function insideWorkspace(parent, base) {
  if (process.platform === 'win32') {
    const candidate = parent.toLowerCase()
    const root = base.toLowerCase()
    return candidate === root || candidate.startsWith(`${root}${sep}`)
  }
  return parent === base || parent.startsWith(`${base}${sep}`)
}

/**
 * Resolve the receiving Session's workspace root to its canonical form.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @returns the resolved and canonical roots, or undefined without a workspace.
 */
async function workspaceOf(ctx, invocation) {
  let session
  try {
    session = ctx.sessions.get(invocation.agent.id)
  } catch {
    return undefined
  }
  const root = session?.header.cwd
  if (root === undefined) return undefined
  const base = resolve(root)
  try {
    return { base, baseReal: await realpath(base) }
  } catch {
    return undefined
  }
}

/**
 * Resolve one relative folder inside a canonical workspace root.
 * @param baseReal - canonical workspace root.
 * @param dir - workspace-relative folder path, or an empty string for the root.
 * @returns the canonical folder path, or undefined when it is not a directory.
 */
async function resolveParent(baseReal, dir) {
  const candidate = dir === '' ? baseReal : join(baseReal, dir)
  try {
    const real = await realpath(candidate)
    const info = await stat(real)
    return info.isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

/**
 * Split one workspace-relative target into its parent folder and basename.
 * @param path - `/`-joined path from the panel.
 * @returns the parent-relative folder and basename, or undefined when unusable.
 */
function relativePathParts(path) {
  if (path === '' || path.includes('\\') || isAbsolute(path) || /[\u0000-\u001f]/u.test(path)) return undefined
  const parts = path.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return undefined
  const name = parts.pop()
  return { dir: parts.join('/'), name }
}

/**
 * Create one file or folder under the receiving Session's workspace root or one
 * of its folders. Node fs is used because `ctx.fs` exposes no directory creation
 * and its write target must already resolve; the basename, the normalized
 * folder path, and a realpath containment check keep the target inside the
 * workspace, including through symlinks.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON create operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function createEntry(ctx, invocation, request) {
  const kind = request?.kind
  const name = typeof request?.name === 'string' ? request.name : ''
  const dir = typeof request?.dir === 'string' ? request.dir : ''
  if ((kind !== 'file' && kind !== 'folder') || entryNameError(name) !== undefined) {
    return { kind: 'error', text: 'invalid-name' }
  }
  if (relativeDirError(dir) !== undefined) return { kind: 'error', text: 'invalid-path' }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const parentReal = await resolveParent(workspace.baseReal, dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insideWorkspace(parentReal, workspace.baseReal)) return { kind: 'error', text: 'invalid-path' }
  const target = join(parentReal, name)
  if (dirname(target) !== parentReal) return { kind: 'error', text: 'invalid-path' }
  try {
    if (kind === 'folder') await mkdir(target)
    else await writeFile(target, '', { flag: 'wx' })
  } catch (error) {
    if (error?.code === 'EEXIST') return { kind: 'error', text: 'exists' }
    console.warn('[bpnd-ide] create failed:', error)
    return { kind: 'error', text: 'create-failed' }
  }
  return { kind: 'success', text: 'created' }
}

/**
 * Delete one file or folder inside the receiving Session's workspace. A symlink
 * is unlinked itself (never followed); a real directory is removed recursively.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON delete operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function deleteEntry(ctx, invocation, request) {
  const parts = relativePathParts(typeof request?.path === 'string' ? request.path : '')
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const parentReal = await resolveParent(workspace.baseReal, parts.dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insideWorkspace(parentReal, workspace.baseReal)) return { kind: 'error', text: 'invalid-path' }
  const target = join(parentReal, parts.name)
  if (dirname(target) !== parentReal) return { kind: 'error', text: 'invalid-path' }
  try {
    const info = await lstat(target)
    if (info.isSymbolicLink() || !info.isDirectory()) await unlink(target)
    else await rm(target, { recursive: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return { kind: 'error', text: 'not-found' }
    console.warn('[bpnd-ide] delete failed:', error)
    return { kind: 'error', text: 'delete-failed' }
  }
  return { kind: 'success', text: 'deleted' }
}

/**
 * Rename one file or folder inside the receiving Session's workspace.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON rename operation.
 * @returns the command result rendered by the dispatching UI.
 */
async function renameEntry(ctx, invocation, request) {
  const oldPath = typeof request?.path === 'string' ? request.path : ''
  const name = typeof request?.name === 'string' ? request.name : ''
  const parts = relativePathParts(oldPath)
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  if (entryNameError(name) !== undefined) return { kind: 'error', text: 'invalid-name' }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const parentReal = await resolveParent(workspace.baseReal, parts.dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insideWorkspace(parentReal, workspace.baseReal)) return { kind: 'error', text: 'invalid-path' }
  const source = join(parentReal, parts.name)
  if (dirname(source) !== parentReal) return { kind: 'error', text: 'invalid-path' }
  const destination = join(parentReal, name)
  if (dirname(destination) !== parentReal) return { kind: 'error', text: 'invalid-name' }
  try {
    await lstat(source)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'rename-failed' }
  }
  if (source === destination) return { kind: 'success', text: 'renamed' }
  // Windows paths compare case-insensitively; a case-only rename has no free
  // destination slot to check, so it skips the probe and renames in place.
  const caseOnly = process.platform === 'win32'
    && source.toLowerCase() === destination.toLowerCase()
    && source !== destination
  if (!caseOnly) {
    try {
      await lstat(destination)
      return { kind: 'error', text: 'exists' }
    } catch (error) {
      if (error?.code !== 'ENOENT') return { kind: 'error', text: 'rename-failed' }
    }
  }
  try {
    await rename(source, destination)
  } catch (error) {
    if (error?.code === 'EEXIST') return { kind: 'error', text: 'exists' }
    console.warn('[bpnd-ide] rename failed:', error)
    return { kind: 'error', text: 'rename-failed' }
  }
  return { kind: 'success', text: 'renamed' }
}

/**
 * Return the logical absolute path of one entry inside the workspace.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent.
 * @param request - parsed JSON path operation.
 * @returns the command result carrying the absolute path as its text.
 */
async function pathEntry(ctx, invocation, request) {
  const parts = relativePathParts(typeof request?.path === 'string' ? request.path : '')
  if (parts === undefined) return { kind: 'error', text: 'invalid-path' }
  const workspace = await workspaceOf(ctx, invocation)
  if (workspace === undefined) return { kind: 'error', text: 'no-workspace' }
  const parentReal = await resolveParent(workspace.baseReal, parts.dir)
  if (parentReal === undefined) return { kind: 'error', text: 'invalid-path' }
  if (!insideWorkspace(parentReal, workspace.baseReal)) return { kind: 'error', text: 'invalid-path' }
  const targetReal = join(parentReal, parts.name)
  try {
    await lstat(targetReal)
  } catch (error) {
    return { kind: 'error', text: error?.code === 'ENOENT' ? 'not-found' : 'path-failed' }
  }
  return { kind: 'success', text: join(workspace.base, parts.dir, parts.name) }
}

/**
 * Dispatch one JSON file action from the panel.
 * @param ctx - host context carrying the Session store.
 * @param invocation - command invocation with the receiving Agent and JSON input.
 * @returns the command result rendered by the dispatching UI.
 */
async function handleCommand(ctx, invocation) {
  let request
  try {
    request = JSON.parse(invocation.rawInput.trim())
  } catch {
    return { kind: 'error', text: 'invalid-request' }
  }
  if (request?.action === 'delete') return deleteEntry(ctx, invocation, request)
  if (request?.action === 'rename') return renameEntry(ctx, invocation, request)
  if (request?.action === 'path') return pathEntry(ctx, invocation, request)
  return createEntry(ctx, invocation, request)
}


/**
 * User settings schema. Fields are volatile: the client writes them live
 * without restarting the plugin. Defaults apply until the user changes one.
 */
let schema
try {
  schema = (await import('@deepseek-ai/schemastery')).default
} catch (error) {
  console.warn('[bpnd-ide] settings schema unavailable; the panel will use browser storage', error)
}

/** Host-backed panel settings: the entry id is `bpnd-ide` in the profile. */
export const Config = schema === undefined ? undefined : schema.object({
  /** Panel zoom, 70%..200%, one decimal. */
  zoom: schema.number().min(0.7).max(2).default(1).volatile(),
  /** Show dotfiles and dot-directories in the workspace tree. */
  showHidden: schema.boolean().default(false).volatile(),
})

/** Prompt text explaining the reference token grammar. */
const REFERENCE_SECTION = [
  'Tokens of the form `@path#L12-L20` name line ranges of that file.',
  'A `:c` suffix narrows that boundary to character c of the line (1-based, counting characters, inclusive);',
  'an omitted column means the start or the end of that line.',
  'The range always belongs to the file in the same token — never to another file or to the workspace.',
  'Read the file (or those lines), then use exactly those characters; do not assume the whole line is the target.',
  '`@"path with spaces"#L12:4-L14:2` quotes a path containing spaces.',
].join(' ')

/**
 * Contribute the reference section to every agent prompt and hide the
 * auto-generated settings form: the panel's own menu edits these settings.
 * @param ctx - host context owning the prompt registry and settings service.
 */
export function apply(ctx) {
  ctx.effect(() => {
    ctx.systemPrompt.section({
      name: 'bpnd-ide:references',
      order: 900,
      text: REFERENCE_SECTION,
    })
  }, 'bpnd-ide: reference grammar section')

  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  // The panel's create actions call this command with a JSON payload. It is a
  // normal slash command so a user can also run it by hand.
  ctx.inject(['commands', 'sessions'], (child) => {
    child.effect(() => child.commands.register({
      name: CREATE_COMMAND,
      description: 'BPND IDE: create a workspace file or folder',
      recordInput: false,
      handler: (invocation) => handleCommand(child, invocation),
    }), 'bpnd-ide: create command')
  })
}

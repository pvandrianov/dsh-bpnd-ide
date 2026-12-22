/**
 * Opt-in diagnostic log for the BPND IDE plugin.
 *
 * The ring is deliberately synchronous: when DSH disappears abruptly the last
 * line written before the exit is often the only clue. Debug is off by default;
 * nothing in this module touches the disk until configureDebug(true) is called.
 *
 * All strings pass through the same redaction as the agent command log. Callers
 * must still pass metadata (ids, durations, sizes, stages) rather than file
 * contents, commands or credentials.
 */
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { getHeapStatistics } from 'node:v8'
import { redactOutputText } from './secret-redaction.js'

const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_FILES = 12
const MAX_STRING = 4000
const MAX_ITEMS = 24
const MAX_CLIENT_ENTRIES = 400
const HEARTBEAT_MS = 5000
const FILE_PREFIX = 'bpnd-debug-'
const FILE_SUFFIX = '.log'
const LEVELS = new Set(['debug', 'info', 'warn', 'error'])

const state = {
  enabled: false,
  dir: '',
  file: '',
  runId: '',
  seq: 0,
  part: 0,
  bytes: 0,
  dropped: 0,
  error: '',
  warned: false,
  lastClientAt: 0,
  timer: undefined,
  lastTickAt: 0,
  lastCpu: undefined,
}
let statsProvider

/** Register a cheap, content-free counters callback for the host heartbeat. */
export function setDebugStatsProvider(provider) {
  statsProvider = typeof provider === 'function' ? provider : undefined
}

function debugDirectory() {
  const override = process.env.BPND_IDE_DEBUG_DIR
  if (typeof override === 'string' && override !== '') return override
  return join(homedir(), '.dsh', 'bpnd-ide', 'debug')
}

function clip(text, max = MAX_STRING) {
  const value = String(text)
  let safe
  try { safe = redactOutputText(value) } catch { safe = value }
  return safe.length > max ? `${safe.slice(0, max)}…[+${safe.length - max} chars]` : safe
}

function clean(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value)
  }
  if (typeof value === 'bigint') return `${value.toString()}n`
  if (typeof value === 'string') return clip(value)
  if (typeof value !== 'object') return undefined
  if (depth >= 4) return '[depth]'
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ITEMS).map((item) => clean(item, depth + 1, seen) ?? null)
    }
    if (value instanceof Error) {
      return {
        name: clip(value.name || 'Error', 120),
        message: clip(value.message || '', 1200),
        code: typeof value.code === 'string' || typeof value.code === 'number' ? value.code : undefined,
        stack: clip(value.stack || '', 5000),
      }
    }
    const out = {}
    let count = 0
    for (const [key, item] of Object.entries(value)) {
      if (count >= 40) break
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      const next = clean(item, depth + 1, seen)
      if (next !== undefined) {
        out[clip(key, 80)] = next
        count += 1
      }
    }
    return out
  } finally {
    seen.delete(value)
  }
}

function prune() {
  try {
    const names = readdirSync(state.dir)
      .filter((name) => name.startsWith(FILE_PREFIX) && name.endsWith(FILE_SUFFIX))
      .map((name) => {
        const file = join(state.dir, name)
        let mtime = 0
        try { mtime = statSync(file).mtimeMs } catch { /* raced with another rotation */ }
        return { file, mtime }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const item of names.slice(MAX_FILES - 1)) {
      try { unlinkSync(item.file) } catch { /* retain diagnostics over cleanup */ }
    }
  } catch { /* directory may not exist yet */ }
}

function openNextFile() {
  mkdirSync(state.dir, { recursive: true })
  state.part += 1
  prune()
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
  const name = `${FILE_PREFIX}${stamp}-${process.pid}-${state.runId}-${state.part}${FILE_SUFFIX}`
  state.file = join(state.dir, name)
  state.bytes = 0
}

function writeEntry(entry) {
  if (!state.enabled) return false
  try {
    if (state.file === '' || state.bytes >= MAX_FILE_BYTES) openNextFile()
    const line = `${JSON.stringify(entry)}\n`
    appendFileSync(state.file, line, { encoding: 'utf8', mode: 0o600 })
    state.bytes += Buffer.byteLength(line)
    return true
  } catch (error) {
    state.error = clip(error?.message ?? error, 300)
    if (!state.warned) {
      state.warned = true
      console.warn('[bpnd-ide] debug log write failed:', state.error)
    }
    return false
  }
}

/** Whether the opt-in debug sink is currently writing. */
export function debugEnabled() {
  return state.enabled
}

/** Machine-readable status for the settings UI and diagnostics. */
export function debugStatus() {
  return {
    enabled: state.enabled,
    dir: state.dir,
    file: state.file,
    runId: state.runId,
    entries: state.seq,
    dropped: state.dropped,
    error: state.error || undefined,
    lastClientAt: state.lastClientAt || undefined,
  }
}

function heartbeat() {
  if (!state.enabled) return
  const now = performance.now()
  const lagMs = Math.max(0, now - state.lastTickAt - HEARTBEAT_MS)
  state.lastTickAt = now
  const memory = process.memoryUsage()
  const cpu = process.cpuUsage(state.lastCpu)
  state.lastCpu = process.cpuUsage()
  let resources
  try {
    const counts = {}
    for (const name of process.getActiveResourcesInfo?.() ?? []) counts[name] = (counts[name] ?? 0) + 1
    resources = counts
  } catch { /* optional diagnostic */ }
  debugLog('host.heartbeat', {
    eventLoopLagMs: Math.round(lagMs),
    uptimeSec: Math.round(process.uptime()),
    rssMb: Math.round(memory.rss / 1048576),
    heapUsedMb: Math.round(memory.heapUsed / 1048576),
    heapTotalMb: Math.round(memory.heapTotal / 1048576),
    externalMb: Math.round(memory.external / 1048576),
    arrayBuffersMb: Math.round(memory.arrayBuffers / 1048576),
    cpuUserMs: Math.round(cpu.user / 1000),
    cpuSystemMs: Math.round(cpu.system / 1000),
    resources,
    clientQuietMs: state.lastClientAt === 0 ? undefined : Date.now() - state.lastClientAt,
    plugin: (() => {
      try { return statsProvider?.() } catch (error) { return { error: clip(error?.message ?? error, 200) } }
    })(),
  }, 'debug')
}

/**
 * Enable or disable the sink. Enabling is idempotent: reloading the page does
 * not rotate a file that the current Host process is already writing.
 */
export function configureDebug(enabled) {
  const want = enabled === true
  if (want === state.enabled && (!want || state.file !== '')) return debugStatus()
  if (!want) {
    if (state.enabled) debugLog('host.debug.stop', { reason: 'setting-disabled' })
    state.enabled = false
    if (state.timer !== undefined) clearInterval(state.timer)
    state.timer = undefined
    return debugStatus()
  }
  state.enabled = true
  state.dir = debugDirectory()
  state.runId = randomUUID().slice(0, 8)
  state.file = ''
  state.seq = 0
  state.part = 0
  state.bytes = 0
  state.dropped = 0
  state.error = ''
  state.warned = false
  state.lastClientAt = Date.now()
  state.lastTickAt = performance.now()
  state.lastCpu = process.cpuUsage()
  try {
    mkdirSync(state.dir, { recursive: true })
  } catch (error) {
    state.error = clip(error?.message ?? error, 300)
    console.warn('[bpnd-ide] debug log directory failed:', state.error)
    state.enabled = false
    return debugStatus()
  }
  debugLog('host.debug.start', {
    pid: process.pid,
    ppid: process.ppid,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cwd: process.cwd(),
    execArgv: process.execArgv,
    heapLimitMb: Math.round((getHeapStatistics().heap_size_limit ?? 0) / 1048576) || undefined,
  })
  state.timer = setInterval(heartbeat, HEARTBEAT_MS)
  state.timer.unref?.()
  return debugStatus()
}

/** Append one host event. Never throws into its caller. */
export function debugLog(event, data = {}, level = 'info') {
  if (!state.enabled) return
  try {
    state.seq += 1
    writeEntry({
      ts: new Date().toISOString(),
      seq: state.seq,
      side: 'host',
      pid: process.pid,
      level: LEVELS.has(level) ? level : 'info',
      event: clip(event, 120),
      data: clean(data) ?? {},
    })
  } catch { /* debug must never affect application behavior */ }
}

/** Append an error plus bounded, redacted stack without leaking payloads. */
export function debugError(event, error, data = {}) {
  debugLog(event, { ...data, error: clean(error) }, 'error')
}

/** Accept a bounded batch sent by the browser logger. */
export function ingestClientDebug(entries) {
  if (!state.enabled || !Array.isArray(entries)) return { accepted: 0, enabled: state.enabled }
  let accepted = 0
  for (const item of entries.slice(0, MAX_CLIENT_ENTRIES)) {
    if (item === null || typeof item !== 'object') continue
    const event = typeof item.event === 'string' ? item.event.slice(0, 120) : 'client.unknown'
    const ts = typeof item.ts === 'string' && Number.isFinite(Date.parse(item.ts)) ? item.ts : new Date().toISOString()
    const seq = Number.isFinite(Number(item.seq)) ? Number(item.seq) : undefined
    const level = LEVELS.has(item.level) ? item.level : 'info'
    const data = clean(item.data) ?? {}
    if (item.boot !== undefined) data.boot = clip(item.boot, 80)
    const wrote = writeEntry({
      ts,
      receivedAt: new Date().toISOString(),
      seq,
      side: 'client',
      level,
      event,
      data,
    })
    if (wrote) accepted += 1
  }
  if (accepted > 0 || entries.length > 0) state.lastClientAt = Date.now()
  return { accepted, enabled: state.enabled }
}

/**
 * Reset process-local state for tests. Production code never calls this.
 */
export function resetDebugForTests() {
  if (state.timer !== undefined) clearInterval(state.timer)
  state.enabled = false
  state.dir = ''
  state.file = ''
  state.runId = ''
  state.seq = 0
  state.part = 0
  state.bytes = 0
  state.dropped = 0
  state.error = ''
  state.warned = false
  state.lastClientAt = 0
  state.timer = undefined
  statsProvider = undefined
}

export const __debugInternals = { MAX_FILE_BYTES, MAX_FILES, HEARTBEAT_MS }

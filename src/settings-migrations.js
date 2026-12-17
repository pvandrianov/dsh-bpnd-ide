/**
 * Versioned migrations of the Host-backed panel settings.
 *
 * The Host keeps one config object per profile, and a user may update the plugin
 * across several releases at once. Migrations are therefore ordered steps from
 * the stored schema version up to the current one, exactly like a database.
 *
 * Rules:
 * - a step only changes the fields it owns, so unknown keys of a newer version
 *   survive a rollback untouched;
 * - steps are pure functions of the config, which makes them testable without a
 *   browser (see scripts/test-migrations.mjs);
 * - a config written by a newer schema is never downgraded.
 */

/** Current schema version; bump it when the config shape changes. */
export const SETTINGS_SCHEMA_VERSION = 2

/** Zoom fields, clamped to the range the panel supports. */
const ZOOM_FIELDS = ['zoom', 'treeZoom', 'contentZoom', 'menuZoom']
const DOCK_ZOOM_FIELDS = ['terminalContentZoom', 'agentContentZoom']

/**
 * Theme ids that were renamed over time. Unknown ids are left alone: they may
 * belong to a newer version, and the client normalizer handles them on read.
 */
const THEME_RENAMES = {
  // The first flat artwork was renamed to `pastel`.
  contrast: 'pastel',
  // The monochrome outline variants A and B were dropped; C stays.
  'contrast-a': 'contrast-c',
  'contrast-b': 'contrast-c',
}

/** Clamp one zoom value to 50%..200% with one decimal, or fall back to 100%. */
function zoomValue(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 1
  return Math.min(2, Math.max(0.5, Math.round(number * 10) / 10))
}

/** Ordered migration steps; `to` is the version produced by the step. */
const STEPS = [
  {
    to: 1,
    run(config) {
      const next = { ...config }
      if (typeof next.iconTheme === 'string' && THEME_RENAMES[next.iconTheme] !== undefined) {
        next.iconTheme = THEME_RENAMES[next.iconTheme]
      }
      for (const key of ZOOM_FIELDS) {
        if (next[key] !== undefined) next[key] = zoomValue(next[key])
      }
      // Only normalize a value that exists: defaults belong to the schema, so an
      // empty config must not gain fields just by being migrated.
      if (next.showHidden !== undefined && typeof next.showHidden !== 'boolean') {
        next.showHidden = next.showHidden === true || next.showHidden === 'true'
      }
      return next
    },
  },
  {
    to: 2,
    run(config) {
      const next = { ...config }
      for (const key of DOCK_ZOOM_FIELDS) {
        if (next[key] !== undefined) next[key] = zoomValue(next[key])
      }
      return next
    },
  },
]

/**
 * Migrate one stored config to the current schema version.
 * @param config - the config object read from the Host, possibly from an older release.
 * @returns the migrated config, the resulting version and whether anything changed.
 */
export function migrateSettings(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const stored = Number.isInteger(source.schemaVersion) ? source.schemaVersion : 0
  let current = source
  let version = stored
  for (const step of STEPS) {
    if (step.to <= version) continue
    current = step.run(current)
    version = step.to
  }
  const migrated = current === source ? { ...source } : current
  if (version !== stored) migrated.schemaVersion = version
  return { config: migrated, version, changed: version !== stored }
}

/**
 * Write operations for one migration result: only the fields that differ are
 * sent to the Host, so unrelated values (and foreign keys) are never touched.
 * @param before - the stored config.
 * @param after - the migrated config.
 * @returns `{ op: 'set', path, value }` entries for the settings form.
 */
export function migrationOps(before, after) {
  const ops = []
  for (const key of Object.keys(after)) {
    if (key === 'schemaVersion') continue
    if (before[key] !== after[key]) {
      ops.push({ op: 'set', path: [key], value: after[key] })
    }
  }
  if (after.schemaVersion !== before.schemaVersion) {
    ops.push({ op: 'set', path: ['schemaVersion'], value: after.schemaVersion })
  }
  return ops
}

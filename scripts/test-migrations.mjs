/**
 * Tests for the settings schema migrations.
 *
 * Run with `pnpm test`. The fixtures mirror real configs from past releases,
 * including the case that matters most: a user who skipped several updates and
 * arrives with an old config in one hop.
 */

import assert from 'node:assert/strict'
import { migrateSettings, migrationOps, SETTINGS_SCHEMA_VERSION } from '../src/settings-migrations.js'

let failures = 0

function check(name, fn) {
  try {
    fn()
    console.log('ok   ' + name)
  } catch (error) {
    failures += 1
    console.log('FAIL ' + name)
    console.log('     ' + error.message)
  }
}

check('legacy flat theme id becomes pastel', () => {
  const result = migrateSettings({ zoom: 1, iconTheme: 'contrast' })
  assert.equal(result.config.iconTheme, 'pastel')
  assert.equal(result.config.schemaVersion, SETTINGS_SCHEMA_VERSION)
  assert.equal(result.changed, true)
})

check('dropped contrast variants map to the remaining one', () => {
  assert.equal(migrateSettings({ iconTheme: 'contrast-a' }).config.iconTheme, 'contrast-c')
  assert.equal(migrateSettings({ iconTheme: 'contrast-b' }).config.iconTheme, 'contrast-c')
})

check('zoom values are clamped and rounded', () => {
  const result = migrateSettings({
    zoom: 5, treeZoom: 0.37, contentZoom: 'abc', menuZoom: 1.26,
    terminalContentZoom: 3, agentContentZoom: '0.74',
  })
  assert.equal(result.config.zoom, 2)
  assert.equal(result.config.treeZoom, 0.5)
  assert.equal(result.config.contentZoom, 1)
  assert.equal(result.config.menuZoom, 1.3)
  assert.equal(result.config.terminalContentZoom, 2)
  assert.equal(result.config.agentContentZoom, 0.7)
})

check('unknown keys survive untouched', () => {
  const future = { iconTheme: 'vscode', futureField: { nested: true } }
  const result = migrateSettings(future)
  assert.deepEqual(result.config.futureField, { nested: true })
})

check('a config from a newer release is not downgraded', () => {
  const future = { schemaVersion: 99, iconTheme: 'pastel' }
  const result = migrateSettings(future)
  assert.deepEqual(result.config, future)
  assert.equal(result.changed, false)
  assert.deepEqual(migrationOps(future, result.config), [])
})

check('an already migrated config is a no-op', () => {
  const first = migrateSettings({ iconTheme: 'contrast', zoom: 1 })
  const second = migrateSettings(first.config)
  assert.deepEqual(second.config, first.config)
  assert.equal(second.changed, false)
  assert.deepEqual(migrationOps(first.config, second.config), [])
})

check('only changed fields reach the Host', () => {
  const before = { iconTheme: 'contrast-a', zoom: 1, showHidden: true }
  const result = migrateSettings(before)
  const ops = migrationOps(before, result.config)
  assert.deepEqual(ops, [
    { op: 'set', path: ['iconTheme'], value: 'contrast-c' },
    { op: 'set', path: ['schemaVersion'], value: SETTINGS_SCHEMA_VERSION },
  ])
})

check('an empty config gets only the schema version', () => {
  const result = migrateSettings({})
  assert.equal(result.config.schemaVersion, SETTINGS_SCHEMA_VERSION)
  assert.deepEqual(migrationOps({}, result.config), [
    { op: 'set', path: ['schemaVersion'], value: SETTINGS_SCHEMA_VERSION },
  ])
})

check('broken input does not throw', () => {
  assert.equal(migrateSettings(null).version, SETTINGS_SCHEMA_VERSION)
  assert.equal(migrateSettings(undefined).version, SETTINGS_SCHEMA_VERSION)
  assert.equal(migrateSettings('oops').version, SETTINGS_SCHEMA_VERSION)
})

if (failures > 0) {
  console.log('\n' + failures + ' check(s) failed')
  process.exit(1)
}
console.log('\nall checks passed')

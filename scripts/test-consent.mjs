import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bpnd-consent-'))
const profile = join(home, 'profiles', 'test')
const entry = join(profile, 'node_modules', 'dsh-bpnd-ide')
process.env.DSH_HOME = home
process.env.DSH_PROFILE_DIR = profile

let clock = Date.now()
async function addOperation(name, text) {
  const dir = join(profile, '.plugin-manager', 'logs', name)
  await mkdir(dir, { recursive: true })
  const log = join(dir, 'pnpm.log')
  await writeFile(log, text, 'utf8')
  clock += 1000
  await utimes(log, new Date(clock), new Date(clock))
}

try {
  await mkdir(entry, { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-test', private: true }), 'utf8')
  await addOperation('operation-first', 'dependencies:\n+ dsh-bpnd-ide 0.73.0\n')

  const { __internals } = await import('../src/ssh-host.js')
  const {
    ownPackage,
    resolveProfileDir,
    latestInstallOperation,
    computeInstallIdentity,
    resetInstallIdentityCache,
    consentSatisfied,
    readConsent,
    acceptConsent,
    authorizedKeyAddition,
  } = __internals

  // Installed package and profile are found without the Host environment.
  const pkg = await ownPackage()
  assert.equal(pkg.name, 'dsh-bpnd-ide')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/u)
  assert.equal(await resolveProfileDir(), profile)
  assert.match(await latestInstallOperation(profile, pkg.name), /^operation-first:/u)

  // A fresh install has no consent; accepting writes the installation identity.
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, true)
  await acceptConsent()
  const accepted = await readConsent()
  assert.equal(accepted.required, false)
  assert.equal(accepted.version, 2)
  assert.ok(accepted.acceptedAt !== '')
  const doc = JSON.parse(await readFile(join(home, 'bpnd-ide', 'ssh', 'consent.json'), 'utf8'))
  assert.equal(doc.version, 2)
  assert.equal(doc.profiles[profile].installId, (await computeInstallIdentity()).installId)

  // Ordinary restart: same installation, no new prompt.
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, false)

  // Installing another package (even one whose name starts like ours) does not
  // count as our reinstall.
  await addOperation('operation-other', 'dependencies:\n+ dsh-bpnd-ide-extra 1.0.0\n+ other-plugin 2.0.0\n')
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, false)

  // Reinstall of the same version: a new operation that names our package.
  await addOperation('operation-reinstall', 'dependencies:\n+ dsh-bpnd-ide 0.73.0\n')
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, true)
  await acceptConsent()
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, false)

  // Recreating the profile package entry (reinstall) also resets consent, even
  // if no operation log mentions the package.
  await rm(entry, { recursive: true, force: true })
  await new Promise((resolve) => setTimeout(resolve, 30))
  await mkdir(entry, { recursive: true })
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, true)
  await acceptConsent()
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, false)

  // A different profile has its own record; accepting one does not silently
  // acknowledge an installation in another.
  const otherProfile = join(home, 'profiles', 'other')
  const otherEntry = join(otherProfile, 'node_modules', 'dsh-bpnd-ide')
  await mkdir(otherEntry, { recursive: true })
  await writeFile(join(otherProfile, 'package.json'), JSON.stringify({ name: 'dsh-profile-other' }), 'utf8')
  process.env.DSH_PROFILE_DIR = otherProfile
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, true)
  await acceptConsent()
  process.env.DSH_PROFILE_DIR = profile
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, false)
  process.env.DSH_PROFILE_DIR = otherProfile
  resetInstallIdentityCache()
  assert.equal((await readConsent()).required, false)

  // Old consent formats and a consent copied from another installation do not
  // satisfy the current one.
  const current = await computeInstallIdentity()
  assert.equal(consentSatisfied({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }, current), false)
  assert.equal(consentSatisfied({ version: 2, profiles: {} }, current), false)
  assert.equal(consentSatisfied({ version: 2, profiles: { [current.profileDir]: { installId: 'old', acceptedAt: '2026-01-01T00:00:00.000Z' } } }, current), false)
  assert.equal(consentSatisfied({ version: 2, profiles: { [current.profileDir]: { installId: current.installId, acceptedAt: '2026-01-01T00:00:00.000Z' } } }, current), true)

  await writeFile(join(home, 'bpnd-ide', 'ssh', 'consent.json'), JSON.stringify({ version: 1, acceptedAt: '2026-01-01T00:00:00.000Z' }), 'utf8')
  resetInstallIdentityCache()
  process.env.DSH_PROFILE_DIR = profile
  assert.equal((await readConsent()).required, true)

  // Append-only helper: only the suffix is ever added.
  assert.equal(authorizedKeyAddition('', 'ssh-ed25519 BLOB new'), 'ssh-ed25519 BLOB new\n')
  assert.equal(authorizedKeyAddition('ssh-rsa OLD other\n', 'ssh-ed25519 BLOB new'), 'ssh-ed25519 BLOB new\n')
  assert.equal(authorizedKeyAddition('ssh-rsa OLD other', 'ssh-ed25519 BLOB new'), '\nssh-ed25519 BLOB new\n')

  console.log('ok   consent: shown after install/reinstall/update, kept across restarts')
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}

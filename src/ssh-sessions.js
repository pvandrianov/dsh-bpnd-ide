/**
 * SSH sessions block of BPND IDE.
 *
 * The block lives at the bottom of the left sidebar, above the user footer.
 * It manages connection profiles through the host route `/bpnd-ide/ssh`; the
 * profiles and private keys themselves live in `<DSH_HOME>\bpnd-ide\ssh` and
 * never in the panel settings.
 *
 * Step 1a: profiles, key generation/import, connect/disconnect, host key and
 * the first-run consent modal. The remote file tree and terminals come later.
 */

const API = '/bpnd-ide/ssh'
const TOKEN_URL = '/bpnd-ide'
const PREFS_KEY = 'bpnd-ide.ssh.block.v1'
const MCP_AUTH_OPTIONS = [
  ['none', 'mcpAuthNone'],
  ['bearer', 'mcpAuthBearer'],
  ['apikey', 'mcpAuthApiKey'],
  ['basic', 'mcpAuthBasic'],
  ['oauth', 'mcpAuthOAuth'],
]
const MCP_ERROR_KEYS = {
  'mcp-unavailable': 'mcpErrUnavailable',
  'invalid-name': 'mcpErrInvalidName',
  'invalid-url': 'mcpErrInvalidUrl',
  'invalid-auth': 'mcpErrInvalidAuth',
  'invalid-header': 'mcpErrInvalidHeader',
  'invalid-scope': 'mcpErrInvalidScope',
  'invalid-server': 'mcpErrInvalidServer',
  'invalid-request': 'mcpErrInvalidRequest',
  'invalid-session': 'mcpErrInvalidRequest',
  'invalid-response': 'mcpErrInvalidRequest',
  'name-taken': 'mcpErrNameTaken',
  'not-found': 'mcpErrNotFound',
  'secret-required': 'mcpErrSecretRequired',
  'too-many': 'mcpErrTooMany',
  'no-active-chat': 'mcpErrNoActiveChat',
  'not-attached': 'mcpErrNotAttached',
  'oauth-start-failed': 'mcpErrOAuthStart',
  'oauth-unavailable': 'mcpErrOAuthUnavailable',
  'request-failed': 'mcpErrRequest',
}

function readPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (!raw) return { collapsed: false }
    const parsed = JSON.parse(raw)
    return {
      collapsed: parsed && parsed.collapsed === true,
      tab: parsed && parsed.tab === 'mcp' ? 'mcp' : 'ssh',
    }
  } catch {
    return { collapsed: false, tab: 'ssh' }
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function statusInfo(connection, t) {
  const name = connection && typeof connection.state === 'string' ? connection.state : 'idle'
  if (name === 'connected') return { dot: 'on', text: t('sshConnected'), action: 'disconnect', label: t('sshDisconnect') }
  if (name === 'connecting') return { dot: 'busy', text: t('sshConnecting'), action: 'disconnect', label: t('sshCancel') }
  if (name === 'reconnecting') return { dot: 'busy', text: t('sshReconnecting'), action: 'disconnect', label: t('sshCancel') }
  if (name === 'auth-required') return { dot: 'warn', text: t('sshAuthRequired'), action: 'connect', label: t('sshConnect') }
  if (name === 'hostkey') return { dot: 'warn', text: t('sshHostKeyNeeded'), action: 'connect', label: t('sshConnect') }
  if (name === 'error') return { dot: 'err', text: t('sshError'), action: 'connect', label: t('sshRetry') }
  return { dot: '', text: t('sshIdle'), action: 'connect', label: t('sshConnect') }
}

/** The running block's handler; the project tree asks it for the connect dialog. */
let requestConnectHandler = null

/**
 * Open the SSH connect dialog for a connection profile, for example from an
 * SSH session attached to a project after the DSH process restarted.
 * @param {string} connectionId Profile id.
 * @returns {Promise<boolean>} Whether the dialog was opened.
 */
export function requestSshConnect(connectionId) {
  if (typeof connectionId !== 'string' || connectionId === '' || requestConnectHandler === null) {
    return Promise.resolve(false)
  }
  return requestConnectHandler(connectionId)
}

/**
 * Enter in a text field of the add/edit SSH connection dialog submits the
 * same way as its primary button. Buttons, file pickers, links and textareas
 * keep their own Enter behaviour; held keys and IME composition do not submit.
 */
export function isAddDialogSubmitKey(event) {
  if (event === null || typeof event !== 'object') return false
  if (event.key !== 'Enter' || event.isComposing === true || event.repeat === true) return false
  if (event.keyCode === 229) return false
  const target = event.target
  if (target !== null && typeof target === 'object' && typeof target.closest === 'function'
    && target.closest('button, input[type="file"], textarea, a') !== null) {
    return false
  }
  return true
}

/**
 * A connect attempt can end because the user cancelled or replaced it, not
 * because the server refused. Such a result must not open the credentials
 * dialog with a misleading "request failed" error: the user already asked to
 * stop.
 */
export function isCancelledConnectResult(result) {
  return result !== null && typeof result === 'object' && result.error === 'cancelled'
}

/**
 * Restore the shared connect dialog to its idle state. The dialog DOM is
 * reused for every profile, so a cancelled attempt must not leave its
 * "Connecting…" button and disabled Cancel inherited by the next profile.
 */
export function resetConnectDialogControls(elements, translate) {
  if (elements.go !== null && elements.go !== undefined) {
    elements.go.disabled = false
    elements.go.textContent = translate('sshConnect')
  }
  if (elements.bootstrapGo !== null && elements.bootstrapGo !== undefined) {
    elements.bootstrapGo.disabled = false
    elements.bootstrapGo.textContent = translate('sshBootstrapGo')
  }
  if (elements.cancel !== null && elements.cancel !== undefined) elements.cancel.disabled = false
  if (elements.status !== null && elements.status !== undefined) elements.status.textContent = ''
}

/** Whether the shared dialog still shows a busy action although no attempt owns it. */
export function connectDialogLooksStuck(state) {
  return state?.open === true && state?.busy !== true
    && (state?.goDisabled === true || state?.cancelDisabled === true)
}

/**
 * Keep the automatic-prompt mark until the connection has actually connected
 * again (or disappeared). Transient error/reconnecting snapshots must not
 * re-arm the prompt after its dialog was cancelled.
 */
export function prunePromptedConnections(prompted, connections) {
  for (const id of [...prompted]) {
    const known = connections.find((item) => item.id === id)
    if (known === undefined || known.state === 'connected') prompted.delete(id)
  }
}

/**
 * In-flight connect attempts, one token per connection profile. A slow
 * attempt to one host must not disable Connect for every other profile; a
 * cancelled attempt must also not clear a newer attempt's token.
 */
export function createConnectRegistry() {
  const active = new Map()
  let sequence = 0
  return {
    begin(id) {
      if (typeof id !== 'string' || id === '' || active.has(id)) return null
      sequence += 1
      active.set(id, sequence)
      return sequence
    },
    owns(id, token) {
      return active.get(id) === token
    },
    end(id, token) {
      if (active.get(id) === token) active.delete(id)
    },
    cancel(id) {
      active.delete(id)
    },
    busy(id) {
      return typeof id === 'string' && id !== '' && active.has(id)
    },
    clear() {
      active.clear()
    },
  }
}

export function startSshSessions(ctx, translate, trace) {
  if (typeof document === 'undefined' || !document.body) return undefined
  const t = typeof translate === 'function' ? translate : (key) => key
  const debug = (event, data, level = 'debug', urgent = false) => {
    if (typeof trace !== 'function') return
    try { trace(event, data, level, urgent) } catch { /* debug must not affect UI */ }
  }
  const fmt = (text, values) => String(text).replace(/\{(\w+)\}/g, (_, name) => (values[name] === undefined ? '' : String(values[name])))
  const doc = document
  const prefs = readPrefs()
  const state = {
    connections: [],
    consent: { required: false },
    loaded: false,
    mcp: { loaded: false, servers: [], error: '' },
    /** Connections already re-prompted after a dropped password session. */
    prompted: new Set(),
  }
  let token
  let host = null
  let shadow = null
  let headEl = null
  let chevronEl = null
  let countEl = null
  let bodyEl = null
  let listEl = null
  let addDialogEl = null
  let addErrorEl = null
  let addFileBtnEl = null
  let addFileNameEl = null
  let connectDialogEl = null
  let connectTitleEl = null
  let connectLoginRow = null
  let connectLoginEl = null
  let connectPasswordRow = null
  let connectKeyRow = null
  let connectPasswordEl = null
  let connectKeyEl = null
  let connectFileBtnEl = null
  let connectFileNameEl = null
  let connectPassphraseEl = null
  let connectKeyHintEl = null
  let connectErrorEl = null
  let connectStatusEl = null
  let connectGoEl = null
  let connectBootstrapEl = null
  let connectBootstrapLoginEl = null
  let connectBootstrapPasswordEl = null
  let connectBootstrapErrorEl = null
  let connectBootstrapGoEl = null
  let hostkeyDialogEl = null
  let hostkeyTextEl = null
  let hostkeyErrorEl = null
  let deleteDialogEl = null
  let deleteTextEl = null
  let deleteCheckEl = null
  let deleteGoEl = null
  let deleteErrorEl = null
  let pendingDelete = null
  /** Profile being edited in the add/edit dialog; null while adding. */
  let pendingEdit = null
  let activeTab = prefs.tab === 'mcp' ? 'mcp' : 'ssh'
  let addEl = null
  let tabsEl = null
  let titleEl = null
  let sshPaneEl = null
  let mcpPaneEl = null
  let mcpListEl = null
  let mcpDialogEl = null
  let mcpErrorEl = null
  let mcpDeleteDialogEl = null
  let mcpDeleteTextEl = null
  let mcpDeleteErrorEl = null
  let mcpDeleteGoEl = null
  let pendingMcpEdit = null
  let pendingMcpDelete = null
  let mcpSaving = false
  let mcpDeleting = false
  let editHasKey = false
  let connPopEl = null
  let connPopTimer = 0
  let connPopFadeTimer = 0
  let consentEl = null
  let consentErrorEl = null
  let pendingConnect = null
  let pendingHostKey = null
  let pollTimer = 0
  let localeUnsubscribe = null
  let scheduled = false
  let frame = 0
  let disposed = false
  const connectRegistry = createConnectRegistry()

  async function tokenValue() {
    if (token !== undefined) return token
    if (typeof fetch !== 'function') return undefined
    try {
      const response = await fetch(TOKEN_URL, { method: 'GET', cache: 'no-store' })
      if (!response.ok) return undefined
      const data = await response.json()
      if (typeof data?.token !== 'string') return undefined
      token = data.token
      return token
    } catch {
      return undefined
    }
  }

  async function api(action, data) {
    const value = await tokenValue()
    if (value === undefined) return { ok: false, error: 'bridge-unavailable', message: t('sshErrBridge') }
    try {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bpnd-token': value },
        body: JSON.stringify({ action, ...(data === undefined ? {} : data) }),
      })
      if (response.status === 403) {
        token = undefined
        return { ok: false, error: 'forbidden', message: t('sshErrForbidden') }
      }
      let payload
      try {
        const text = await response.text()
        payload = text === '' ? undefined : JSON.parse(text)
      } catch {
        payload = undefined
      }
      if (payload === undefined || typeof payload !== 'object') {
        return {
          ok: false,
          error: 'host-unavailable',
          message: t('sshErrHostUnavailable'),
        }
      }
      return payload
    } catch (error) {
      return { ok: false, error: 'network', message: t('sshErrNetwork') }
    }
  }

  async function mcpApi(request) {
    const value = await tokenValue()
    if (value === undefined) return { ok: false, error: 'mcp-unavailable' }
    try {
      const response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bpnd-token': value },
        body: JSON.stringify({ payload: { action: 'mcp', ...request } }),
      })
      if (response.status === 403) {
        token = undefined
        return { ok: false, error: 'mcp-unavailable' }
      }
      if (!response.ok) return { ok: false, error: 'request-failed' }
      const data = await response.json()
      const result = data?.result
      if (result?.kind === 'error') return { ok: false, error: result.text }
      if (result?.kind !== 'ok' || typeof result.text !== 'string') return { ok: false, error: 'request-failed' }
      try {
        return JSON.parse(result.text)
      } catch {
        return { ok: false, error: 'invalid-response' }
      }
    } catch {
      return { ok: false, error: 'request-failed' }
    }
  }

  function mcpErrorText(result) {
    return t(MCP_ERROR_KEYS[result?.error] ?? 'mcpError')
  }

  function errorText(result) {
    if (!result) return t('sshErrUnknown')
    const reasonMap = {
      auth: 'sshErrAuth',
      hostkey: 'sshErrHostKeyVerify',
      refused: 'sshErrRefused',
      dns: 'sshErrDns',
      timeout: 'sshErrTimeout',
      'key-missing': 'sshErrKeyMissing',
      passphrase: 'sshErrPassphrase',
    }
    if (result.reason && reasonMap[result.reason]) return t(reasonMap[result.reason])
    if (result.platform === 'windows'
      && (result.error === 'key-not-accepted' || result.error === 'key-present-not-accepted')) {
      return t(result.error === 'key-not-accepted'
        ? 'sshErrKeyNotAcceptedWindows'
        : 'sshErrKeyPresentNotAcceptedWindows')
    }
    const codeMap = {
      'bridge-unavailable': 'sshErrBridge',
      forbidden: 'sshErrForbidden',
      'host-unavailable': 'sshErrHostUnavailable',
      busy: 'sshErrBusy',
      active: 'sshErrActive',
      passphrase: 'sshErrPassphrase',
      hostkey: 'sshErrHostKeyVerify',
      'key-missing': 'sshErrKeyMissing',
      'password-required': 'sshErrPasswordRequired',
      auth: 'sshErrAuth',
      'bootstrap-failed': 'sshErrBootstrap',
      'key-not-accepted': 'sshErrKeyNotAccepted',
      'key-present-not-accepted': 'sshErrKeyPresentNotAccepted',
      invalid: 'sshErrInvalid',
      'duplicate-title': 'sshErrDuplicateTitle',
      'confirm-required': 'sshErrConfirm',
      'not-found': 'sshErrNotFound',
      'hostkey-mismatch': 'sshErrHostkeyMismatch',
      'key-exists': 'sshErrKeyExists',
      'keygen-failed': 'sshErrKeygen',
      'connect-failed': 'sshErrConnect',
      network: 'sshErrNetwork',
      'unknown-action': 'sshErrUnknown',
    }
    if (result.error && codeMap[result.error]) return t(codeMap[result.error])
    if (result.message) console.warn('[bpnd-ide] ssh error:', result.message)
    return t('sshErrUnknown')
  }

  function savePrefs() {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch { /* storage can be unavailable */ }
  }

  function showConsent() {
    if (consentEl !== null || state.consent.required !== true) return
    const dialog = doc.createElement('dialog')
    dialog.id = 'bpnd-ide-ssh-consent'
    dialog.style.cssText = [
      'border:1px solid var(--bpnd-dialog-border,rgba(127,127,127,.35))',
      'border-radius:12px',
      'padding:0',
      'width:560px',
      'max-width:calc(100vw - 32px)',
      'background:var(--bpnd-dialog-bg,Canvas)',
      'color:inherit',
      'box-shadow:var(--bpnd-dialog-shadow,0 24px 70px rgba(0,0,0,.55))',
    ].join(';')
    dialog.innerHTML = [
      '<div style="padding:22px 24px 18px">',
      '<div style="font-size:17px;font-weight:600;margin:0 0 12px">' + t('sshConsentTitle') + '</div>',
      '<div style="font-size:13px;line-height:20px;opacity:.85">',
      '<p style="margin:0 0 10px">' + t('sshConsentIntro') + '</p>',
      '<p style="margin:0 0 10px">' + t('sshConsentReinstall') + '</p>',
      '<p style="margin:0 0 10px">' + fmt(t('sshConsentStorage'), { path: '<code style="font-family:ui-monospace,Consolas,monospace">~/.dsh/bpnd-ide/ssh/</code>' }) + '</p>',
      '<p style="margin:0 0 10px">' + t('sshConsentUninstall') + '</p>',
      '<p style="margin:0 0 10px">' + t('sshConsentRights') + '</p>',
      '<p style="margin:0">' + t('sshConsentKeys') + '</p>',
      '</div>',
      '<div class="bpnd-ssh-consent-error" style="min-height:16px;font-size:12px;color:var(--bpnd-error,#d1242f);margin:12px 0 0"></div>',
      '</div>',
      '<div style="display:flex;justify-content:flex-end;padding:0 24px 20px">',
      '<button type="button" class="bpnd-ssh-consent-ok" style="appearance:none;height:32px;padding:0 18px;border-radius:7px;border:1px solid transparent;background:var(--bpnd-primary,#2f6feb);color:#fff;font:inherit;font-size:13px;cursor:pointer">' + t('sshConsentOk') + '</button>',
      '</div>',
    ].join('')
    dialog.addEventListener('cancel', (event) => { event.preventDefault() })
    const ok = dialog.querySelector('.bpnd-ssh-consent-ok')
    if (ok) {
      ok.addEventListener('click', async () => {
        ok.disabled = true
        const result = await api('consent')
        if (!result || result.ok !== true) {
          ok.disabled = false
          const error = dialog.querySelector('.bpnd-ssh-consent-error')
          if (error) error.textContent = errorText(result) || t('sshConsentSaveError')
          return
        }
        state.consent = { required: false }
        consentEl = null
        try { dialog.close() } catch { /* already closed */ }
        dialog.remove()
        void refresh()
      })
    }
    consentEl = dialog
    shadow.append(dialog)
    try {
      dialog.showModal()
    } catch {
      dialog.setAttribute('open', '')
    }
  }

  function closeConsent() {
    if (consentEl === null) return
    try { consentEl.close() } catch { /* already closed */ }
    consentEl.remove()
    consentEl = null
  }

  async function refresh() {
    if (disposed) return
    const result = await api('list')
    if (!result || result.ok !== true) {
      state.loaded = true
      render()
      return
    }
    state.connections = Array.isArray(result.connections) ? result.connections : []
    state.consent = result.consent && typeof result.consent === 'object'
      ? { required: result.consent.required === true }
      : { required: false }
    state.loaded = true
    if (state.consent.required) showConsent()
    else if (consentEl !== null) closeConsent()
    render()
    // A password session cannot reconnect on its own: ask for the password
    // again, once per drop. Do not re-arm the prompt on transient
    // reconnecting/error snapshots after its dialog was cancelled.
    prunePromptedConnections(state.prompted, state.connections)
    if (pendingConnect === null && pendingHostKey === null) {
      const dropped = state.connections.find((item) => item.state === 'auth-required' && !state.prompted.has(item.id))
      if (dropped !== undefined) {
        state.prompted.add(dropped.id)
        openConnectDialog(dropped)
      }
    }
  }

  async function connect(connection, credentials) {
    if (connection.auth === 'key' && credentials.keyContent) {
      const imported = await api('import-key', {
        id: connection.id,
        content: credentials.keyContent,
        passphrase: credentials.passphrase || '',
        replace: true,
      })
      if (!imported || imported.ok !== true) {
        return imported || { ok: false, error: 'invalid', message: t('sshErrInvalid') }
      }
    }
    return await api('connect', {
      id: connection.id,
      user: credentials.user || '',
      password: credentials.password || '',
      passphrase: credentials.passphrase || '',
    })
  }

  function openConnectDialog(connection) {
    if (!connectDialogEl) return
    pendingConnect = { connection, password: '', passphrase: '', keyContent: '' }
    resetConnectControls()
    debug('ui.ssh-connect.dialog-open', {
      connectionId: connection.id,
      state: connection.state,
      auth: connection.auth,
      hasKey: connection.hasKey === true,
      encrypted: connection.encrypted === true,
      busy: connectRegistry.busy(connection.id),
    })
    if (pendingHostKey !== null && pendingHostKey.connection
      && pendingHostKey.connection.id === connection.id) pendingHostKey = null
    connectTitleEl.textContent = fmt(t('sshConnectTo'), { title: connection.title })
    const keyMode = connection.auth === 'key'
    if (connectLoginRow) connectLoginRow.hidden = keyMode
    if (connectLoginEl) connectLoginEl.value = connection.user
    connectPasswordRow.hidden = keyMode
    connectKeyRow.hidden = !keyMode
    connectPasswordEl.value = ''
    connectPassphraseEl.value = ''
    if (connectKeyEl) connectKeyEl.value = ''
    if (connectFileNameEl) connectFileNameEl.textContent = t('sshNoFile')
    connectErrorEl.textContent = ''
    if (connectStatusEl) connectStatusEl.textContent = ''
    hideBootstrap()
    if (connectBootstrapLoginEl) connectBootstrapLoginEl.value = connection.user
    resetPasswordVisibility()
    if (keyMode) {
      connectKeyHintEl.textContent = connection.hasKey
        ? t('sshKeyHintSaved')
        : t('sshKeyHintMissing')
    }
    if (typeof connectDialogEl.showModal === 'function') connectDialogEl.showModal()
    else connectDialogEl.setAttribute('open', '')
    if (!keyMode && connectPasswordEl) connectPasswordEl.focus()
    else if (keyMode && connectPassphraseEl) connectPassphraseEl.focus()
  }

  function resetConnectControls() {
    resetConnectDialogControls({
      go: connectGoEl,
      bootstrapGo: connectBootstrapGoEl,
      cancel: connectDialogEl ? connectDialogEl.querySelector('.c-cancel') : null,
      status: connectStatusEl,
    }, t)
  }

  function closeConnectDialog() {
    if (!connectDialogEl) return
    if (typeof connectDialogEl.close === 'function') connectDialogEl.close()
    else connectDialogEl.removeAttribute('open')
  }

  function cancelConnectDialog() {
    const connection = pendingConnect && pendingConnect.connection
    if (connection && typeof connection.id === 'string') state.prompted.add(connection.id)
    pendingConnect = null
    if (connection && pendingHostKey !== null && pendingHostKey.connection
      && pendingHostKey.connection.id === connection.id) pendingHostKey = null
    closeConnectDialog()
  }

  /** Drop dialog state only for this profile, leaving concurrent attempts alone. */
  function clearPendingConnection(connectionId) {
    if (pendingConnect !== null && pendingConnect.connection
      && pendingConnect.connection.id === connectionId) pendingConnect = null
    if (pendingHostKey !== null && pendingHostKey.connection
      && pendingHostKey.connection.id === connectionId) pendingHostKey = null
  }

  function hideBootstrap() {
    if (connectBootstrapEl) connectBootstrapEl.hidden = true
    if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = ''
    if (connectBootstrapPasswordEl) connectBootstrapPasswordEl.value = ''
  }

  /** Offer the password first-login only after the server rejected our key. */
  function showBootstrapForKeyAuth(connection, result) {
    const rejected = result && (result.reason === 'auth' || result.error === 'auth')
    if (!connection || connection.auth !== 'key' || !rejected) {
      if (connectBootstrapEl) connectBootstrapEl.hidden = true
      return
    }
    if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = ''
    if (connectBootstrapEl) connectBootstrapEl.hidden = false
    if (connectErrorEl) connectErrorEl.textContent = ''
    if (connectBootstrapPasswordEl) connectBootstrapPasswordEl.focus()
  }

  async function submitConnect() {
    const pending = pendingConnect
    if (!pending || !pending.connection) return
    const connection = pending.connection
    const loginValue = connection.auth === 'key' ? '' : (connectLoginEl ? connectLoginEl.value.trim() : '')
    if (connection.auth !== 'key' && loginValue === '') {
      connectErrorEl.textContent = t('sshErrLoginRequired')
      if (connectLoginEl) connectLoginEl.focus()
      return
    }
    const token = connectRegistry.begin(connection.id)
    if (token === null) {
      connectErrorEl.textContent = t('sshErrBusy')
      return
    }
    connectErrorEl.textContent = ''
    hideBootstrap()
    const startedAt = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
    let outcome = 'unknown'
    debug('ui.ssh-connect.submit-start', {
      connectionId: connection.id,
      auth: connection.auth,
      hasKey: connection.hasKey === true,
      encrypted: connection.encrypted === true,
      keyFileSelected: Boolean(connection.auth === 'key' && connectKeyEl && connectKeyEl.files && connectKeyEl.files[0]),
      passphraseEntered: Boolean(connectPassphraseEl && connectPassphraseEl.value !== ''),
    })
    // Show the attempt at once: a wrong password and the host key prompt can
    // take seconds before the host answers.
    if (connectStatusEl) connectStatusEl.textContent = t('sshAttempting')
    if (connectGoEl) {
      connectGoEl.disabled = true
      connectGoEl.textContent = t('sshConnecting')
    }
    const cancelButton = connectDialogEl ? connectDialogEl.querySelector('.c-cancel') : null
    if (cancelButton) cancelButton.disabled = true
    try {
      let keyContent = ''
      if (connection.auth === 'key' && connectKeyEl && connectKeyEl.files && connectKeyEl.files[0]) {
        keyContent = await connectKeyEl.files[0].text()
      }
      const credentials = {
        user: loginValue,
        password: connectPasswordEl ? connectPasswordEl.value : '',
        passphrase: connectPassphraseEl ? connectPassphraseEl.value : '',
        keyContent,
      }
      const result = await connect(connection, credentials)
      if (!connectRegistry.owns(connection.id, token)
        || !pendingConnect || pendingConnect.connection?.id !== connection.id) {
        outcome = 'stale'
        return
      }
      if (result && result.ok === true) {
        outcome = 'ok'
        state.prompted.delete(connection.id)
        clearPendingConnection(connection.id)
        closeConnectDialog()
        await refresh()
        return
      }
      if (result && result.needsHostKey) {
        outcome = 'hostkey'
        pendingConnect = { connection, ...credentials }
        closeConnectDialog()
        openHostKeyDialog(connection, result, credentials)
        return
      }
      if (isCancelledConnectResult(result)) {
        outcome = 'cancelled'
        clearPendingConnection(connection.id)
        closeConnectDialog()
        await refresh()
        return
      }
      connectErrorEl.textContent = errorText(result)
      showBootstrapForKeyAuth(connection, result)
      outcome = result && result.error === 'busy' ? 'busy' : 'error'
    } finally {
      const current = connectRegistry.owns(connection.id, token)
      connectRegistry.end(connection.id, token)
      if (current && pendingConnect && pendingConnect.connection?.id === connection.id) resetConnectControls()
      const now = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
      debug('ui.ssh-connect.submit-end', {
        connectionId: connection.id,
        outcome,
        durationMs: Math.round((now - startedAt) * 10) / 10,
        registryOwnedAfter: current,
      }, outcome === 'error' ? 'warn' : 'debug', true)
    }
  }

  /**
 * First login of a key profile: sign in once with login and password, append the
   * public key to authorized_keys on the server, then reconnect with the key.
   */
  async function submitBootstrap() {
    const pending = pendingConnect
    if (!pending || !pending.connection) return
    const connection = pending.connection
    if (connection.auth !== 'key') return
    const login = connectBootstrapLoginEl ? connectBootstrapLoginEl.value.trim() : ''
    if (login === '') {
      if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = t('sshErrLoginRequired')
      if (connectBootstrapLoginEl) connectBootstrapLoginEl.focus()
      return
    }
    if (/\s/u.test(login)) {
      if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = t('sshErrInvalid')
      if (connectBootstrapLoginEl) connectBootstrapLoginEl.focus()
      return
    }
    const password = connectBootstrapPasswordEl ? connectBootstrapPasswordEl.value : ''
    if (password === '') {
      if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = t('sshErrPasswordRequired')
      if (connectBootstrapPasswordEl) connectBootstrapPasswordEl.focus()
      return
    }
    const token = connectRegistry.begin(connection.id)
    if (token === null) {
      if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = t('sshErrBusy')
      return
    }
    if (connectBootstrapErrorEl) connectBootstrapErrorEl.textContent = ''
    if (connectStatusEl) connectStatusEl.textContent = t('sshBootstrapWorking')
    if (connectBootstrapGoEl) {
      connectBootstrapGoEl.disabled = true
      connectBootstrapGoEl.textContent = t('sshConnecting')
    }
    if (connectGoEl) connectGoEl.disabled = true
    const cancelButton = connectDialogEl ? connectDialogEl.querySelector('.c-cancel') : null
    if (cancelButton) cancelButton.disabled = true
    try {
      const passphrase = connectPassphraseEl ? connectPassphraseEl.value : ''
      const result = await api('bootstrap-key', {
        id: connection.id,
        user: login,
        password,
        passphrase,
      })
      if (!connectRegistry.owns(connection.id, token)
        || !pendingConnect || pendingConnect.connection?.id !== connection.id) return
      if (result && result.ok === true) {
        state.prompted.delete(connection.id)
        clearPendingConnection(connection.id)
        closeConnectDialog()
        await refresh()
        return
      }
      if (connectBootstrapErrorEl) {
        if (result && (result.error === 'auth' || result.reason === 'auth')) {
          connectBootstrapErrorEl.textContent = t('sshErrPassword')
        } else {
          connectBootstrapErrorEl.textContent = errorText(result)
        }
      }
      if (result && (result.error === 'auth' || result.reason === 'auth') && connectBootstrapPasswordEl) {
        connectBootstrapPasswordEl.value = ''
        connectBootstrapPasswordEl.focus()
      }
    } finally {
      const current = connectRegistry.owns(connection.id, token)
      connectRegistry.end(connection.id, token)
      if (current && pendingConnect && pendingConnect.connection?.id === connection.id) resetConnectControls()
    }
  }

  /**
   * Connect immediately when the profile has a stored unencrypted key: no
   * login, password or passphrase is needed. Any failure falls back to the
   * usual dialog (host key confirmation, bootstrap, or another attempt).
   */
  async function requestConnect(connection, anchor) {
    if (!connection || typeof connection.id !== 'string' || connection.id === '') return false
    const quick = connection.auth === 'key' && connection.hasKey === true && connection.encrypted !== true
    if (!quick) {
      openConnectDialog(connection)
      return true
    }
    const token = connectRegistry.begin(connection.id)
    if (token === null) {
      showConnNotice(anchor ?? null, t('sshErrBusy'))
      return false
    }
    let result
    try {
      result = await connect(connection, { user: '', password: '', passphrase: '', keyContent: '' })
      if (!connectRegistry.owns(connection.id, token)) return false
      if (result && result.ok === true) {
        state.prompted.delete(connection.id)
        clearPendingConnection(connection.id)
        await refresh()
        return true
      }
      if (result && result.needsHostKey) {
        openHostKeyDialog(connection, result, { user: '', password: '', passphrase: '', keyContent: '' })
        return true
      }
      if (result && result.error === 'cancelled') {
        clearPendingConnection(connection.id)
        await refresh()
        return false
      }
      if (result && result.error === 'busy') {
        clearPendingConnection(connection.id)
        await refresh()
        showConnNotice(anchor ?? null, t('sshErrBusy'))
        return false
      }
      clearPendingConnection(connection.id)
      openConnectDialog(connection)
      connectErrorEl.textContent = errorText(result)
      showBootstrapForKeyAuth(connection, result)
      return true
    } finally {
      connectRegistry.end(connection.id, token)
    }
  }

  function setEyeState(button, input, visible) {
    input.type = visible ? 'text' : 'password'
    button.setAttribute('aria-pressed', visible ? 'true' : 'false')
    const label = t(visible ? 'sshHidePassword' : 'sshShowPassword')
    button.setAttribute('data-bpnd-tip', label)
    button.setAttribute('aria-label', label)
  }

  function togglePasswordVisibility(button) {
    const input = button.parentElement && button.parentElement.querySelector('input')
    if (!input) return
    setEyeState(button, input, input.type === 'password')
  }

  function resetPasswordVisibility() {
    if (!shadow) return
    for (const button of shadow.querySelectorAll('.pwd-eye')) {
      const input = button.parentElement && button.parentElement.querySelector('input')
      if (input) setEyeState(button, input, false)
    }
  }

  function openHostKeyDialog(connection, result, credentials) {
    if (!hostkeyDialogEl) return
    pendingHostKey = {
      connection,
      result,
      credentials: {
        user: typeof credentials?.user === 'string' ? credentials.user : '',
        password: typeof credentials?.password === 'string' ? credentials.password : '',
        passphrase: typeof credentials?.passphrase === 'string' ? credentials.passphrase : '',
        keyContent: typeof credentials?.keyContent === 'string' ? credentials.keyContent : '',
      },
    }
    const lines = [
      fmt(t('sshHostKeyReported'), { host: connection.host }),
      result.fingerprint || '—',
    ]
    if (result.storedFingerprint) lines.push(fmt(t('sshHostKeyStored'), { fingerprint: result.storedFingerprint }))
    hostkeyTextEl.textContent = lines.join('\n')
    hostkeyErrorEl.textContent = ''
    if (typeof hostkeyDialogEl.showModal === 'function') hostkeyDialogEl.showModal()
    else hostkeyDialogEl.setAttribute('open', '')
    const go = hostkeyDialogEl.querySelector('.hk-go')
    if (go) go.focus()
  }

  function closeHostKeyDialog() {
    if (!hostkeyDialogEl) return
    if (typeof hostkeyDialogEl.close === 'function') hostkeyDialogEl.close()
    else hostkeyDialogEl.removeAttribute('open')
  }

  function cancelHostKeyDialog() {
    const pending = pendingHostKey
    if (pending && pending.connection) clearPendingConnection(pending.connection.id)
    closeHostKeyDialog()
  }

  async function trustHostKey() {
    const pending = pendingHostKey
    if (!pending || !pending.connection) return
    const connection = pending.connection
    const token = connectRegistry.begin(connection.id)
    if (token === null) return
    try {
      const result = pending.result
      const saved = await api('hostkey', {
        id: connection.id,
        fingerprint: result.fingerprint,
        replace: result.storedFingerprint !== '',
      })
      if (!connectRegistry.owns(connection.id, token)) return
      if (!saved || saved.ok !== true) {
        if (hostkeyErrorEl) hostkeyErrorEl.textContent = saved && saved.error === 'hostkey-mismatch' ? t('sshErrHostkeyMismatch') : t('sshErrHostkeySave')
        return
      }
      closeHostKeyDialog()
      const retry = await connect(connection, pending.credentials)
      if (!connectRegistry.owns(connection.id, token)) return
      if (retry && retry.ok === true) {
        state.prompted.delete(connection.id)
        clearPendingConnection(connection.id)
        await refresh()
        return
      }
      if (retry && retry.needsHostKey) {
        openHostKeyDialog(connection, retry, pending.credentials)
        return
      }
      if ((retry && retry.error === 'cancelled') || (retry && retry.error === 'busy')) {
        clearPendingConnection(connection.id)
        await refresh()
        return
      }
      clearPendingConnection(connection.id)
      await refresh()
      openConnectDialog(connection)
      connectErrorEl.textContent = errorText(retry)
      showBootstrapForKeyAuth(connection, retry)
    } finally {
      connectRegistry.end(connection.id, token)
    }
  }

  function openDeleteDialog(connection) {
    if (!deleteDialogEl) return
    pendingDelete = connection
    deleteTextEl.textContent = fmt(t('sshDeleteText'), {
      title: connection.title,
      user: connection.user,
      host: connection.host,
    })
    deleteCheckEl.checked = false
    deleteGoEl.disabled = true
    deleteErrorEl.textContent = ''
    if (typeof deleteDialogEl.showModal === 'function') deleteDialogEl.showModal()
    else deleteDialogEl.setAttribute('open', '')
  }

  function closeDeleteDialog() {
    if (!deleteDialogEl) return
    if (typeof deleteDialogEl.close === 'function') deleteDialogEl.close()
    else deleteDialogEl.removeAttribute('open')
    pendingDelete = null
  }

  function hideConnNotice() {
    if (connPopTimer) {
      window.clearTimeout(connPopTimer)
      connPopTimer = 0
    }
    if (connPopFadeTimer) {
      window.clearTimeout(connPopFadeTimer)
      connPopFadeTimer = 0
    }
    if (connPopEl !== null) {
      connPopEl.remove()
      connPopEl = null
    }
  }

  function fadeOutConnNotice() {
    if (connPopTimer) {
      window.clearTimeout(connPopTimer)
      connPopTimer = 0
    }
    if (connPopEl === null) return
    connPopEl.classList.remove('is-visible')
    if (connPopFadeTimer) window.clearTimeout(connPopFadeTimer)
    const pop = connPopEl
    connPopFadeTimer = window.setTimeout(() => {
      connPopFadeTimer = 0
      if (connPopEl === pop) {
        pop.remove()
        connPopEl = null
      }
    }, 220)
  }

  function showConnNotice(anchor, text) {
    hideConnNotice()
    if (shadow === null) return
    const target = anchor !== null && anchor !== undefined
      && typeof anchor.getBoundingClientRect === 'function' ? anchor : host
    if (target === null) return
    const pop = doc.createElement('div')
    pop.className = 'conn-pop'
    pop.setAttribute('role', 'status')
    pop.textContent = text
    shadow.append(pop)
    const rect = target.getBoundingClientRect()
    const width = 268
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    pop.style.width = width + 'px'
    pop.style.left = left + 'px'
    if (rect.top < 96) {
      pop.style.top = (rect.bottom + 6) + 'px'
    } else {
      pop.style.top = (rect.top - 6) + 'px'
      pop.style.transform = 'translateY(-100%)'
    }
    connPopEl = pop
    void pop.offsetWidth
    pop.classList.add('is-visible')
    connPopTimer = window.setTimeout(fadeOutConnNotice, 4000)
  }

  async function confirmDelete() {
    if (!pendingDelete || !deleteCheckEl.checked) return
    deleteGoEl.disabled = true
    const result = await api('delete', { id: pendingDelete.id, confirm: true })
    if (!result || result.ok !== true) {
      deleteGoEl.disabled = false
      deleteErrorEl.textContent = result && result.error === 'not-found' ? t('sshErrNotFound') : t('sshErrDelete')
      return
    }
    closeDeleteDialog()
    await refresh()
  }

  async function disconnect(connection) {
    if (!connection || typeof connection.id !== 'string' || connection.id === '') return
    const wasPending = pendingConnect !== null && pendingConnect.connection?.id === connection.id
    const wasBusy = connectRegistry.busy(connection.id)
    // Release this profile immediately; the host may need its full connect
    // timeout to finish closing the old socket. Other profiles do not wait.
    connectRegistry.cancel(connection.id)
    if (pendingConnect !== null && pendingConnect.connection
      && pendingConnect.connection.id === connection.id) {
      pendingConnect = null
      resetConnectControls()
      closeConnectDialog()
    }
    if (wasPending || wasBusy) {
      debug('ui.ssh-connect.disconnect-cancel', {
        connectionId: connection.id,
        wasPending,
        wasBusy,
      }, 'info', true)
    }
    if (pendingHostKey !== null && pendingHostKey.connection
      && pendingHostKey.connection.id === connection.id) {
      pendingHostKey = null
      closeHostKeyDialog()
    }
    await api('disconnect', { id: connection.id })
    await refresh()
  }

  function openAddDialog() {
    if (!addDialogEl) return
    pendingEdit = null
    editHasKey = false
    addErrorEl.textContent = ''
    const heading = addDialogEl.querySelector('.add-title')
    const save = addDialogEl.querySelector('.f-save')
    if (heading) heading.textContent = t('sshAddTitle')
    if (save) save.textContent = t('sshAddButton')
    const title = addDialogEl.querySelector('.f-title')
    const hostInput = addDialogEl.querySelector('.f-host')
    const portInput = addDialogEl.querySelector('.f-port')
    const userInput = addDialogEl.querySelector('.f-user')
    if (title) title.value = ''
    if (hostInput) hostInput.value = ''
    if (portInput) portInput.value = '22'
    if (userInput) userInput.value = ''
    const password = addDialogEl.querySelector('input[name="auth"][value="password"]')
    if (password) password.checked = true
    const generate = addDialogEl.querySelector('input[name="key-mode"][value="generate"]')
    if (generate) generate.checked = true
    const passphrase = addDialogEl.querySelector('.k-passphrase')
    if (passphrase) passphrase.value = ''
    const file = addDialogEl.querySelector('.k-file')
    if (file) file.value = ''
    if (addFileNameEl) addFileNameEl.textContent = t('sshNoFile')
    syncAddKeyRows()
    if (typeof addDialogEl.showModal === 'function') addDialogEl.showModal()
    else addDialogEl.setAttribute('open', '')
    if (hostInput) hostInput.focus()
  }

  function openEditDialog(connection) {
    if (!addDialogEl || !connection) return
    pendingEdit = connection
    editHasKey = connection.hasKey === true
    addErrorEl.textContent = ''
    const heading = addDialogEl.querySelector('.add-title')
    const save = addDialogEl.querySelector('.f-save')
    if (heading) heading.textContent = t('sshEditTitle')
    if (save) save.textContent = t('sshSave')
    const title = addDialogEl.querySelector('.f-title')
    const hostInput = addDialogEl.querySelector('.f-host')
    const portInput = addDialogEl.querySelector('.f-port')
    const userInput = addDialogEl.querySelector('.f-user')
    if (title) title.value = connection.title
    if (hostInput) hostInput.value = connection.host
    if (portInput) portInput.value = String(connection.port)
    if (userInput) userInput.value = connection.user
    const keyAuth = connection.auth === 'key'
    const password = addDialogEl.querySelector('input[name="auth"][value="password"]')
    const key = addDialogEl.querySelector('input[name="auth"][value="key"]')
    if (password) password.checked = !keyAuth
    if (key) key.checked = keyAuth
    const keep = addDialogEl.querySelector('input[name="key-mode"][value="keep"]')
    const generate = addDialogEl.querySelector('input[name="key-mode"][value="generate"]')
    const imported = addDialogEl.querySelector('input[name="key-mode"][value="import"]')
    if (keep) keep.checked = editHasKey
    if (generate) generate.checked = !editHasKey
    if (imported) imported.checked = false
    const passphrase = addDialogEl.querySelector('.k-passphrase')
    if (passphrase) passphrase.value = ''
    const file = addDialogEl.querySelector('.k-file')
    if (file) file.value = ''
    if (addFileNameEl) addFileNameEl.textContent = t('sshNoFile')
    syncAddKeyRows()
    if (typeof addDialogEl.showModal === 'function') addDialogEl.showModal()
    else addDialogEl.setAttribute('open', '')
    if (hostInput) hostInput.focus()
  }

  function closeAddDialog() {
    if (!addDialogEl) return
    if (typeof addDialogEl.close === 'function') addDialogEl.close()
    else addDialogEl.removeAttribute('open')
    pendingEdit = null
    editHasKey = false
  }

  function syncAddKeyRows() {
    if (!addDialogEl) return
    const auth = addDialogEl.querySelector('input[name="auth"]:checked')
    const keyMode = auth && auth.value === 'key'
    const keyBox = addDialogEl.querySelector('.key-box')
    if (keyBox) keyBox.hidden = !keyMode
    const keepRow = addDialogEl.querySelector('.key-mode-keep')
    if (keepRow) keepRow.hidden = !(pendingEdit !== null && editHasKey)
    const note = addDialogEl.querySelector('.edit-key-note')
    if (note) {
      const show = pendingEdit !== null && editHasKey
      note.hidden = !show
      note.textContent = show ? t(keyMode ? 'sshKeyEditHint' : 'sshKeyStaysOnDisk') : ''
    }
    if (!keyMode) return
    const mode = addDialogEl.querySelector('input[name="key-mode"]:checked')
    const keepMode = mode && mode.value === 'keep'
    const importMode = mode && mode.value === 'import'
    const fileRow = addDialogEl.querySelector('.key-file-row')
    if (fileRow) fileRow.hidden = !importMode
    const passphraseRow = addDialogEl.querySelector('.key-passphrase-row')
    if (passphraseRow) passphraseRow.hidden = keepMode
  }

  async function saveAddDialog() {
    const editing = pendingEdit
    const hostValue = addDialogEl.querySelector('.f-host').value.trim()
    const userValue = addDialogEl.querySelector('.f-user').value.trim()
    const portValue = Number(addDialogEl.querySelector('.f-port').value)
    if (hostValue === '' || userValue === '') {
      addErrorEl.textContent = t('sshErrFields')
      return
    }
    if (!Number.isInteger(portValue) || portValue <= 0 || portValue > 65535) {
      addErrorEl.textContent = t('sshErrPort')
      return
    }
    const authInput = addDialogEl.querySelector('input[name="auth"]:checked')
    const auth = authInput && authInput.value === 'key' ? 'key' : 'password'
    const payload = {
      title: addDialogEl.querySelector('.f-title').value.trim(),
      host: hostValue,
      port: portValue,
      user: userValue,
      auth,
    }
    if (editing !== null) payload.id = editing.id
    if (auth === 'key') {
      const modeInput = addDialogEl.querySelector('input[name="key-mode"]:checked')
      const selected = modeInput ? modeInput.value : ''
      const mode = selected === 'import' ? 'import' : selected === 'keep' ? 'keep' : 'generate'
      if (mode === 'keep') {
        if (editing === null || !editHasKey) {
          addErrorEl.textContent = t('sshErrKeyMissing')
          return
        }
      } else {
        const passphrase = addDialogEl.querySelector('.k-passphrase').value
        payload.key = { mode, passphrase }
        if (mode === 'import') {
          const file = addDialogEl.querySelector('.k-file').files[0]
          if (!file) {
            addErrorEl.textContent = t('sshErrKeyFile')
            return
          }
          payload.key.content = await file.text()
        }
      }
    }
    const result = await api(editing === null ? 'create' : 'update', payload)
    if (!result || result.ok !== true) {
      addErrorEl.textContent = errorText(result)
      return
    }
    closeAddDialog()
    await refresh()
    if (editing !== null) return
    const connection = state.connections.find((item) => item.id === result.connection?.id)
    if (connection !== undefined) void requestConnect(connection)
  }

  function render() {
    if (!listEl) return
    if (countEl) countEl.textContent = String(activeTab === 'mcp' ? state.mcp.servers.length : state.connections.length)
    if (!state.loaded) {
      listEl.innerHTML = '<div class="empty">' + escapeHtml(t('sshLoading')) + '</div>'
      return
    }
    if (state.connections.length === 0) {
      listEl.innerHTML = '<div class="empty">' + escapeHtml(t('sshEmpty')) + '</div>'
      return
    }
    listEl.innerHTML = state.connections.map((connection) => {
      const info = statusInfo(connection, t)
      const active = connection.state === 'connected' || connection.state === 'connecting'
      const errorInfo = connection.state === 'error' && connection.message
        ? errorText({ error: 'connect-failed', reason: connection.reason, message: connection.message })
        : ''
      const titleText = info.text + (errorInfo ? ': ' + errorInfo : '')
      const message = errorInfo
        ? '<div class="conn-error">' + escapeHtml(errorInfo) + '</div>'
        : ''
      const deleteLabel = escapeHtml(active ? t('sshDeleteBlocked') : t('sshDelete'))
      const deleteAttrs = active
        ? 'aria-disabled="true" aria-label="' + deleteLabel + '"'
        : 'data-bpnd-tip="' + deleteLabel + '" aria-label="' + deleteLabel + '"'
      const editBusy = connection.state === 'connected' || connection.state === 'connecting'
        || connection.state === 'reconnecting'
      const editLabel = escapeHtml(editBusy ? t('sshEditBlocked') : t('sshEdit'))
      const editAttrs = editBusy
        ? 'aria-disabled="true" aria-label="' + editLabel + '"'
        : 'data-bpnd-tip="' + editLabel + '" aria-label="' + editLabel + '"'
      return [
        '<div class="conn" data-id="' + escapeHtml(connection.id) + '" data-bpnd-tip="' + escapeHtml(titleText) + '">',
        '<div class="conn-line">',
        '<span class="dot ' + info.dot + '"></span>',
        '<span class="conn-main">',
        '<span class="name">' + escapeHtml(connection.title) + '</span>',
        '<span class="host">' + escapeHtml(connection.user + '@' + connection.host) + '</span>',
        '</span>',
        '<button class="conn-act" type="button" data-action="' + info.action + '">' + escapeHtml(info.label) + '</button>',
        '<button class="conn-edit" type="button" ' + editAttrs + '>'
          + '<svg viewBox="1.6 1.6 12.8 12.8" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
          + '<path d="M11.2 2.4l2.4 2.4M2.8 13.2l3.1-.5 7-7-2.4-2.4-7 7-.7 3z"/></svg></button>',
        '<button class="conn-del" type="button" ' + deleteAttrs + '>\u00d7</button>',
        '</div>',
        message,
        '</div>',
      ].join('')
    }).join('')
    listEl.querySelectorAll('.conn').forEach((element) => {
      const id = element.getAttribute('data-id')
      const connection = state.connections.find((item) => item.id === id)
      if (!connection) return
      const action = element.querySelector('.conn-act')
      if (action) {
        action.addEventListener('click', (event) => {
          event.stopPropagation()
          const info = statusInfo(connection, t)
          if (info.action === 'disconnect') void disconnect(connection)
          else void requestConnect(connection, action)
        })
      }
      const remove = element.querySelector('.conn-del')
      if (remove) {
        remove.addEventListener('click', (event) => {
          event.stopPropagation()
          if (connection.state === 'connected' || connection.state === 'connecting') {
            showConnNotice(remove, t('sshDeleteBlocked'))
            return
          }
          openDeleteDialog(connection)
        })
      }
      const edit = element.querySelector('.conn-edit')
      if (edit) {
        edit.addEventListener('click', (event) => {
          event.stopPropagation()
          if (connection.state === 'connected' || connection.state === 'connecting'
            || connection.state === 'reconnecting') {
            showConnNotice(edit, t('sshEditBlocked'))
            return
          }
          openEditDialog(connection)
        })
      }
    })
  }

  function applyTab() {
    if (sshPaneEl) sshPaneEl.hidden = activeTab !== 'ssh'
    if (mcpPaneEl) mcpPaneEl.hidden = activeTab !== 'mcp'
    if (tabsEl) {
      for (const tab of tabsEl.querySelectorAll('.tab')) {
        const selected = tab.getAttribute('data-tab') === activeTab
        tab.classList.toggle('is-active', selected)
        tab.setAttribute('aria-selected', selected ? 'true' : 'false')
      }
    }
    if (addEl) {
      const label = t(activeTab === 'mcp' ? 'mcpAdd' : 'sshAdd')
      addEl.setAttribute('data-bpnd-tip', label)
      addEl.setAttribute('aria-label', label)
    }
    if (titleEl) titleEl.textContent = t(activeTab === 'mcp' ? 'mcpTitle' : 'sshTitle')
    if (countEl) countEl.textContent = String(activeTab === 'mcp' ? state.mcp.servers.length : state.connections.length)
  }

  async function refreshMcp() {
    if (disposed) return
    const result = await mcpApi({ op: 'list' })
    if (disposed) return
    state.mcp.loaded = true
    if (result && result.ok === true) {
      state.mcp.servers = Array.isArray(result.servers) ? result.servers : []
      state.mcp.error = ''
    } else {
      state.mcp.servers = []
      state.mcp.error = typeof result?.error === 'string' ? result.error : 'request-failed'
    }
    renderMcp()
  }

  function renderMcp() {
    if (!mcpListEl) return
    if (countEl) countEl.textContent = String(activeTab === 'mcp' ? state.mcp.servers.length : state.connections.length)
    if (!state.mcp.loaded) {
      mcpListEl.innerHTML = '<div class="empty">' + escapeHtml(t('sshLoading')) + '</div>'
      return
    }
    if (state.mcp.error !== '') {
      mcpListEl.innerHTML = '<div class="empty">' + escapeHtml(mcpErrorText({ error: state.mcp.error })) + '</div>'
      return
    }
    if (state.mcp.servers.length === 0) {
      mcpListEl.innerHTML = '<div class="empty">' + escapeHtml(t('mcpEmpty')) + '</div>'
      return
    }
    const pencil = '<svg viewBox="1.6 1.6 12.8 12.8" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 2.4l2.4 2.4M2.8 13.2l3.1-.5 7-7-2.4-2.4-7 7-.7 3z"/></svg>'
    mcpListEl.innerHTML = state.mcp.servers.map((server) => {
      const authKey = MCP_AUTH_OPTIONS.find(([value]) => value === server.auth?.type)?.[1] ?? 'mcpAuthNone'
      const editLabel = escapeHtml(t('mcpEdit'))
      const deleteLabel = escapeHtml(t('mcpDelete'))
      return [
        '<div class="conn mcp-conn" data-id="' + escapeHtml(server.id) + '">',
        '<div class="conn-line">',
        '<div class="conn-main"><span class="name">' + escapeHtml(server.name) + '</span>',
        '<span class="host">' + escapeHtml(server.url) + '</span></div>',
        '<button class="conn-edit mcp-edit" type="button" data-bpnd-tip="' + editLabel + '" aria-label="' + editLabel + '">' + pencil + '</button>',
        '<button class="conn-del mcp-del" type="button" data-bpnd-tip="' + deleteLabel + '" aria-label="' + deleteLabel + '">\u00d7</button>',
        '</div>',
        '<div class="mcp-meta">' + escapeHtml(t(authKey)) + '</div>',
        '</div>',
      ].join('')
    }).join('')
  }

  function syncMcpAuthRows() {
    if (!mcpDialogEl) return
    const auth = mcpDialogEl.querySelector('.m-auth')
    const type = auth ? auth.value : 'none'
    for (const row of mcpDialogEl.querySelectorAll('[data-mcp-auth]')) {
      row.hidden = !row.getAttribute('data-mcp-auth').split(' ').includes(type)
    }
  }

  function openMcpDialog(server) {
    if (!mcpDialogEl) return
    pendingMcpEdit = server ?? null
    mcpSaving = false
    if (mcpErrorEl) mcpErrorEl.textContent = ''
    const titleEl = mcpDialogEl.querySelector('.mcp-dialog-title')
    if (titleEl) titleEl.textContent = t(server ? 'mcpEditTitle' : 'mcpAddTitle')
    const saveEl = mcpDialogEl.querySelector('.m-save')
    if (saveEl) { saveEl.textContent = t('mcpSave'); saveEl.disabled = false }
    const name = mcpDialogEl.querySelector('.m-name')
    const url = mcpDialogEl.querySelector('.m-url')
    const auth = mcpDialogEl.querySelector('.m-auth')
    const header = mcpDialogEl.querySelector('.m-header')
    const scope = mcpDialogEl.querySelector('.m-scope')
    const token = mcpDialogEl.querySelector('.m-token')
    const user = mcpDialogEl.querySelector('.m-user')
    const password = mcpDialogEl.querySelector('.m-password')
    if (name) name.value = server?.name ?? ''
    if (url) url.value = server?.url ?? ''
    if (auth) auth.value = server?.auth?.type ?? 'none'
    if (header) header.value = server?.auth?.header ?? 'X-API-Key'
    if (scope) scope.value = server?.auth?.scope ?? ''
    for (const input of [token, user, password]) {
      if (!input) continue
      input.value = ''
      input.placeholder = server ? t('mcpSecretKeep') : ''
    }
    syncMcpAuthRows()
    if (typeof mcpDialogEl.showModal === 'function') mcpDialogEl.showModal()
    else mcpDialogEl.setAttribute('open', '')
    if (name) name.focus()
  }

  function closeMcpDialog() {
    if (!mcpDialogEl) return
    if (typeof mcpDialogEl.close === 'function') mcpDialogEl.close()
    else mcpDialogEl.removeAttribute('open')
    pendingMcpEdit = null
    mcpSaving = false
  }

  async function saveMcpDialog() {
    if (mcpSaving || !mcpDialogEl) return
    const nameEl = mcpDialogEl.querySelector('.m-name')
    const urlEl = mcpDialogEl.querySelector('.m-url')
    const authEl = mcpDialogEl.querySelector('.m-auth')
    const headerEl = mcpDialogEl.querySelector('.m-header')
    const scopeEl = mcpDialogEl.querySelector('.m-scope')
    const tokenEl = mcpDialogEl.querySelector('.m-token')
    const userEl = mcpDialogEl.querySelector('.m-user')
    const passwordEl = mcpDialogEl.querySelector('.m-password')
    const authType = authEl ? authEl.value : 'none'
    const user = userEl ? userEl.value : ''
    const password = passwordEl ? passwordEl.value : ''
    if (authType === 'basic' && (user !== '' || password !== '') && (user === '' || password === '')) {
      if (mcpErrorEl) mcpErrorEl.textContent = t('mcpErrSecretRequired')
      return
    }
    const server = {
      name: nameEl ? nameEl.value.trim() : '',
      url: urlEl ? urlEl.value.trim() : '',
      authType,
    }
    if (pendingMcpEdit !== null) server.id = pendingMcpEdit.id
    if (authType === 'apikey') server.headerName = headerEl ? headerEl.value.trim() : 'X-API-Key'
    if (authType === 'oauth') server.scope = scopeEl ? scopeEl.value.trim() : ''
    const request = { op: 'save', server }
    if (authType === 'bearer' || authType === 'apikey') {
      const token = tokenEl ? tokenEl.value : ''
      if (token !== '') request.secret = token
    } else if (authType === 'basic' && user !== '' && password !== '') {
      request.username = user
      request.password = password
    }
    mcpSaving = true
    const saveEl = mcpDialogEl.querySelector('.m-save')
    if (saveEl) saveEl.disabled = true
    if (mcpErrorEl) mcpErrorEl.textContent = ''
    const result = await mcpApi(request)
    mcpSaving = false
    if (saveEl) saveEl.disabled = false
    if (disposed || !mcpDialogEl) return
    if (!result || result.ok !== true) {
      if (mcpErrorEl) mcpErrorEl.textContent = mcpErrorText(result)
      return
    }
    closeMcpDialog()
    await refreshMcp()
  }

  function openMcpDeleteDialog(server) {
    if (!mcpDeleteDialogEl || !server) return
    pendingMcpDelete = server
    mcpDeleting = false
    if (mcpDeleteTextEl) mcpDeleteTextEl.textContent = fmt(t('mcpDeleteText'), { name: server.name })
    if (mcpDeleteErrorEl) mcpDeleteErrorEl.textContent = ''
    if (mcpDeleteGoEl) mcpDeleteGoEl.disabled = false
    if (typeof mcpDeleteDialogEl.showModal === 'function') mcpDeleteDialogEl.showModal()
    else mcpDeleteDialogEl.setAttribute('open', '')
  }

  function closeMcpDeleteDialog() {
    if (!mcpDeleteDialogEl) return
    if (typeof mcpDeleteDialogEl.close === 'function') mcpDeleteDialogEl.close()
    else mcpDeleteDialogEl.removeAttribute('open')
    pendingMcpDelete = null
    mcpDeleting = false
  }

  async function confirmMcpDelete() {
    if (mcpDeleting || pendingMcpDelete === null) return
    mcpDeleting = true
    if (mcpDeleteGoEl) mcpDeleteGoEl.disabled = true
    if (mcpDeleteErrorEl) mcpDeleteErrorEl.textContent = ''
    const result = await mcpApi({ op: 'delete', serverId: pendingMcpDelete.id })
    mcpDeleting = false
    if (mcpDeleteGoEl) mcpDeleteGoEl.disabled = false
    if (disposed) return
    if (!result || result.ok !== true) {
      if (mcpDeleteErrorEl) mcpDeleteErrorEl.textContent = mcpErrorText(result)
      return
    }
    closeMcpDeleteDialog()
    await refreshMcp()
  }

  function build() {
    host = doc.createElement('section')
    host.id = 'bpnd-ide-ssh-block'
    host.setAttribute('aria-label', t('sshTitle'))
    host.style.cssText = 'display:block;flex:0 0 auto;min-height:0;overflow:hidden;'
    shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = [
      '<style>',
      ':host{display:block;color-scheme:inherit;}',
      '*{box-sizing:border-box;}',
      '.wrap{height:100%;display:flex;flex-direction:column;color:inherit;font:inherit;',
      'border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);',
      'border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent);}',
      '.head{display:flex;align-items:center;gap:6px;height:36px;padding:0 12px;cursor:pointer;user-select:none;outline:none;}',
      '.chev{width:12px;font-size:11px;opacity:.7;}',
      '.title{font-size:14px;font-weight:500;line-height:20px;opacity:.92;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.count{font-size:12px;opacity:.5;}',
      '.grow{flex:1;}',
      '.add{appearance:none;border:0;background:transparent;color:inherit;width:22px;height:22px;line-height:20px;font-size:16px;border-radius:4px;cursor:pointer;opacity:.7;}',
      '.add:hover{background:color-mix(in srgb,currentColor 10%,transparent);opacity:1;}',
      '.body{flex:1 1 auto;min-height:0;display:flex;max-height:260px;}',
      '.list{flex:1;overflow:auto;padding:2px 0 6px;}',
      '.conn{padding:2px 0 4px;}',
      '.conn:first-child,.conn + .conn{border-top:1px solid color-mix(in srgb,currentColor 6%,transparent);padding-top:4px;}',
      '.conn-line{display:flex;align-items:center;gap:7px;padding:0 8px 0 12px;min-width:0;}',
      '.dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.25;flex:0 0 auto;}',
      '.dot.on{background:var(--bpnd-ok,#3fb950);opacity:1;}',
      '.dot.busy,.dot.warn{background:var(--bpnd-warn,#d29922);opacity:1;}',
      '.dot.err{background:var(--bpnd-error,#e5534b);opacity:1;}',
      '.conn-main{display:flex;flex-direction:column;min-width:0;flex:1;}',
      '.name{font-size:13px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.host{font-size:11px;line-height:15px;opacity:.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.conn-act{appearance:none;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;height:22px;padding:0 7px;border-radius:5px;font:inherit;font-size:11px;line-height:20px;cursor:pointer;white-space:nowrap;flex:0 0 auto;}',
      '.conn-act:hover{background:color-mix(in srgb,currentColor 9%,transparent);}',
      '.conn-del{appearance:none;border:0;background:transparent;color:inherit;width:22px;height:22px;margin-right:2px;border-radius:4px;cursor:pointer;opacity:.5;font-size:14px;line-height:22px;flex:0 0 auto;}',
      '.conn-del:hover{opacity:1;background:color-mix(in srgb,currentColor 10%,transparent);}',
      '.conn-del[aria-disabled="true"]{opacity:.25;}',
      '.conn-del[aria-disabled="true"]:hover{opacity:.55;background:color-mix(in srgb,currentColor 8%,transparent);}',
      '.conn-edit{appearance:none;border:0;background:transparent;color:inherit;width:26px;height:26px;border-radius:4px;cursor:pointer;opacity:.5;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;}',
      '.conn:hover .conn-edit{opacity:.75;}',
      '.conn-edit:hover{opacity:1;background:color-mix(in srgb,currentColor 10%,transparent);}',
      '.conn-edit[aria-disabled="true"],.conn:hover .conn-edit[aria-disabled="true"]{opacity:.2;}',
      '.conn-edit[aria-disabled="true"]:hover{opacity:.4;background:color-mix(in srgb,currentColor 8%,transparent);}',
      '.conn-pop{position:fixed;z-index:2147483647;box-sizing:border-box;padding:8px 10px;border-radius:7px;border:1px solid var(--bpnd-pop-border,rgba(127,127,127,.3));background:var(--bpnd-pop-bg,Canvas);color:var(--bpnd-pop-fg,CanvasText);box-shadow:var(--bpnd-dialog-shadow,0 12px 32px rgba(0,0,0,.5));font-size:12px;line-height:17px;opacity:0;transition:opacity .18s ease;}',
      '.conn-pop.is-visible{opacity:1;}',
      '.conn-error{padding:0 12px 0 25px;font-size:11px;line-height:15px;color:var(--bpnd-error,#d1242f);opacity:.9;}',
      '.empty{padding:10px 12px;font-size:12px;line-height:18px;opacity:.55;}',
      '.list::-webkit-scrollbar{width:6px;}',
      '.list::-webkit-scrollbar-thumb{background:color-mix(in srgb,currentColor 18%,transparent);border-radius:3px;}',
      '[hidden]{display:none !important;}',
      'dialog.modal{border:1px solid var(--bpnd-dialog-border,rgba(127,127,127,.35));border-radius:10px;padding:0;width:380px;max-width:calc(100vw - 32px);background:var(--bpnd-dialog-bg,Canvas);color:inherit;font:inherit;box-shadow:var(--bpnd-dialog-shadow,0 18px 50px rgba(0,0,0,.45));}',
      'dialog.modal::backdrop{background:var(--bpnd-backdrop,rgba(0,0,0,.45));}',
      '.card{padding:16px;}',
      '.card-title{font-size:14px;font-weight:600;margin:0 0 12px;}',
      '.field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;}',
      '.field span{font-size:12px;opacity:.65;}',
      '.field input{height:30px;padding:0 8px;border-radius:6px;color:inherit;font:inherit;font-size:13px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);outline:none;}',
      '.field input:focus{border-color:color-mix(in srgb,currentColor 45%,transparent);}',
      '.pwd-wrap{position:relative;display:block;}',
      '.pwd-wrap input{width:100%;padding-right:34px;}',
      '.pwd-eye{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:4px;background:transparent;color:inherit;opacity:.55;cursor:pointer;}',
      '.pwd-eye:hover,.pwd-eye[aria-pressed="true"]{opacity:1;background:color-mix(in srgb,currentColor 10%,transparent);}',
      '.file-pick{display:flex;align-items:center;gap:8px;min-width:0;}',
      '.file-pick .btn{height:28px;padding:0 10px;flex:0 0 auto;}',
      '.file-pick-name{font-size:12px;opacity:.65;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}',
      '.auth{display:flex;gap:14px;margin:4px 0 12px;font-size:13px;}',
      '.auth label,.key-mode label{display:flex;align-items:center;gap:6px;cursor:pointer;}',
      '.auth input,.key-mode input,.del-check input{accent-color:var(--bpnd-accent,#2f6feb);}',
      '.key-box{border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:8px;padding:10px 10px 0;margin-bottom:8px;}',
      '.key-bootstrap{border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;padding:10px 10px 0;margin:10px 0 4px;background:color-mix(in srgb,currentColor 3%,transparent);}',
      '.key-mode{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;margin:2px 0 10px;}',
      '.hint{font-size:11px;line-height:16px;opacity:.55;margin:0 0 8px;}',
      '.form-error{min-height:16px;font-size:12px;color:var(--bpnd-error,#d1242f);margin-bottom:8px;}',
      '.form-status{min-height:16px;font-size:12px;opacity:.7;margin-bottom:6px;}',
      '.form-status:empty{display:none;}',
      '.actions{display:flex;justify-content:flex-end;gap:8px;}',
      '.btn{appearance:none;height:30px;padding:0 12px;border-radius:6px;cursor:pointer;font:inherit;font-size:13px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;}',
      '.btn:hover{background:color-mix(in srgb,currentColor 8%,transparent);}',
      '.btn.primary{border-color:transparent;background:var(--bpnd-primary,#2f6feb);color:#fff;}',
      '.btn.primary:hover{background:var(--bpnd-primary-hover,#3b7bf7);}',
      '.btn.danger{border-color:transparent;background:var(--bpnd-danger,#c93c37);color:#fff;}',
      '.btn.danger:hover{background:var(--bpnd-danger-hover,#d94a45);}',
      '.btn:disabled{opacity:.45;cursor:default;}',
      '.del-check{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:17px;margin:10px 0 4px;opacity:.85;}',
      '.del-check input{margin:2px 0 0;}',
      '.hk-text{white-space:pre-wrap;font-size:12px;line-height:18px;opacity:.8;margin-bottom:10px;overflow-wrap:anywhere;}',
      '.body{flex-direction:column;}',
      '.tabs{display:flex;align-items:center;gap:2px;padding:0 8px;flex:0 0 auto;border-top:1px solid color-mix(in srgb,currentColor 7%,transparent);}',
      '.tab{appearance:none;border:0;background:transparent;color:inherit;height:26px;padding:0 8px;border-radius:4px;font:inherit;font-size:12px;line-height:26px;cursor:pointer;opacity:.58;flex:0 0 auto;}',
      '.tab:hover{opacity:.9;background:color-mix(in srgb,currentColor 8%,transparent);}',
      '.tab.is-active{opacity:1;font-weight:600;background:color-mix(in srgb,currentColor 9%,transparent);}',
      '.pane{display:flex;flex:1 1 auto;min-height:0;}',
      '.mcp-pane{flex-direction:column;}',
      '.mcp-list{flex:1;overflow:auto;padding:2px 0 6px;}',
      '.mcp-conn .conn-line{padding-right:2px;}',
      '.mcp-meta{padding:0 12px 0 25px;font-size:11px;line-height:15px;opacity:.5;}',
      '.field select{height:30px;padding:0 8px;border-radius:6px;color:inherit;font:inherit;font-size:13px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);outline:none;}',
      '.field select:focus{border-color:color-mix(in srgb,currentColor 45%,transparent);}',
      '.field select option{background-color:Canvas;color:CanvasText;color-scheme:inherit;}',
      '</style>',
      '<div class="wrap">',
      '<div class="head" role="button" tabindex="0" aria-expanded="true">',
      '<span class="chev">\u25be</span>',
      '<span class="title">' + escapeHtml(t('sshTitle')) + '</span>',
      '<span class="count">0</span>',
      '<span class="grow"></span>',
      '<button class="add" type="button" data-bpnd-tip="' + escapeHtml(t('sshAdd')) + '" aria-label="' + escapeHtml(t('sshAdd')) + '">+</button>',
      '</div>',
      '<div class="body">',
      '<div class="tabs" role="tablist">',
      '<button class="tab" type="button" role="tab" data-tab="ssh">' + escapeHtml(t('sshTab')) + '</button>',
      '<button class="tab" type="button" role="tab" data-tab="mcp">' + escapeHtml(t('mcpTab')) + '</button>',
      '</div>',
      '<div class="pane ssh-pane"><div class="list" role="tree"></div></div>',
      '<div class="pane mcp-pane" hidden><div class="mcp-list"></div></div>',
      '</div>',
      '</div>',
      '<dialog class="modal add-modal">',
      '<div class="card">',
      '<div class="card-title add-title">' + escapeHtml(t('sshAddTitle')) + '</div>',
      '<label class="field"><span>' + escapeHtml(t('sshFieldTitle')) + '</span><input class="f-title" placeholder="' + escapeHtml(t('sshPlaceholderTitle')) + '"></label>',
      '<label class="field"><span>' + escapeHtml(t('sshFieldHost')) + '</span><input class="f-host" placeholder="' + escapeHtml(t('sshPlaceholderHost')) + '"></label>',
      '<label class="field"><span>' + escapeHtml(t('sshFieldPort')) + '</span><input class="f-port" value="22" inputmode="numeric"></label>',
      '<label class="field"><span>' + escapeHtml(t('sshFieldUser')) + '</span><input class="f-user" placeholder="' + escapeHtml(t('sshPlaceholderUser')) + '"></label>',
      '<div class="auth">',
      '<label><input type="radio" name="auth" value="password" checked> ' + escapeHtml(t('sshAuthPassword')) + '</label>',
      '<label><input type="radio" name="auth" value="key"> ' + escapeHtml(t('sshAuthKey')) + '</label>',
      '</div>',
      '<div class="key-box" hidden>',
      '<div class="key-mode">',
      '<label class="key-mode-keep" hidden><input type="radio" name="key-mode" value="keep"> ' + escapeHtml(t('sshKeyKeep')) + '</label>',
      '<label><input type="radio" name="key-mode" value="generate" checked> ' + escapeHtml(t('sshKeyGenerate')) + '</label>',
      '<label><input type="radio" name="key-mode" value="import"> ' + escapeHtml(t('sshKeyImport')) + '</label>',
      '</div>',
      '<label class="field key-passphrase-row"><span>' + escapeHtml(t('sshKeyPassphrase')) + '</span><input class="k-passphrase" type="password" autocomplete="off"></label>',
      '<div class="field key-file-row" hidden><span>' + escapeHtml(t('sshKeyFile')) + '</span>',
      '<div class="file-pick"><input class="k-file" type="file" hidden><button class="btn k-file-btn" type="button">' + escapeHtml(t('sshChooseFile')) + '</button><div class="file-pick-name k-file-name">' + escapeHtml(t('sshNoFile')) + '</div></div></div>',
      '</div>',
      '<div class="hint edit-key-note" hidden></div>',
      '<div class="form-error f-error"></div>',
      '<div class="actions">',
      '<button class="btn primary f-save" type="button">' + escapeHtml(t('sshAddButton')) + '</button>',
      '<button class="btn f-cancel" type="button">' + escapeHtml(t('sshCancel')) + '</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal connect-modal">',
      '<div class="card">',
      '<div class="card-title connect-title">' + escapeHtml(t('sshConnect')) + '</div>',
      '<label class="field row-login"><span>' + escapeHtml(t('sshLogin')) + '</span><input class="c-login" autocomplete="username"></label>',
      '<label class="field row-password"><span>' + escapeHtml(t('sshPassword')) + '</span><span class="pwd-wrap"><input class="c-password" type="password" autocomplete="off"><button class="pwd-eye" type="button" aria-pressed="false" data-bpnd-tip="' + escapeHtml(t('sshShowPassword')) + '" aria-label="' + escapeHtml(t('sshShowPassword')) + '"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg></button></span></label>',
      '<div class="row-key">',
      '<div class="hint key-hint"></div>',
      '<div class="field"><span>' + escapeHtml(t('sshKeyOtherFile')) + '</span>',
      '<div class="file-pick"><input class="c-key" type="file" hidden><button class="btn c-key-btn" type="button">' + escapeHtml(t('sshChooseFile')) + '</button><div class="file-pick-name c-key-name">' + escapeHtml(t('sshNoFile')) + '</div></div></div>',
      '<label class="field"><span>' + escapeHtml(t('sshKeyPassphrase')) + '</span><span class="pwd-wrap"><input class="c-passphrase" type="password" autocomplete="off"><button class="pwd-eye" type="button" aria-pressed="false" data-bpnd-tip="' + escapeHtml(t('sshShowPassword')) + '" aria-label="' + escapeHtml(t('sshShowPassword')) + '"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg></button></span></label>',
      '</div>',
      '<div class="key-bootstrap" hidden>',
      '<div class="hint">' + escapeHtml(t('sshBootstrapHint')) + '</div>',
      '<label class="field"><span>' + escapeHtml(t('sshLogin')) + '</span><input class="b-login" autocomplete="username"></label>',
      '<label class="field"><span>' + escapeHtml(t('sshBootstrapPassword')) + '</span><span class="pwd-wrap"><input class="b-password" type="password" autocomplete="off"><button class="pwd-eye" type="button" aria-pressed="false" data-bpnd-tip="' + escapeHtml(t('sshShowPassword')) + '" aria-label="' + escapeHtml(t('sshShowPassword')) + '"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/></svg></button></span></label>',
      '<div class="form-error b-error"></div>',
      '<div class="actions">',
      '<button class="btn b-go" type="button">' + escapeHtml(t('sshBootstrapGo')) + '</button>',
      '</div>',
      '</div>',
      '<div class="form-status c-status"></div>',
      '<div class="form-error c-error"></div>',
      '<div class="actions">',
      '<button class="btn primary c-go" type="button">' + escapeHtml(t('sshConnect')) + '</button>',
      '<button class="btn c-cancel" type="button">' + escapeHtml(t('sshCancel')) + '</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal hk-modal">',
      '<div class="card">',
      '<div class="card-title">' + escapeHtml(t('sshHostKeyTitle')) + '</div>',
      '<div class="hk-text"></div>',
      '<div class="form-error hk-error"></div>',
      '<div class="actions">',
      '<button class="btn primary hk-go" type="button">' + escapeHtml(t('sshHostKeyTrust')) + '</button>',
      '<button class="btn hk-cancel" type="button">' + escapeHtml(t('sshCancel')) + '</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal del-modal">',
      '<div class="card">',
      '<div class="card-title">' + escapeHtml(t('sshDeleteTitle')) + '</div>',
      '<div class="hint del-text"></div>',
      '<label class="del-check"><input type="checkbox" class="del-confirm"> ' + escapeHtml(t('sshDeleteConfirm')) + '</label>',
      '<div class="form-error del-error"></div>',
      '<div class="actions">',
      '<button class="btn danger del-go" type="button" disabled>' + escapeHtml(t('sshDelete')) + '</button>',
      '<button class="btn del-cancel" type="button">' + escapeHtml(t('sshCancel')) + '</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal mcp-modal">',
      '<div class="card">',
      '<div class="card-title mcp-dialog-title"></div>',
      '<label class="field"><span>' + escapeHtml(t('mcpFieldName')) + '</span><input class="m-name" maxlength="32"></label>',
      '<div class="hint">' + escapeHtml(t('mcpFieldNameHint')) + '</div>',
      '<label class="field"><span>' + escapeHtml(t('mcpFieldUrl')) + '</span><input class="m-url" type="url" maxlength="4096"></label>',
      '<label class="field"><span>' + escapeHtml(t('mcpFieldAuth')) + '</span><select class="m-auth">',
      MCP_AUTH_OPTIONS.map(([value, key]) => '<option value="' + value + '">' + escapeHtml(t(key)) + '</option>').join(''),
      '</select></label>',
      '<label class="field" data-mcp-auth="apikey"><span>' + escapeHtml(t('mcpFieldHeader')) + '</span><input class="m-header" maxlength="128"></label>',
      '<label class="field" data-mcp-auth="bearer apikey"><span>' + escapeHtml(t('mcpFieldToken')) + '</span><input class="m-token" type="password" autocomplete="off"></label>',
      '<label class="field" data-mcp-auth="basic"><span>' + escapeHtml(t('mcpFieldUsername')) + '</span><input class="m-user" autocomplete="off"></label>',
      '<label class="field" data-mcp-auth="basic"><span>' + escapeHtml(t('mcpFieldPassword')) + '</span><input class="m-password" type="password" autocomplete="off"></label>',
      '<label class="field" data-mcp-auth="oauth"><span>' + escapeHtml(t('mcpFieldScope')) + '</span><input class="m-scope" maxlength="512"></label>',
      '<div class="hint" data-mcp-auth="oauth">' + escapeHtml(t('mcpOAuthHint')) + '</div>',
      '<div class="form-error m-error"></div>',
      '<div class="actions">',
      '<button class="btn primary m-save" type="button">' + escapeHtml(t('mcpSave')) + '</button>',
      '<button class="btn m-cancel" type="button">' + escapeHtml(t('mcpCancel')) + '</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal mcp-del-modal">',
      '<div class="card">',
      '<div class="card-title">' + escapeHtml(t('mcpDeleteTitle')) + '</div>',
      '<div class="hint m-del-text"></div>',
      '<div class="form-error m-del-error"></div>',
      '<div class="actions">',
      '<button class="btn danger m-del-go" type="button">' + escapeHtml(t('mcpDelete')) + '</button>',
      '<button class="btn m-del-cancel" type="button">' + escapeHtml(t('mcpCancel')) + '</button>',
      '</div>',
      '</div>',
      '</dialog>',
    ].join('')

    headEl = shadow.querySelector('.head')
    chevronEl = shadow.querySelector('.chev')
    countEl = shadow.querySelector('.count')
    bodyEl = shadow.querySelector('.body')
    listEl = shadow.querySelector('.list')
    addDialogEl = shadow.querySelector('.add-modal')
    addErrorEl = shadow.querySelector('.f-error')
    addFileBtnEl = shadow.querySelector('.k-file-btn')
    addFileNameEl = shadow.querySelector('.k-file-name')
    connectDialogEl = shadow.querySelector('.connect-modal')
    connectTitleEl = shadow.querySelector('.connect-title')
    connectLoginRow = shadow.querySelector('.row-login')
    connectLoginEl = shadow.querySelector('.c-login')
    connectPasswordRow = shadow.querySelector('.row-password')
    connectKeyRow = shadow.querySelector('.row-key')
    connectPasswordEl = shadow.querySelector('.c-password')
    connectKeyEl = shadow.querySelector('.c-key')
    connectFileBtnEl = shadow.querySelector('.c-key-btn')
    connectFileNameEl = shadow.querySelector('.c-key-name')
    connectPassphraseEl = shadow.querySelector('.c-passphrase')
    connectKeyHintEl = shadow.querySelector('.key-hint')
    connectErrorEl = shadow.querySelector('.c-error')
    connectStatusEl = shadow.querySelector('.c-status')
    connectGoEl = shadow.querySelector('.c-go')
    connectBootstrapEl = shadow.querySelector('.key-bootstrap')
    connectBootstrapLoginEl = shadow.querySelector('.b-login')
    connectBootstrapPasswordEl = shadow.querySelector('.b-password')
    connectBootstrapErrorEl = shadow.querySelector('.b-error')
    connectBootstrapGoEl = shadow.querySelector('.b-go')
    hostkeyDialogEl = shadow.querySelector('.hk-modal')
    hostkeyTextEl = shadow.querySelector('.hk-text')
    hostkeyErrorEl = shadow.querySelector('.hk-error')
    deleteDialogEl = shadow.querySelector('.del-modal')
    deleteTextEl = shadow.querySelector('.del-text')
    deleteCheckEl = shadow.querySelector('.del-confirm')
    deleteGoEl = shadow.querySelector('.del-go')
    deleteErrorEl = shadow.querySelector('.del-error')
    tabsEl = shadow.querySelector('.tabs')
    titleEl = shadow.querySelector('.title')
    sshPaneEl = shadow.querySelector('.ssh-pane')
    mcpPaneEl = shadow.querySelector('.mcp-pane')
    mcpListEl = shadow.querySelector('.mcp-list')
    addEl = shadow.querySelector('.add')
    mcpDialogEl = shadow.querySelector('.mcp-modal')
    mcpErrorEl = shadow.querySelector('.m-error')
    mcpDeleteDialogEl = shadow.querySelector('.mcp-del-modal')
    mcpDeleteTextEl = shadow.querySelector('.m-del-text')
    mcpDeleteErrorEl = shadow.querySelector('.m-del-error')
    mcpDeleteGoEl = shadow.querySelector('.m-del-go')

    // Modal dialogs never close on a backdrop click: selecting text in a field
    // and releasing outside the dialog produces a click on the dialog itself.
    // They dismiss through Escape (native dialog cancel), Cancel or their own
    // explicit action buttons.
    if (headEl) {
      const toggle = () => {
        prefs.collapsed = prefs.collapsed !== true
        savePrefs()
        applyLayout()
      }
      headEl.addEventListener('click', (event) => {
        if (event.target && event.target.closest && event.target.closest('.add')) return
        toggle()
      })
      headEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggle()
        }
      })
    }

    if (addEl) {
      addEl.addEventListener('click', (event) => {
        event.stopPropagation()
        if (activeTab === 'mcp') openMcpDialog(null)
        else openAddDialog()
      })
    }
    if (tabsEl) {
      tabsEl.addEventListener('click', (event) => {
        const button = event.target && event.target.closest ? event.target.closest('.tab') : null
        const tab = button ? button.getAttribute('data-tab') : ''
        if (tab !== 'ssh' && tab !== 'mcp') return
        activeTab = tab
        prefs.tab = tab
        savePrefs()
        applyTab()
        if (tab === 'mcp') void refreshMcp()
        else void refresh()
      })
    }
    if (mcpListEl) {
      mcpListEl.addEventListener('click', (event) => {
        const button = event.target && event.target.closest ? event.target.closest('button') : null
        const item = button ? button.closest('.mcp-conn') : null
        if (!button || !item) return
        event.stopPropagation()
        const server = state.mcp.servers.find((entry) => entry.id === item.getAttribute('data-id'))
        if (!server) return
        if (button.classList.contains('mcp-edit')) openMcpDialog(server)
        else if (button.classList.contains('mcp-del')) openMcpDeleteDialog(server)
      })
    }
    if (mcpDialogEl) {
      const auth = mcpDialogEl.querySelector('.m-auth')
      if (auth) auth.addEventListener('change', syncMcpAuthRows)
      const cancel = mcpDialogEl.querySelector('.m-cancel')
      if (cancel) cancel.addEventListener('click', closeMcpDialog)
      const save = mcpDialogEl.querySelector('.m-save')
      if (save) save.addEventListener('click', () => { void saveMcpDialog() })
      mcpDialogEl.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return
        if (event.target instanceof Element && event.target.closest('button, select')) return
        event.preventDefault()
        void saveMcpDialog()
      })
    }
    if (mcpDeleteDialogEl) {
      const cancel = mcpDeleteDialogEl.querySelector('.m-del-cancel')
      if (cancel) cancel.addEventListener('click', closeMcpDeleteDialog)
      const go = mcpDeleteDialogEl.querySelector('.m-del-go')
      if (go) go.addEventListener('click', () => { void confirmMcpDelete() })
    }
    if (addFileBtnEl) {
      addFileBtnEl.addEventListener('click', () => {
        const input = addDialogEl ? addDialogEl.querySelector('.k-file') : null
        if (input) input.click()
      })
    }
    if (addDialogEl) {
      const input = addDialogEl.querySelector('.k-file')
      if (input) {
        input.addEventListener('change', () => {
          if (addFileNameEl) addFileNameEl.textContent = input.files && input.files[0] ? input.files[0].name : t('sshNoFile')
        })
      }
    }
    const cancelButton = shadow.querySelector('.f-cancel')
    if (cancelButton) cancelButton.addEventListener('click', closeAddDialog)
    const saveButton = shadow.querySelector('.f-save')
    if (saveButton) saveButton.addEventListener('click', () => { void saveAddDialog() })
    if (addDialogEl) {
      addDialogEl.addEventListener('change', (event) => {
        if (event.target && (event.target.name === 'auth' || event.target.name === 'key-mode')) syncAddKeyRows()
      })
      addDialogEl.addEventListener('keydown', (event) => {
        if (!isAddDialogSubmitKey(event)) return
        event.preventDefault()
        void saveAddDialog()
      })
    }

    const connectCancel = shadow.querySelector('.c-cancel')
    if (connectCancel) connectCancel.addEventListener('click', cancelConnectDialog)
    const connectGo = shadow.querySelector('.c-go')
    if (connectGo) connectGo.addEventListener('click', () => { void submitConnect() })
    if (connectFileBtnEl) {
      connectFileBtnEl.addEventListener('click', () => { if (connectKeyEl) connectKeyEl.click() })
    }
    if (connectKeyEl) {
      connectKeyEl.addEventListener('change', () => {
        if (connectFileNameEl) connectFileNameEl.textContent = connectKeyEl.files && connectKeyEl.files[0] ? connectKeyEl.files[0].name : t('sshNoFile')
      })
    }
    const bootstrapGo = shadow.querySelector('.b-go')
    if (bootstrapGo) bootstrapGo.addEventListener('click', () => { void submitBootstrap() })
    for (const eye of shadow.querySelectorAll('.pwd-eye')) {
      eye.addEventListener('click', () => togglePasswordVisibility(eye))
    }
    if (connectDialogEl) {
      connectDialogEl.addEventListener('cancel', (event) => {
        event.preventDefault()
        cancelConnectDialog()
      })
      connectDialogEl.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return
        const target = event.target
        if (target instanceof Element && target.closest('button, input[type="file"]')) return
        if (target instanceof Element && target.closest('.key-bootstrap')) {
          event.preventDefault()
          void submitBootstrap()
          return
        }
        event.preventDefault()
        void submitConnect()
      })
    }

    const hostkeyCancel = shadow.querySelector('.hk-cancel')
    if (hostkeyCancel) hostkeyCancel.addEventListener('click', cancelHostKeyDialog)
    const hostkeyGo = shadow.querySelector('.hk-go')
    if (hostkeyGo) hostkeyGo.addEventListener('click', () => { void trustHostKey() })
    if (hostkeyDialogEl) {
      hostkeyDialogEl.addEventListener('cancel', (event) => {
        event.preventDefault()
        cancelHostKeyDialog()
      })
      hostkeyDialogEl.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return
        const target = event.target
        if (target instanceof Element && target.closest('button')) return
        event.preventDefault()
        void trustHostKey()
      })
    }

    const deleteCancel = shadow.querySelector('.del-cancel')
    if (deleteCancel) deleteCancel.addEventListener('click', closeDeleteDialog)
    if (deleteCheckEl) {
      deleteCheckEl.addEventListener('change', () => {
        if (deleteGoEl) deleteGoEl.disabled = deleteCheckEl.checked !== true
      })
    }
    if (deleteGoEl) deleteGoEl.addEventListener('click', () => { void confirmDelete() })

    applyLayout()
    applyTab()
    render()
    if (activeTab === 'mcp') void refreshMcp()
    void refresh()
    if (pollTimer) window.clearInterval(pollTimer)
    pollTimer = window.setInterval(() => {
      void refresh()
      if (activeTab === 'mcp') void refreshMcp()
      repairStaleConnectDialog()
    }, 3000)
  }

  /**
   * Safety net for the shared dialog: if a token was released while an old
   * attempt still owned the DOM, no live request can restore the buttons.
   * Detect that impossible state from the UI, reset it and record it.
   */
  function repairStaleConnectDialog() {
    if (disposed || !connectDialogEl) return
    const id = pendingConnect && pendingConnect.connection ? pendingConnect.connection.id : undefined
    const cancel = connectDialogEl.querySelector('.c-cancel')
    const state = {
      open: connectDialogEl.open === true || connectDialogEl.hasAttribute('open'),
      busy: id !== undefined && connectRegistry.busy(id),
      goDisabled: connectGoEl ? connectGoEl.disabled === true : false,
      cancelDisabled: cancel ? cancel.disabled === true : false,
    }
    if (!connectDialogLooksStuck(state)) return
    debug('ui.ssh-connect.stale-controls-recovered', {
      connectionId: id,
      goDisabled: state.goDisabled,
      cancelDisabled: state.cancelDisabled,
      label: connectGoEl ? connectGoEl.textContent : undefined,
    }, 'warn', true)
    resetConnectControls()
  }

  function applyLayout() {
    if (!host || !bodyEl) return
    const collapsed = prefs.collapsed === true
    bodyEl.style.display = collapsed ? 'none' : ''
    if (chevronEl) chevronEl.textContent = collapsed ? '\u25b8' : '\u25be'
    if (headEl) headEl.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
  }

  /**
   * The shadow DOM is built once with the language active at that moment.
   * On a language switch, drop the old nodes and build them again with the
   * current dictionary; a modal dialog cannot be open while the user changes
   * the language, so no dialog state needs to survive this rebuild.
   */
  function rebuildForLocale() {
    if (disposed || host === null) return
    hideConnNotice()
    if (consentEl !== null) closeConsent()
    pendingConnect = null
    pendingHostKey = null
    pendingDelete = null
    pendingEdit = null
    pendingMcpEdit = null
    pendingMcpDelete = null
    mcpSaving = false
    mcpDeleting = false
    editHasKey = false
    connectRegistry.clear()
    host.remove()
    host = null
    shadow = null
    build()
    sync()
  }

  function sync() {
    if (disposed) return
    const scrollport = doc.querySelector('[data-sidebar-scrollport]')
    if (!scrollport) {
      if (host) host.style.display = 'none'
      return
    }
    const region = scrollport.parentElement
    const column = region && region.parentElement
    if (!region || !column) return
    if (!host) build()
    if (!host) return
    if (host.parentElement !== column || host.previousElementSibling !== region) {
      region.after(host)
    }
    host.style.display = ''
    applyLayout()
  }

  function schedule() {
    if (disposed || scheduled) return
    scheduled = true
    frame = window.requestAnimationFrame(() => {
      scheduled = false
      try { sync() } catch (error) { console.error('[bpnd-ide] ssh sync failed', error) }
    })
  }

  /**
   * The project tree can call this for a session attached to it. The block may
   * be collapsed or scrolled away, so build it when the sidebar is available
   * and then perform the same connect as the SSH list: a stored unencrypted key
   * connects immediately, while anything needing input opens the dialog.
   */
  const connectFromTree = async (connectionId) => {
    if (disposed) return false
    if (!connectDialogEl) sync()
    let connection = state.connections.find((item) => item.id === connectionId)
    if (connection === undefined) {
      await refresh()
      connection = state.connections.find((item) => item.id === connectionId)
    }
    if (connection === undefined || !connectDialogEl) return false
    if (connection.state === 'connecting' || connection.state === 'reconnecting') {
      showConnNotice(null, t('sshErrBusy'))
      return false
    }
    return await requestConnect(connection)
  }
  requestConnectHandler = connectFromTree

  sync()
  void refresh()

  try {
    if (ctx && ctx.locale && typeof ctx.locale.subscribe === 'function') {
      localeUnsubscribe = ctx.locale.subscribe(() => {
        if (disposed || host === null) return
        rebuildForLocale()
      })
    }
  } catch (error) {
    console.error('[bpnd-ide] ssh locale subscription failed', error)
  }

  const observer = new MutationObserver(schedule)
  try {
    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-sidebar-scrollport'],
    })
  } catch (error) {
    console.error('[bpnd-ide] ssh observer failed', error)
  }

  const onResize = () => schedule()
  window.addEventListener('resize', onResize)

  return () => {
    disposed = true
    if (requestConnectHandler === connectFromTree) requestConnectHandler = null
    try { observer.disconnect() } catch { /* already gone */ }
    window.removeEventListener('resize', onResize)
    if (pollTimer) window.clearInterval(pollTimer)
    if (typeof localeUnsubscribe === 'function') localeUnsubscribe()
    localeUnsubscribe = null
    if (frame) window.cancelAnimationFrame(frame)
    hideConnNotice()
    if (consentEl !== null) closeConsent()
    if (host && host.parentElement) host.remove()
    host = null
    shadow = null
  }
}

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

function readPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (!raw) return { collapsed: false }
    const parsed = JSON.parse(raw)
    return { collapsed: parsed && parsed.collapsed === true }
  } catch {
    return { collapsed: false }
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function statusInfo(connection) {
  const name = connection && typeof connection.state === 'string' ? connection.state : 'idle'
  if (name === 'connected') return { dot: 'on', text: 'Подключено', action: 'disconnect', label: 'Отключиться' }
  if (name === 'connecting') return { dot: 'busy', text: 'Подключение…', action: 'disconnect', label: 'Отмена' }
  if (name === 'hostkey') return { dot: 'warn', text: 'Нужно подтверждение', action: 'connect', label: 'Подключиться' }
  if (name === 'error') return { dot: 'err', text: 'Ошибка', action: 'connect', label: 'Повторить' }
  return { dot: '', text: 'Не подключено', action: 'connect', label: 'Подключиться' }
}

export function startSshSessions(ctx) {
  if (typeof document === 'undefined' || !document.body) return undefined
  const doc = document
  const prefs = readPrefs()
  const state = {
    connections: [],
    consent: { required: false },
    loaded: false,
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
  let connectDialogEl = null
  let connectTitleEl = null
  let connectPasswordRow = null
  let connectKeyRow = null
  let connectPasswordEl = null
  let connectKeyEl = null
  let connectPassphraseEl = null
  let connectKeyHintEl = null
  let connectErrorEl = null
  let hostkeyDialogEl = null
  let hostkeyTextEl = null
  let hostkeyErrorEl = null
  let deleteDialogEl = null
  let deleteTextEl = null
  let deleteCheckEl = null
  let deleteGoEl = null
  let deleteErrorEl = null
  let pendingDelete = null
  let consentEl = null
  let consentErrorEl = null
  let pendingConnect = null
  let pendingHostKey = null
  let pollTimer = 0
  let scheduled = false
  let frame = 0
  let disposed = false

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
    if (value === undefined) return { ok: false, error: 'bridge-unavailable', message: 'Мост плагина недоступен' }
    try {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bpnd-token': value },
        body: JSON.stringify({ action, ...(data === undefined ? {} : data) }),
      })
      if (response.status === 403) {
        token = undefined
        return { ok: false, error: 'forbidden', message: 'Нет доступа к мосту плагина' }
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
          message: 'Хост-часть SSH не загружена в текущем процессе DSH. Полностью перезапустите DSH (трей → Exit) и откройте панель заново.',
        }
      }
      return payload
    } catch (error) {
      return { ok: false, error: 'network', message: String(error && error.message ? error.message : error) }
    }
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
      'border:1px solid rgba(127,127,127,.35)',
      'border-radius:12px',
      'padding:0',
      'width:560px',
      'max-width:calc(100vw - 32px)',
      'background:var(--dsw-alias-bg-elevated,#242424)',
      'color:inherit',
      'box-shadow:0 24px 70px rgba(0,0,0,.55)',
    ].join(';')
    dialog.innerHTML = [
      '<div style="padding:22px 24px 18px">',
      '<div style="font-size:17px;font-weight:600;margin:0 0 12px">BPND IDE: SSH-сессии</div>',
      '<div style="font-size:13px;line-height:20px;opacity:.85">',
      '<p style="margin:0 0 10px">Плагин добавляет независимые SSH-подключения. Локальный проект и его дерево остаются как есть; SSH-сессии — отдельный слой.</p>',
      '<p style="margin:0 0 10px">Подключения и ключи хранятся в папке <code style="font-family:ui-monospace,Consolas,monospace">~/.dsh/bpnd-ide/ssh/</code>. Ключи, сгенерированные плагином, лежат там в единственном экземпляре; импортированные ключи копируются в папку подключения. Пароли и парольные фразы не сохраняются.</p>',
      '<p style="margin:0 0 10px"><b>Удаление плагина не удаляет эту папку.</b> Пока подключения не удалены, ключи остаются на диске и дают доступ к серверам. Удалить подключение и его ключ можно в блоке SSH-сессий, кнопкой удаления у подключения.</p>',
      '<p style="margin:0 0 10px">Доступ к удалённым файлам и командам — ровно в правах учётной записи, под которой выполняется вход. Отдельного режима «только чтение» для SSH нет.</p>',
      '<p style="margin:0">Ключи читаемы локальным пользователем. Это удобство, а не граница безопасности: не подключайтесь к серверам, доступ к которым нельзя доверить этой машине.</p>',
      '</div>',
      '<div class="bpnd-ssh-consent-error" style="min-height:16px;font-size:12px;color:#e5534b;margin:12px 0 0"></div>',
      '</div>',
      '<div style="display:flex;justify-content:flex-end;padding:0 24px 20px">',
      '<button type="button" class="bpnd-ssh-consent-ok" style="appearance:none;height:32px;padding:0 18px;border-radius:7px;border:1px solid transparent;background:#2f6feb;color:#fff;font:inherit;font-size:13px;cursor:pointer">Я понял</button>',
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
          if (error) error.textContent = (result && result.message) || 'Не удалось сохранить подтверждение'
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
    doc.body.append(dialog)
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
        return imported || { ok: false, message: 'Не удалось сохранить ключ' }
      }
    }
    return await api('connect', {
      id: connection.id,
      password: credentials.password || '',
      passphrase: credentials.passphrase || '',
    })
  }

  function openConnectDialog(connection) {
    if (!connectDialogEl) return
    pendingConnect = { connection, password: '', passphrase: '', keyContent: '' }
    pendingHostKey = null
    connectTitleEl.textContent = 'Подключение к «' + connection.title + '»'
    const keyMode = connection.auth === 'key'
    connectPasswordRow.hidden = keyMode
    connectKeyRow.hidden = !keyMode
    connectPasswordEl.value = ''
    connectPassphraseEl.value = ''
    if (connectKeyEl) connectKeyEl.value = ''
    connectErrorEl.textContent = ''
    if (keyMode) {
      connectKeyHintEl.textContent = connection.hasKey
        ? 'Ключ сохранён в папке подключения. Можно выбрать новый файл вместо него.'
        : 'Ключ не сохранён. Выберите файл приватного ключа.'
    }
    if (typeof connectDialogEl.showModal === 'function') connectDialogEl.showModal()
    else connectDialogEl.setAttribute('open', '')
  }

  function closeConnectDialog() {
    if (!connectDialogEl) return
    if (typeof connectDialogEl.close === 'function') connectDialogEl.close()
    else connectDialogEl.removeAttribute('open')
  }

  async function submitConnect() {
    const pending = pendingConnect
    if (!pending || !pending.connection) return
    const connection = pending.connection
    connectErrorEl.textContent = ''
    let keyContent = ''
    if (connection.auth === 'key' && connectKeyEl && connectKeyEl.files && connectKeyEl.files[0]) {
      keyContent = await connectKeyEl.files[0].text()
    }
    const credentials = {
      password: connectPasswordEl ? connectPasswordEl.value : '',
      passphrase: connectPassphraseEl ? connectPassphraseEl.value : '',
      keyContent,
    }
    const result = await connect(connection, credentials)
    if (result && result.ok === true) {
      pendingConnect = null
      closeConnectDialog()
      await refresh()
      return
    }
    if (result && result.needsHostKey) {
      pendingConnect = { connection, ...credentials }
      closeConnectDialog()
      openHostKeyDialog(connection, result)
      return
    }
    connectErrorEl.textContent = (result && result.message) || 'Не удалось подключиться'
  }

  function openHostKeyDialog(connection, result) {
    if (!hostkeyDialogEl) return
    pendingHostKey = { connection, result }
    const lines = [
      'Сервер ' + connection.host + ' сообщил отпечаток:',
      result.fingerprint || 'неизвестно',
    ]
    if (result.storedFingerprint) lines.push('Сохранённый отпечаток: ' + result.storedFingerprint)
    hostkeyTextEl.textContent = lines.join('\n')
    hostkeyErrorEl.textContent = ''
    if (typeof hostkeyDialogEl.showModal === 'function') hostkeyDialogEl.showModal()
    else hostkeyDialogEl.setAttribute('open', '')
  }

  function closeHostKeyDialog() {
    if (!hostkeyDialogEl) return
    if (typeof hostkeyDialogEl.close === 'function') hostkeyDialogEl.close()
    else hostkeyDialogEl.removeAttribute('open')
  }

  async function trustHostKey() {
    if (!pendingHostKey || !pendingHostKey.connection || !pendingConnect) return
    const connection = pendingHostKey.connection
    const result = pendingHostKey.result
    const saved = await api('hostkey', {
      id: connection.id,
      fingerprint: result.fingerprint,
      replace: result.storedFingerprint !== '',
    })
    if (!saved || saved.ok !== true) {
      if (hostkeyErrorEl) hostkeyErrorEl.textContent = (saved && saved.message) || 'Не удалось сохранить отпечаток'
      return
    }
    closeHostKeyDialog()
    const credentials = {
      password: pendingConnect.password || '',
      passphrase: pendingConnect.passphrase || '',
      keyContent: pendingConnect.keyContent || '',
    }
    const retry = await connect(connection, credentials)
    if (retry && retry.ok === true) {
      pendingConnect = null
      pendingHostKey = null
      await refresh()
      return
    }
    if (retry && retry.needsHostKey) {
      openHostKeyDialog(connection, retry)
      return
    }
    pendingConnect = null
    pendingHostKey = null
    await refresh()
    openConnectDialog(connection)
    connectErrorEl.textContent = (retry && retry.message) || 'Не удалось подключиться'
  }

  function openDeleteDialog(connection) {
    if (!deleteDialogEl) return
    pendingDelete = connection
    deleteTextEl.textContent = '«' + connection.title + '» (' + connection.user + '@' + connection.host + '). '
      + 'Будут удалены все данные подключения и скопированные ключи. Восстановить их будет нельзя.'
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

  async function confirmDelete() {
    if (!pendingDelete || !deleteCheckEl.checked) return
    deleteGoEl.disabled = true
    const result = await api('delete', { id: pendingDelete.id, confirm: true })
    if (!result || result.ok !== true) {
      deleteGoEl.disabled = false
      deleteErrorEl.textContent = (result && result.message) || 'Не удалось удалить подключение'
      return
    }
    closeDeleteDialog()
    await refresh()
  }

  async function disconnect(connection) {
    await api('disconnect', { id: connection.id })
    await refresh()
  }

  function openAddDialog() {
    if (!addDialogEl) return
    addErrorEl.textContent = ''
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
    syncAddKeyRows()
    if (typeof addDialogEl.showModal === 'function') addDialogEl.showModal()
    else addDialogEl.setAttribute('open', '')
    if (hostInput) hostInput.focus()
  }

  function closeAddDialog() {
    if (!addDialogEl) return
    if (typeof addDialogEl.close === 'function') addDialogEl.close()
    else addDialogEl.removeAttribute('open')
  }

  function syncAddKeyRows() {
    if (!addDialogEl) return
    const auth = addDialogEl.querySelector('input[name="auth"]:checked')
    const keyMode = auth && auth.value === 'key'
    const keyBox = addDialogEl.querySelector('.key-box')
    if (keyBox) keyBox.hidden = !keyMode
    if (!keyMode) return
    const mode = addDialogEl.querySelector('input[name="key-mode"]:checked')
    const importMode = mode && mode.value === 'import'
    const fileRow = addDialogEl.querySelector('.key-file-row')
    if (fileRow) fileRow.hidden = !importMode
  }

  async function saveAddDialog() {
    const hostValue = addDialogEl.querySelector('.f-host').value.trim()
    const userValue = addDialogEl.querySelector('.f-user').value.trim()
    const portValue = Number(addDialogEl.querySelector('.f-port').value)
    if (hostValue === '' || userValue === '') {
      addErrorEl.textContent = 'Заполните хост и пользователя.'
      return
    }
    if (!Number.isInteger(portValue) || portValue <= 0 || portValue > 65535) {
      addErrorEl.textContent = 'Порт должен быть числом от 1 до 65535.'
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
    if (auth === 'key') {
      const modeInput = addDialogEl.querySelector('input[name="key-mode"]:checked')
      const mode = modeInput && modeInput.value === 'import' ? 'import' : 'generate'
      const passphrase = addDialogEl.querySelector('.k-passphrase').value
      payload.key = { mode, passphrase }
      if (mode === 'import') {
        const file = addDialogEl.querySelector('.k-file').files[0]
        if (!file) {
          addErrorEl.textContent = 'Выберите файл приватного ключа.'
          return
        }
        payload.key.content = await file.text()
      }
    }
    const result = await api('create', payload)
    if (!result || result.ok !== true) {
      addErrorEl.textContent = (result && result.message) || 'Не удалось добавить подключение'
      return
    }
    closeAddDialog()
    await refresh()
    const connection = state.connections.find((item) => item.id === result.connection?.id)
    if (connection !== undefined) openConnectDialog(connection)
  }

  function render() {
    if (!listEl) return
    if (countEl) countEl.textContent = String(state.connections.length)
    if (!state.loaded) {
      listEl.innerHTML = '<div class="empty">Загрузка…</div>'
      return
    }
    if (state.connections.length === 0) {
      listEl.innerHTML = '<div class="empty">Пока нет SSH-подключений.<br>Нажмите «+», чтобы добавить.</div>'
      return
    }
    listEl.innerHTML = state.connections.map((connection) => {
      const info = statusInfo(connection)
      const message = connection.message
        ? '<div class="conn-error">' + escapeHtml(connection.message) + '</div>'
        : ''
      return [
        '<div class="conn" data-id="' + escapeHtml(connection.id) + '">',
        '<div class="conn-line">',
        '<span class="dot ' + info.dot + '"></span>',
        '<span class="conn-main">',
        '<span class="name">' + escapeHtml(connection.title) + '</span>',
        '<span class="host">' + escapeHtml(connection.user + '@' + connection.host) + '</span>',
        '</span>',
        '<button class="conn-act" type="button" data-action="' + info.action + '">' + escapeHtml(info.label) + '</button>',
        '<button class="conn-del" type="button" title="Удалить подключение" aria-label="Удалить подключение">\u00d7</button>',
        '</div>',
        '<div class="conn-sub">' + escapeHtml(info.text) + '</div>',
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
          const info = statusInfo(connection)
          if (info.action === 'disconnect') void disconnect(connection)
          else openConnectDialog(connection)
        })
      }
      const remove = element.querySelector('.conn-del')
      if (remove) {
        remove.addEventListener('click', (event) => {
          event.stopPropagation()
          openDeleteDialog(connection)
        })
      }
    })
  }

  function build() {
    host = doc.createElement('section')
    host.id = 'bpnd-ide-ssh-block'
    host.setAttribute('aria-label', 'SSH-сессии')
    host.style.cssText = 'display:block;flex:0 0 auto;min-height:0;overflow:hidden;'
    shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = [
      '<style>',
      ':host{display:block;}',
      '*{box-sizing:border-box;}',
      '.wrap{height:100%;display:flex;flex-direction:column;color:inherit;font:inherit;',
      'border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);}',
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
      '.conn-line{display:flex;align-items:center;gap:7px;padding:0 8px 0 12px;min-width:0;}',
      '.dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.25;flex:0 0 auto;}',
      '.dot.on{background:#3fb950;opacity:1;}',
      '.dot.busy,.dot.warn{background:#d29922;opacity:1;}',
      '.dot.err{background:#e5534b;opacity:1;}',
      '.conn-main{display:flex;flex-direction:column;min-width:0;flex:1;}',
      '.name{font-size:13px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.host{font-size:11px;line-height:15px;opacity:.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.conn-act{appearance:none;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;height:22px;padding:0 7px;border-radius:5px;font:inherit;font-size:11px;line-height:20px;cursor:pointer;white-space:nowrap;flex:0 0 auto;}',
      '.conn-act:hover{background:color-mix(in srgb,currentColor 9%,transparent);}',
      '.conn-del{appearance:none;border:0;background:transparent;color:inherit;width:22px;height:22px;margin-right:2px;border-radius:4px;cursor:pointer;opacity:0;font-size:14px;line-height:22px;flex:0 0 auto;}',
      '.conn:hover .conn-del{opacity:.5;}',
      '.conn-del:hover{opacity:1;background:color-mix(in srgb,currentColor 10%,transparent);}',
      '.conn-sub{padding:0 12px 0 25px;font-size:11px;line-height:15px;opacity:.45;}',
      '.conn-error{padding:0 12px 0 25px;font-size:11px;line-height:15px;color:#e5534b;opacity:.9;}',
      '.empty{padding:10px 12px;font-size:12px;line-height:18px;opacity:.55;}',
      '.list::-webkit-scrollbar{width:6px;}',
      '.list::-webkit-scrollbar-thumb{background:color-mix(in srgb,currentColor 18%,transparent);border-radius:3px;}',
      '[hidden]{display:none !important;}',
      'dialog.modal{border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:10px;padding:0;width:380px;max-width:calc(100vw - 32px);background:var(--dsw-alias-bg-elevated,#242424);color:inherit;font:inherit;box-shadow:0 18px 50px rgba(0,0,0,.45);}',
      'dialog.modal::backdrop{background:rgba(0,0,0,.45);}',
      '.card{padding:16px;}',
      '.card-title{font-size:14px;font-weight:600;margin:0 0 12px;}',
      '.field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;}',
      '.field span{font-size:12px;opacity:.65;}',
      '.field input{height:30px;padding:0 8px;border-radius:6px;color:inherit;font:inherit;font-size:13px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:color-mix(in srgb,currentColor 4%,transparent);outline:none;}',
      '.field input:focus{border-color:color-mix(in srgb,currentColor 45%,transparent);}',
      '.auth{display:flex;gap:14px;margin:4px 0 12px;font-size:13px;}',
      '.auth label,.key-mode label{display:flex;align-items:center;gap:6px;cursor:pointer;}',
      '.key-box{border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:8px;padding:10px 10px 0;margin-bottom:8px;}',
      '.key-mode{display:flex;gap:14px;font-size:12px;margin:2px 0 10px;}',
      '.hint{font-size:11px;line-height:16px;opacity:.55;margin:0 0 8px;}',
      '.form-error{min-height:16px;font-size:12px;color:#e5534b;margin-bottom:8px;}',
      '.actions{display:flex;justify-content:flex-end;gap:8px;}',
      '.btn{appearance:none;height:30px;padding:0 12px;border-radius:6px;cursor:pointer;font:inherit;font-size:13px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;}',
      '.btn:hover{background:color-mix(in srgb,currentColor 8%,transparent);}',
      '.btn.primary{border-color:transparent;background:#2f6feb;color:#fff;}',
      '.btn.primary:hover{background:#3b7bf7;}',
      '.btn.danger{border-color:transparent;background:#c93c37;color:#fff;}',
      '.btn.danger:hover{background:#d94a45;}',
      '.btn:disabled{opacity:.45;cursor:default;}',
      '.del-check{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:17px;margin:10px 0 4px;opacity:.85;}',
      '.del-check input{margin:2px 0 0;}',
      '.hk-text{white-space:pre-wrap;font-size:12px;line-height:18px;opacity:.8;margin-bottom:10px;word-break:break-all;}',
      '</style>',
      '<div class="wrap">',
      '<div class="head" role="button" tabindex="0" aria-expanded="true">',
      '<span class="chev">\u25be</span>',
      '<span class="title">SSH-сессии</span>',
      '<span class="count">0</span>',
      '<span class="grow"></span>',
      '<button class="add" type="button" title="Добавить SSH-подключение">+</button>',
      '</div>',
      '<div class="body"><div class="list" role="tree"></div></div>',
      '</div>',
      '<dialog class="modal add-modal">',
      '<div class="card">',
      '<div class="card-title">Новое SSH-подключение</div>',
      '<label class="field"><span>Название (необязательно)</span><input class="f-title" placeholder="devbox"></label>',
      '<label class="field"><span>Хост</span><input class="f-host" placeholder="192.168.1.10 или devbox.local"></label>',
      '<label class="field"><span>Порт</span><input class="f-port" value="22" inputmode="numeric"></label>',
      '<label class="field"><span>Пользователь</span><input class="f-user" placeholder="panda"></label>',
      '<div class="auth">',
      '<label><input type="radio" name="auth" value="password" checked> Логин и пароль</label>',
      '<label><input type="radio" name="auth" value="key"> SSH-ключ</label>',
      '</div>',
      '<div class="key-box" hidden>',
      '<div class="key-mode">',
      '<label><input type="radio" name="key-mode" value="generate" checked> Сгенерировать ключ</label>',
      '<label><input type="radio" name="key-mode" value="import"> Использовать файл</label>',
      '</div>',
      '<label class="field"><span>Парольная фраза ключа (необязательно)</span><input class="k-passphrase" type="password" autocomplete="off"></label>',
      '<label class="field key-file-row" hidden><span>Файл приватного ключа</span><input class="k-file" type="file"></label>',
      '</div>',
      '<div class="form-error f-error"></div>',
      '<div class="actions">',
      '<button class="btn f-cancel" type="button">Отмена</button>',
      '<button class="btn primary f-save" type="button">Добавить</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal connect-modal">',
      '<div class="card">',
      '<div class="card-title connect-title">Подключение</div>',
      '<label class="field row-password"><span>Пароль</span><input class="c-password" type="password" autocomplete="off"></label>',
      '<div class="row-key">',
      '<div class="hint key-hint"></div>',
      '<label class="field"><span>Другой файл ключа (необязательно)</span><input class="c-key" type="file"></label>',
      '<label class="field"><span>Парольная фраза ключа (если есть)</span><input class="c-passphrase" type="password" autocomplete="off"></label>',
      '</div>',
      '<div class="form-error c-error"></div>',
      '<div class="actions">',
      '<button class="btn c-cancel" type="button">Отмена</button>',
      '<button class="btn primary c-go" type="button">Подключиться</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal hk-modal">',
      '<div class="card">',
      '<div class="card-title">Подтверждение сервера</div>',
      '<div class="hk-text"></div>',
      '<div class="form-error hk-error"></div>',
      '<div class="actions">',
      '<button class="btn hk-cancel" type="button">Отмена</button>',
      '<button class="btn primary hk-go" type="button">Доверять и подключиться</button>',
      '</div>',
      '</div>',
      '</dialog>',
      '<dialog class="modal del-modal">',
      '<div class="card">',
      '<div class="card-title">Удалить подключение?</div>',
      '<div class="hint del-text"></div>',
      '<label class="del-check"><input type="checkbox" class="del-confirm"> Я понимаю, что данные подключения и скопированные ключи будут удалены без возможности восстановления.</label>',
      '<div class="form-error del-error"></div>',
      '<div class="actions">',
      '<button class="btn del-cancel" type="button">Отмена</button>',
      '<button class="btn danger del-go" type="button" disabled>Удалить</button>',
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
    connectDialogEl = shadow.querySelector('.connect-modal')
    connectTitleEl = shadow.querySelector('.connect-title')
    connectPasswordRow = shadow.querySelector('.row-password')
    connectKeyRow = shadow.querySelector('.row-key')
    connectPasswordEl = shadow.querySelector('.c-password')
    connectKeyEl = shadow.querySelector('.c-key')
    connectPassphraseEl = shadow.querySelector('.c-passphrase')
    connectKeyHintEl = shadow.querySelector('.key-hint')
    connectErrorEl = shadow.querySelector('.c-error')
    hostkeyDialogEl = shadow.querySelector('.hk-modal')
    hostkeyTextEl = shadow.querySelector('.hk-text')
    hostkeyErrorEl = shadow.querySelector('.hk-error')
    deleteDialogEl = shadow.querySelector('.del-modal')
    deleteTextEl = shadow.querySelector('.del-text')
    deleteCheckEl = shadow.querySelector('.del-confirm')
    deleteGoEl = shadow.querySelector('.del-go')
    deleteErrorEl = shadow.querySelector('.del-error')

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

    const addButton = shadow.querySelector('.add')
    if (addButton) addButton.addEventListener('click', (event) => { event.stopPropagation(); openAddDialog() })
    const cancelButton = shadow.querySelector('.f-cancel')
    if (cancelButton) cancelButton.addEventListener('click', closeAddDialog)
    const saveButton = shadow.querySelector('.f-save')
    if (saveButton) saveButton.addEventListener('click', () => { void saveAddDialog() })
    if (addDialogEl) {
      addDialogEl.addEventListener('click', (event) => { if (event.target === addDialogEl) closeAddDialog() })
      addDialogEl.addEventListener('change', (event) => {
        if (event.target && (event.target.name === 'auth' || event.target.name === 'key-mode')) syncAddKeyRows()
      })
    }

    const connectCancel = shadow.querySelector('.c-cancel')
    if (connectCancel) connectCancel.addEventListener('click', closeConnectDialog)
    const connectGo = shadow.querySelector('.c-go')
    if (connectGo) connectGo.addEventListener('click', () => { void submitConnect() })
    if (connectDialogEl) {
      connectDialogEl.addEventListener('click', (event) => { if (event.target === connectDialogEl) closeConnectDialog() })
    }

    const hostkeyCancel = shadow.querySelector('.hk-cancel')
    if (hostkeyCancel) hostkeyCancel.addEventListener('click', closeHostKeyDialog)
    const hostkeyGo = shadow.querySelector('.hk-go')
    if (hostkeyGo) hostkeyGo.addEventListener('click', () => { void trustHostKey() })
    if (hostkeyDialogEl) {
      hostkeyDialogEl.addEventListener('click', (event) => { if (event.target === hostkeyDialogEl) closeHostKeyDialog() })
    }

    const deleteCancel = shadow.querySelector('.del-cancel')
    if (deleteCancel) deleteCancel.addEventListener('click', closeDeleteDialog)
    if (deleteCheckEl) {
      deleteCheckEl.addEventListener('change', () => {
        if (deleteGoEl) deleteGoEl.disabled = deleteCheckEl.checked !== true
      })
    }
    if (deleteGoEl) deleteGoEl.addEventListener('click', () => { void confirmDelete() })
    if (deleteDialogEl) {
      deleteDialogEl.addEventListener('click', (event) => { if (event.target === deleteDialogEl) closeDeleteDialog() })
    }

    applyLayout()
    render()
    void refresh()
    if (pollTimer) window.clearInterval(pollTimer)
    pollTimer = window.setInterval(() => { void refresh() }, 3000)
  }

  function applyLayout() {
    if (!host || !bodyEl) return
    const collapsed = prefs.collapsed === true
    bodyEl.style.display = collapsed ? 'none' : ''
    if (chevronEl) chevronEl.textContent = collapsed ? '\u25b8' : '\u25be'
    if (headEl) headEl.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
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

  sync()
  void refresh()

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
    try { observer.disconnect() } catch { /* already gone */ }
    window.removeEventListener('resize', onResize)
    if (pollTimer) window.clearInterval(pollTimer)
    if (frame) window.cancelAnimationFrame(frame)
    if (consentEl !== null) closeConsent()
    if (host && host.parentElement) host.remove()
    host = null
    shadow = null
  }
}

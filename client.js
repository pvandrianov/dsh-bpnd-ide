/**
 * Client half of dsh-bpnd-ide: one right-Sidebar tab type with two faces.
 *
 * Opened by kind from the guide it is the workspace page: the file tree.
 * Opened by a `dsh-resource://file/session/...` address it is the file area:
 * the file is read through the core `workspaceFiles` Remote and drawn with line
 * numbers. Both faces keep the selected zoom, which is one root font size: every
 * size below is `em` and every glyph is inline SVG, so scaling is vector.
 */

window.__ModuleLoader__.load({
  id: 'dsh-bpnd-ide',

  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef } = React

    const NS = 'bpnd-ide'
    const KIND = 'bpnd-ide.editor'
    const ID = 'dsh-bpnd-ide'
    const TITLE = 'BPND IDE'

    /** Base font size at 100% zoom; every size below is relative to it. */
    const BASE_PX = 13

    /** Longest file we read page by page for one navigation target. */
    const TARGET_PAGE_LIMIT = 12

    /** Extensions the editor claims; anything else falls through to other viewers. */
    const CLAIMED = /\.(c|h|cpp|hpp|cc|hh|cs|jsonc?|xml|md|markdown|ya?ml|toml|conf|properties|env|lock|csv|tsv|sql|graphql|gql|js|mjs|cjs|jsx|ts|tsx|css|scss|sass|less|html?|sqf|txt|log|ini|cfg|sh|bash|zsh|ps1|psm1|bat|cmd|go|rs|java|kt|php|rb|lua|pl|r|swift|dart|vue|svelte|astro|rst|tex|adoc)$/i

    /** Names never listed, whatever the hidden toggle says. */
    const ALWAYS_HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.idea', '.vscode'])

    /**
     * Icon palette: "ext topColor bottomColor" per line, grouped by family.
     * Keeping it as text keeps the table readable next to the code.
     */
    const PALETTE = Object.fromEntries(`
      js 7CC0F0 2E6FB0
      mjs 7CC0F0 2E6FB0
      cjs 7CC0F0 2E6FB0
      jsx 7CC0F0 2E6FB0
      ts 7AA8FF 245CBE
      tsx 7AA8FF 245CBE
      c 8FA8FF 3A55C8
      h 8FA8FF 3A55C8
      cpp 8FA8FF 3A55C8
      cc 8FA8FF 3A55C8
      hpp 8FA8FF 3A55C8
      hh 8FA8FF 3A55C8
      cs 8FA8FF 3A55C8
      go 79D7E8 2A8FA8
      rs E09A6A B05A2A
      java E8A06A B0602A
      kt B08CFF 6C4AC8
      swift FFA06A C85A2A
      dart 6AC8E8 2A8AB0
      rb F07A7A B02A2A
      php A79BF0 6A5AC8
      lua 7A9BF0 2A4AA8
      pl 8CA8F0 3A5AB0
      r 7AA8FF 2C62C8
      py 6ADB9B 1E8F5A
      sh 8CD98C 3A8F3A
      bash 8CD98C 3A8F3A
      zsh 8CD98C 3A8F3A
      ps1 7AB8F0 2A6AB0
      psm1 7AB8F0 2A6AB0
      bat B8BCC6 7A808C
      cmd B8BCC6 7A808C
      vue 6ADB9B 2A8F5A
      svelte FF8A6A C84A2A
      astro C08CFF 7A4AC8
      css BB8CFF 7844C8
      scss BB8CFF 7844C8
      sass BB8CFF 7844C8
      less C89CFF 8A58C8
      html FF9B6A C8592A
      htm FF9B6A C8592A
      xml FFB070 C86A2A
      svg F0C05A B08020
      md 56CCD6 188496
      markdown 56CCD6 188496
      rst 7AB8B0 2A7A70
      tex 8CB88C 3A7A3A
      adoc 8CB8C8 3A7A88
      json F6BE60 CB841E
      jsonc F6BE60 CB841E
      yml AC96FA 6C4AC8
      yaml AC96FA 6C4AC8
      toml F0A868 C87020
      ini D0B070 907020
      cfg D0B070 907020
      conf D0B070 907020
      properties D0B070 907020
      env D0B070 907020
      lock C0B080 807030
      csv 9CD17A 4A9030
      tsv 9CD17A 4A9030
      sql 6AC8D8 2A8AA0
      graphql E88AC8 B04090
      gql E88AC8 B04090
      pdf F07A7A B02A2A
      doc 7AA8E8 2A5AB0
      docx 7AA8E8 2A5AB0
      xls 7AC88A 2A8A4A
      xlsx 7AC88A 2A8A4A
      ppt F0A070 C0602A
      pptx F0A070 C0602A
      png FF8FB1 C84A78
      jpg FF8FB1 C84A78
      jpeg FF8FB1 C84A78
      gif FF8FB1 C84A78
      webp FF8FB1 C84A78
      bmp FF8FB1 C84A78
      ico FF8FB1 C84A78
      mp3 C79CFF 8A5AC8
      ogg C79CFF 8A5AC8
      wav C79CFF 8A5AC8
      flac C79CFF 8A5AC8
      mp4 FF7A9A C03A60
      webm FF7A9A C03A60
      mov FF7A9A C03A60
      avi FF7A9A C03A60
      woff B0B4BE 7A7F8A
      woff2 B0B4BE 7A7F8A
      ttf B0B4BE 7A7F8A
      otf B0B4BE 7A7F8A
      zip C8B49A 8A7050
      7z C8B49A 8A7050
      rar C8B49A 8A7050
      gz C8B49A 8A7050
      tar C8B49A 8A7050
      bz2 C8B49A 8A7050
      sqf A8C96A 6E8F2A
      pbo B8A86A 807030
      paa B8A86A 807030
      p3d A8C96A 6E8F2A
      rvmat A8C96A 6E8F2A
      bisign B0B4BE 7A7F8A
      wss A8C96A 6E8F2A
      txt C8CCD4 7A808C
      log C8CCD4 7A808C
    `.trim().split('\n').map((line) => {
      const [ext, top, bottom] = line.trim().split(/\s+/)
      return [ext, [`#${top}`, `#${bottom}`]]
    }))

    /** Files whose meaning comes from the name, not an extension. */
    const NAME_STYLE = {
      Makefile: ['MK', '#B8A86A', '#807030'],
      Dockerfile: ['DK', '#7AB8F0', '#2A6AB0'],
      LICENSE: ['LIC', '#D0B070', '#907020'],
      'LICENSE.md': ['LIC', '#D0B070', '#907020'],
      README: ['RD', '#56CCD6', '#188496'],
      CHANGELOG: ['CHG', '#56CCD6', '#188496'],
      '.gitignore': ['IGN', '#C8CCD4', '#7A808C'],
      '.gitattributes': ['ATT', '#C8CCD4', '#7A808C'],
      '.editorconfig': ['EDC', '#D0B070', '#907020'],
      '.env': ['ENV', '#D0B070', '#907020'],
      '.npmrc': ['NPM', '#F07A7A', '#B02A2A'],
    }

    /** Explicit labels for extensions whose four-letter cut reads badly. */
    const ABBR = {
      properties: 'PROP',
      graphql: 'GQL',
      gql: 'GQL',
      markdown: 'MD',
      jsonc: 'JSON',
      svelte: 'SVLT',
      astro: 'AST',
      ps1: 'PS1',
      psm1: 'PSM',
      sh: 'SH',
      bash: 'SH',
      zsh: 'SH',
      yml: 'YML',
      yaml: 'YAML',
      html: 'HTML',
      htm: 'HTML',
      scss: 'SCSS',
      sass: 'SASS',
      less: 'LESS',
      toml: 'TOML',
      webp: 'WEBP',
      jpeg: 'JPG',
      flac: 'FLAC',
      woff2: 'WOFF',
      bisign: 'SIGN',
      rvmat: 'MAT',
      p3d: 'P3D',
      png: 'PNG',
      jpg: 'JPG',
      gif: 'GIF',
      mjs: 'MJS',
      cjs: 'CJS',
      json: 'JSON',
    }

    const GENERIC = ['#E6EAF0', '#B0B5BE']

    /** Resolve label and gradient for one entry name. */
    function styleFor(name) {
      const ext = extensionOf(name)
      if (ext && PALETTE[ext]) {
        return { colors: PALETTE[ext], label: ABBR[ext] ?? ext.slice(0, 4).toUpperCase() }
      }
      const byName = NAME_STYLE[name]
      if (byName) return { colors: [byName[1], byName[2]], label: byName[0] }
      // Unknown extension or none: a plain light sheet, as agreed.
      return { colors: GENERIC, label: '' }
    }

    const dicts = {
      en: {
        title: 'BPND IDE',
        loading: 'Loading…',
        error: 'Cannot read folder',
        refresh: 'Refresh',
        hidden: 'Hidden',
        truncated: 'Listing truncated',
        emptyFolder: 'Empty folder',
        icon: 'Show hidden entries',
        zoomIn: 'Zoom in',
        zoomOut: 'Zoom out',
        zoomReset: 'Reset to 100%',
        watchOff: 'Live updates unavailable - use Refresh',
        readOnly: 'read-only',
        loadMore: 'Load more lines',
        lines: 'lines',
        emptyFile: 'Empty file',
        notText: 'This file is not plain text',
        tooLarge: 'This file is too large to show',
        notFound: 'File not found',
        notRegular: 'This is not a regular file',
        openFile: 'Open a file from the workspace tree',
        guideDescription: 'Workspace tree and file viewer',
      },
      ru: {
        title: 'BPND IDE',
        loading: 'Загрузка…',
        error: 'Не удалось прочитать папку',
        refresh: 'Обновить',
        hidden: 'Скрытые',
        truncated: 'Список обрезан',
        emptyFolder: 'Папка пуста',
        icon: 'Показывать скрытые',
        zoomIn: 'Крупнее',
        zoomOut: 'Мельче',
        zoomReset: 'Сбросить на 100%',
        watchOff: 'Автообновление недоступно — нажмите «Обновить»',
        readOnly: 'только чтение',
        loadMore: 'Показать ещё строки',
        lines: 'строк',
        emptyFile: 'Пустой файл',
        notText: 'Файл не является текстовым',
        tooLarge: 'Файл слишком большой для просмотра',
        notFound: 'Файл не найден',
        notRegular: 'Это не обычный файл',
        openFile: 'Откройте файл в дереве workspace',
        guideDescription: 'Дерево workspace и просмотр файлов',
      },
    }

    const fallbackT = (key) => dicts.en[key] ?? key

    /** Panel zoom: persisted per browser profile, one step at a time. */
    const ZOOM_KEY = 'bpnd-ide.zoom.v1'
    const ZOOM_MIN = 0.7
    const ZOOM_MAX = 2
    const ZOOM_STEP = 0.1

    function readZoom() {
      try {
        const value = Number(localStorage.getItem(ZOOM_KEY))
        return Number.isFinite(value) && value >= ZOOM_MIN && value <= ZOOM_MAX ? value : 1
      } catch {
        return 1
      }
    }

    function stepZoom(value, delta) {
      return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((value + delta) * 10) / 10))
    }

    /**
     * One zoom shared by every open panel, so the tree and the file area keep
     * the same size while both are on screen (split panes) and after switching.
     */
    let zoomValue = readZoom()
    const zoomWatchers = new Set()

    function useZoom() {
      const [zoom, setLocal] = useState(zoomValue)
      useEffect(() => {
        zoomWatchers.add(setLocal)
        setLocal(zoomValue)
        return () => { zoomWatchers.delete(setLocal) }
      }, [])
      const setZoom = useCallback((next) => {
        const value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((typeof next === 'function' ? next(zoomValue) : next) * 10) / 10))
        if (value === zoomValue) return
        zoomValue = value
        try { localStorage.setItem(ZOOM_KEY, String(zoomValue)) } catch { /* ignore quota */ }
        for (const watcher of zoomWatchers) watcher(zoomValue)
      }, [])
      return [zoom, setZoom]
    }

    /** Build the workspace address of one relative path for this session. */
    function addressFor(sessionId, rel) {
      const encoded = rel.split('/').map(encodeURIComponent).join('/')
      return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${encoded}`
    }

    /** Folders first, then natural name order. */
    function sorted(entries) {
      return [...entries].sort((left, right) => {
        const leftDir = left.type === 'directory'
        const rightDir = right.type === 'directory'
        if (leftDir !== rightDir) return leftDir ? -1 : 1
        return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
      })
    }

    /** Extension of a name, lowercase, without dots. */
    function extensionOf(name) {
      const index = name.lastIndexOf('.')
      return index <= 0 ? '' : name.slice(index + 1).toLowerCase()
    }

    /** Whether an address names a workspace file this panel can read. */
    function isFileAddress(address) {
      return typeof address === 'string' && address.startsWith('dsh-resource://file/session/')
    }

    /**
     * Split a file address into the session that authorizes the read and the
     * workspace path. `undefined` for a page address or a malformed one.
     */
    function fileOf(address) {
      if (!isFileAddress(address)) return undefined
      try {
        const parts = new URL(address).pathname.split('/').filter(Boolean)
        const session = parts.indexOf('session')
        if (session < 0 || parts.length < session + 3) return undefined
        const path = parts.slice(session + 2).map((part) => decodeURIComponent(part)).join('/')
        if (path === '') return undefined
        return {
          sessionId: decodeURIComponent(parts[session + 1]),
          path,
          name: path.split('/').at(-1) ?? path,
        }
      } catch {
        return undefined
      }
    }

    /** The 1-based line a navigation asked for, when it named one. */
    function wantedLine(navigation) {
      const value = navigation?.params?.line
      return Number.isInteger(value) && value > 0 ? value : undefined
    }

    /** Bytes as a short human-readable size. */
    function formatBytes(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return `${bytes} B`
      const units = ['KB', 'MB', 'GB']
      let value = bytes / 1024
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
      }
      return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
    }

    /** Localized explanation of a failed page read. */
    function readError(t, error) {
      switch (error?.code) {
        case 'workspace-file/not-text': return t('notText')
        case 'workspace-file/too-large': return t('tooLarge')
        case 'workspace-file/not-found': return t('notFound')
        case 'workspace-file/not-regular-file': return t('notRegular')
        default: return error?.message ? String(error.message) : t('error')
      }
    }

    /** Tab chip text for an address: a file's name, or the page's brand. */
    function title(address) {
      if (!isFileAddress(address)) return TITLE
      return fileOf(address)?.name ?? TITLE
    }

    /**
     * A page icon: A-series proportions (1 : 1.414), padded so the type label
     * may run past the sheet, gradient by file type.
     */
    function PageIcon({ name }) {
      const { colors, label } = styleFor(name)
      const [top, bottom] = colors
      const gid = `bpnd-g-${top.slice(1)}`
      return h('svg', {
        viewBox: '0 0 23 21', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.77em', height: '1.62em' },
      },
        h('defs', null,
          h('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 },
            h('stop', { offset: 0, stopColor: top }),
            h('stop', { offset: 1, stopColor: bottom }),
          ),
        ),
        // sheet: x 4..19, y 1..20.2, folded corner 3 units
        h('path', { d: 'M4.6 1 H16 L19 4 V20.2 H4.6 Z', fill: `url(#${gid})` }),
        h('path', { d: 'M16 1 L19 4 H16 Z', fill: '#000', opacity: 0.22 }),
        h('path', { d: 'M16 1 L19 4', stroke: '#fff', strokeOpacity: 0.55, strokeWidth: 0.9 }),
        label === ''
          ? null
          : h('text', {
            x: 11.8, y: 11, textAnchor: 'middle', dominantBaseline: 'central',
            fontSize: 7.2, fontWeight: 700, fill: '#fff', fontFamily: 'inherit',
            style: { paintOrder: 'stroke' }, stroke: 'rgba(0,0,0,0.42)', strokeWidth: 2.2,
            strokeLinejoin: 'round',
          }, label),
      )
    }

    /** The folder: a page turned 90 degrees with a tab on top. */
    function FolderIcon() {
      return h('svg', {
        viewBox: '0 0 21 17', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.62em', height: '1.31em' },
      },
        h('defs', null,
          h('linearGradient', { id: 'bpnd-g-folder-back', x1: 0, y1: 0, x2: 0, y2: 1 },
            h('stop', { offset: 0, stopColor: '#DFA43C' }),
            h('stop', { offset: 1, stopColor: '#BA7E1C' }),
          ),
          h('linearGradient', { id: 'bpnd-g-folder-front', x1: 0, y1: 0, x2: 0, y2: 1 },
            h('stop', { offset: 0, stopColor: '#FACE70' }),
            h('stop', { offset: 1, stopColor: '#E4A42E' }),
          ),
        ),
        h('rect', { x: 0.6, y: 3.4, width: 19.8, height: 12.4, rx: 1.8, fill: 'url(#bpnd-g-folder-back)' }),
        h('rect', { x: 0.6, y: 0.9, width: 8.8, height: 4.5, rx: 1.2, fill: 'url(#bpnd-g-folder-back)' }),
        h('rect', { x: 0.6, y: 5.6, width: 19.8, height: 11, rx: 1.8, fill: 'url(#bpnd-g-folder-front)' }),
        h('path', { d: 'M1.2 5.7 H19.8', stroke: 'rgba(150,96,12,0.5)', strokeWidth: 1 }),
      )
    }

    /** Disclosure chevron. */
    function Chevron({ open }) {
      return h('svg', {
        viewBox: '0 0 10 8', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '0.77em', height: '0.62em' },
      },
        h('path', {
          d: open ? 'M1 2 L5 6 L9 2' : 'M2.5 1 L6.5 4 L2.5 7',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** One tree row. */
    function Row({ node, path, depth, expanded, onToggle, onOpen }) {
      const isDir = node.type === 'directory'
      const isOpen = expanded.has(path)
      return h('div', {
        className: 'bpnd-row',
        style: { paddingLeft: `${(10 + depth * 14) / BASE_PX}em` },
        role: 'treeitem',
        'aria-expanded': isDir ? isOpen : undefined,
        tabIndex: 0,
        onClick: () => (isDir ? onToggle(path) : onOpen(path)),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            isDir ? onToggle(path) : onOpen(path)
          }
        },
      },
        isDir ? h('span', { className: 'bpnd-chev' }, h(Chevron, { open: isOpen })) : h('span', { className: 'bpnd-chev is-empty' }),
        isDir ? h(FolderIcon) : h(PageIcon, { name: node.name }),
        h('span', { className: 'bpnd-name' }, node.name),
      )
    }

    /** The workspace tree: lazy listings plus one change watch per expanded folder. */
    function Tree({ sessionId, remote, onOpen, t }) {
      const [expanded, setExpanded] = useState(() => new Set(['']))
      const [nodes, setNodes] = useState(() => new Map())
      const [showHidden, setShowHidden] = useState(false)
      const [watchFailed, setWatchFailed] = useState(false)
      const alive = useRef(true)
      const nodesRef = useRef(nodes)
      const watches = useRef(new Map())
      const timers = useRef(new Map())

      useEffect(() => { nodesRef.current = nodes }, [nodes])

      useEffect(() => () => {
        alive.current = false
        for (const controller of watches.current.values()) controller.abort()
        watches.current.clear()
        for (const timer of timers.current.values()) clearTimeout(timer)
        timers.current.clear()
      }, [])

      const load = useCallback(async (path, silent) => {
        const current = nodesRef.current.get(path)
        if (!silent || current === undefined || current.status !== 'ready') {
          setNodes((prev) => new Map(prev).set(path, { status: 'loading' }))
        }
        let next
        try {
          // The remote rejects an empty path; `.` resolves to the workspace root.
          const result = await remote.workspaceFiles.list(sessionId, path === '' ? '.' : path)
          if (result && result.ok === true) {
            next = { status: 'ready', entries: sorted(result.value.entries ?? []), truncated: result.value.truncated === true }
          } else {
            next = { status: 'error', error: result?.error?.message ?? t('error') }
          }
        } catch (error) {
          next = { status: 'error', error: String(error?.message ?? error) }
        }
        if (!alive.current) return
        setNodes((prev) => new Map(prev).set(path, next))
      }, [remote, sessionId, t])

      const loadRef = useRef(load)
      useEffect(() => { loadRef.current = load }, [load])

      /** Coalesce bursts of change frames into one re-read per folder. */
      const schedule = useCallback((path) => {
        const pending = timers.current.get(path)
        if (pending !== undefined) clearTimeout(pending)
        timers.current.set(path, setTimeout(() => {
          timers.current.delete(path)
          void loadRef.current(path, true)
        }, 150))
      }, [])

      /** Follow one folder's direct entries; the host closes the watch with the signal. */
      const watch = useCallback((path) => {
        if (typeof remote.workspaceFiles?.changes !== 'function') return
        if (watches.current.has(path)) return
        const controller = new AbortController()
        watches.current.set(path, controller)
        const target = path === '' ? '.' : path
        void (async () => {
          try {
            for await (const frame of remote.workspaceFiles.changes(sessionId, target, controller.signal)) {
              if (!alive.current) return
              if (frame && frame.kind === 'change') schedule(path)
            }
          } catch (error) {
            watches.current.delete(path)
            if (controller.signal.aborted || !alive.current) return
            setWatchFailed(true)
            console.warn('[bpnd-ide] change watch unavailable for', target, error)
          }
        })()
      }, [remote, sessionId, schedule])

      useEffect(() => {
        watch('')
        void load('', false)
      }, [watch, load])

      const toggle = useCallback((path) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else {
            next.add(path)
            if (!nodesRef.current.has(path)) void load(path, false)
            watch(path)
          }
          return next
        })
      }, [load, watch])

      const refresh = useCallback(() => {
        for (const path of ['', ...expanded]) {
          void load(path, true)
          watch(path)
        }
      }, [expanded, load, watch])

      const rows = []
      const note = (key, path, depth, text, error) => rows.push(h('div', {
        key: `${path}:${key}`, className: 'bpnd-note' + (error ? ' is-error' : ''),
        style: { paddingLeft: `${(10 + depth * 14) / BASE_PX}em` },
      }, text))

      const walk = (path, depth) => {
        const node = nodes.get(path)
        if (!node) return
        if (node.status === 'loading') { note('loading', path, depth, t('loading')); return }
        if (node.status === 'error') { note('error', path, depth, node.error, true); return }
        if (node.status !== 'ready') return
        const items = node.entries.filter((entry) => !ALWAYS_HIDDEN.has(entry.name) && (showHidden || !entry.name.startsWith('.')))
        if (items.length === 0 && path !== '') { note('empty', path, depth, t('emptyFolder')); return }
        for (const entry of items) {
          const childPath = path === '' ? entry.name : `${path}/${entry.name}`
          rows.push(h(Row, { key: childPath, node: entry, path: childPath, depth, expanded, onToggle: toggle, onOpen }))
          if (entry.type === 'directory' && expanded.has(childPath)) walk(childPath, depth + 1)
        }
        if (node.truncated) note('cut', path, depth, t('truncated'))
      }
      walk('', 0)

      return h(React.Fragment, null,
        h('div', { className: 'bpnd-toolbar' },
          h('span', { className: 'bpnd-root' }, 'workspace'),
          h('div', { className: 'bpnd-actions' },
            h('button', {
              type: 'button', className: 'bpnd-btn' + (showHidden ? ' is-on' : ''),
              onClick: () => setShowHidden((value) => !value), title: t('icon'),
            }, t('hidden')),
            h('button', { type: 'button', className: 'bpnd-btn', onClick: refresh, title: t('refresh') }, t('refresh')),
          ),
        ),
        watchFailed ? h('div', { className: 'bpnd-note' }, t('watchOff')) : null,
        h('div', { className: 'bpnd-rows', role: 'tree' }, rows),
      )
    }

    /** Zoom buttons shared by the tree page and the file area. */
    function ZoomControls({ zoom, setZoom, t }) {
      return h('div', { className: 'bpnd-zoom' },
        h('button', {
          type: 'button', className: 'bpnd-zbtn', title: t('zoomOut'),
          onClick: () => setZoom((value) => stepZoom(value, -ZOOM_STEP)),
        }, '−'),
        h('button', {
          type: 'button', className: 'bpnd-zval', title: t('zoomReset'),
          onClick: () => setZoom(1),
        }, `${Math.round(zoom * 100)}%`),
        h('button', {
          type: 'button', className: 'bpnd-zbtn', title: t('zoomIn'),
          onClick: () => setZoom((value) => stepZoom(value, ZOOM_STEP)),
        }, '+'),
      )
    }

    /** The workspace page: the tree, whose rows open files as resource tabs. */
    function TreePanel({ sessionId, remote, sidebarRight, info, t }) {
      const [zoom, setZoom] = useZoom()
      const actions = info?.tab?.actions
      const panel = info?.panel

      const open = useCallback((rel) => {
        const address = addressFor(sessionId, rel)
        // A tab's own actions place the file in this tab's pane, which is where
        // the tree is; a floating page keeps its panel. `openResourceIn` is the
        // fallback for a host that does not pass tab information.
        if (typeof actions?.openResource === 'function') {
          actions.openResource(address, panel === undefined || panel.isFloating ? undefined : { paneId: panel.id })
          return
        }
        if (typeof sidebarRight?.openResourceIn === 'function') {
          sidebarRight.openResourceIn(sessionId, address, { destination: 'sidebar' })
        }
      }, [actions, panel, sessionId, sidebarRight])

      return h('div', { className: 'bpnd-panel', 'data-bpnd-ide': 'tree' },
        h('style', null, CSS),
        h('div', { className: 'bpnd-head' },
          h('span', { className: 'bpnd-title' }, t('title')),
          h(ZoomControls, { zoom, setZoom, t }),
        ),
        // Zoom is one font size: every size inside is em, SVG scales as vector.
        h('div', { className: 'bpnd-body', style: { fontSize: `${BASE_PX * zoom}px` } },
          h(Tree, { sessionId, remote, onOpen: open, t }),
        ),
      )
    }

    /**
     * One file, read page by page through the core `workspaceFiles` Remote:
     * line-numbered text, a target line from navigation, and a footer with the
     * loaded size. Reading more is on scroll near the end or on the button.
     */
    function FileView({ address, remote, t, signal, target, revision }) {
      const file = useMemo(() => fileOf(address), [address])
      const [pages, setPages] = useState([])
      const pagesRef = useRef(pages)
      const [status, setStatus] = useState('loading')
      const [error, setError] = useState(undefined)
      const [eof, setEof] = useState(false)
      const eofRef = useRef(false)
      const [bytes, setBytes] = useState(undefined)
      const [busy, setBusy] = useState(false)
      const busyRef = useRef(false)
      const alive = useRef(true)
      const scroller = useRef(null)
      const revealed = useRef('')
      const [flash, setFlash] = useState(0)
      const flashTimer = useRef(0)

      const load = useCallback(async (offset) => {
        if (file === undefined || busyRef.current) return false
        busyRef.current = true
        setBusy(true)
        try {
          const result = await remote.workspaceFiles.read(file.sessionId, file.path, { offset }, signal)
          if (!alive.current) return false
          if (!result || result.ok !== true) {
            setError(result?.error ?? { message: t('error') })
            setStatus('error')
            return false
          }
          const page = result.value
          const next = [...pagesRef.current, { offset: page.offset, text: page.text, lines: page.lines }]
          pagesRef.current = next
          setPages(next)
          setBytes(page.bytes)
          eofRef.current = page.eof === true
          setEof(page.eof === true)
          setStatus('ready')
          return true
        } catch (cause) {
          if (alive.current) {
            setError({ message: String(cause?.message ?? cause) })
            setStatus('error')
          }
          return false
        } finally {
          busyRef.current = false
          if (alive.current) setBusy(false)
        }
      }, [file, remote, signal, t])
      const loadRef = useRef(load)
      useEffect(() => { loadRef.current = load }, [load])

      // A tab's content identity never changes, so this reads the file once.
      useEffect(() => {
        alive.current = true
        pagesRef.current = []
        eofRef.current = false
        revealed.current = ''
        setPages([])
        setEof(false)
        setError(undefined)
        setStatus('loading')
        setBytes(undefined)
        void loadRef.current(1)
        return () => {
          alive.current = false
          if (flashTimer.current) clearTimeout(flashTimer.current)
        }
      }, [address])

      const tail = pages.at(-1)
      const loadedThrough = tail === undefined ? 0 : tail.offset + tail.lines - 1

      const loadNext = useCallback(() => {
        if (eofRef.current || busyRef.current) return
        const last = pagesRef.current.at(-1)
        void loadRef.current(last === undefined ? 1 : last.offset + last.lines)
      }, [])

      // Answer a line navigation once: read pages until it is loaded, then put
      // it in the middle of the viewport and flash it. The guard bounds one
      // navigation, so a link to line 500000 does not read the whole file.
      useEffect(() => {
        if (target === undefined) return
        const key = `${revision}:${target}`
        if (revealed.current === key) return
        const last = pagesRef.current.at(-1)
        const through = last === undefined ? 0 : last.offset + last.lines - 1
        if (target > through) {
          if (!eofRef.current && status === 'ready' && pagesRef.current.length < TARGET_PAGE_LIMIT && !busyRef.current) {
            void loadRef.current(through + 1)
          }
          return
        }
        const row = scroller.current?.querySelector(`[data-line="${target}"]`)
        if (!row) return
        revealed.current = key
        const box = scroller.current
        if (box) box.scrollTop = Math.max(0, row.offsetTop - box.clientHeight / 2)
        setFlash(target)
        if (flashTimer.current) clearTimeout(flashTimer.current)
        flashTimer.current = setTimeout(() => { if (alive.current) setFlash(0) }, 1800)
      }, [pages, eof, status, target, revision])

      // A page's text joins its lines with `\\n` and carries no final one, so
      // concatenating the split pages keeps the source line numbers intact.
      const lines = useMemo(() => {
        const out = []
        for (const page of pages) {
          if (page.lines === 0) continue
          for (const line of page.text.split('\n')) out.push(line)
        }
        return out
      }, [pages])

      if (file === undefined) {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice' }, t('openFile')))
      }
      if (status === 'error' && pages.length === 0) {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice is-error' }, readError(t, error)),
          h('div', { className: 'bpnd-notice-sub' }, file.path))
      }
      if (status === 'loading' && pages.length === 0) {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice' }, t('loading')))
      }

      return h('div', { className: 'bpnd-editor-body' },
        h('div', {
          className: 'bpnd-code',
          ref: scroller,
          style: { '--bpnd-ln-width': `${Math.max(3, String(Math.max(loadedThrough, 1)).length)}ch` },
          onScroll: (event) => {
            const box = event.currentTarget
            if (!eofRef.current && box.scrollTop + box.clientHeight >= box.scrollHeight - 240) loadNext()
          },
        },
          lines.length === 0
            ? h('div', { className: 'bpnd-notice' }, t('emptyFile'))
            : lines.map((text, index) => h('div', {
              key: index + 1,
              className: 'bpnd-line' + (index + 1 === flash ? ' is-target' : ''),
              'data-line': index + 1,
            },
              h('span', { className: 'bpnd-ln' }, String(index + 1)),
              h('span', { className: 'bpnd-src' }, text === '' ? '\u200b' : text),
            )),
          eof ? null : h('button', {
            type: 'button', className: 'bpnd-more', disabled: busy, onClick: loadNext,
          }, busy ? t('loading') : t('loadMore')),
        ),
        status === 'error'
          ? h('div', { className: 'bpnd-inline-error' }, readError(t, error))
          : null,
        h('div', { className: 'bpnd-status' },
          h('span', { className: 'bpnd-status-path', title: file.path }, file.path),
          h('span', { className: 'bpnd-status-meta' },
            `${loadedThrough}${eof ? '' : '+'} ${t('lines')}`,
            bytes === undefined ? null : ` · ${formatBytes(bytes)}`,
          ),
        ),
      )
    }

    /** The file area: one tab of this type is one opened file. */
    function FilePanel({ address, info, remote, t }) {
      const [zoom, setZoom] = useZoom()
      const file = fileOf(address)
      const navigation = info?.tab?.navigation
      const name = file?.name ?? ''
      const dir = file === undefined ? '' : file.path.slice(0, Math.max(0, file.path.length - name.length - 1))
      return h('div', { className: 'bpnd-panel bpnd-file', 'data-bpnd-ide': 'file' },
        h('style', null, CSS),
        h('div', { className: 'bpnd-editor-head' },
          h(PageIcon, { name }),
          h('div', { className: 'bpnd-editor-path', title: file?.path ?? '' },
            dir === '' ? null : h('span', { className: 'bpnd-editor-dir' }, `${dir}/`),
            h('span', { className: 'bpnd-editor-name' }, name),
          ),
          h('span', { className: 'bpnd-chip' }, t('readOnly')),
          h(ZoomControls, { zoom, setZoom, t }),
        ),
        h('div', { className: 'bpnd-body', style: { fontSize: `${BASE_PX * zoom}px` } },
          h(FileView, {
            address,
            remote,
            t,
            signal: info?.tab?.signal,
            target: wantedLine(navigation),
            revision: navigation?.revision ?? 0,
          }),
        ),
      )
    }

    /** One tab of this type: the tree page, or the file it addresses. */
    function Panel(props) {
      const t = typeof props.t === 'function' ? props.t : fallbackT
      // The seat always binds useTabInfo; the address fallback keeps an older
      // host that passes navigation as a prop from losing the tree.
      const info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
      const address = info?.tab?.contentId ?? props.navigation?.address ?? ''
      if (isFileAddress(address)) return h(FilePanel, { address, info, remote: props.remote, t })
      return h(TreePanel, {
        sessionId: props.sessionId,
        remote: props.remote,
        sidebarRight: props.sidebarRight,
        info,
        t,
      })
    }

    /** The tab chip: a file's name, or the brand on the workspace page. */
    function TabTitle(props) {
      const info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
      const address = info?.tab?.contentId ?? ''
      const text = isFileAddress(address) ? fileOf(address)?.name ?? info?.tab?.title ?? '' : TITLE
      return h('span', { className: 'bpnd-tab-title' }, text)
    }

    const CSS = `
      .bpnd-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; color: inherit; font: inherit; font-size: 13px; }
      .bpnd-head { display: flex; align-items: center; gap: .5em; padding: .6em .9em .45em; border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-title { font-weight: 600; font-size: .95em; }
      .bpnd-path { opacity: .6; font-size: .88em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-zoom { margin-left: auto; display: flex; align-items: center; gap: 2px; }
      .bpnd-zbtn, .bpnd-zval { background: transparent; border: 1px solid rgba(127,127,127,.3); color: inherit; border-radius: 5px; font: inherit; font-size: .88em; line-height: 1.4; cursor: pointer; padding: 0 .4em; }
      .bpnd-zbtn { min-width: 1.6em; text-align: center; }
      .bpnd-zval { min-width: 3.2em; }
      .bpnd-zbtn:hover, .bpnd-zval:hover { background: rgba(127,127,127,.14); }
      .bpnd-body { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
      .bpnd-toolbar { display: flex; align-items: center; justify-content: space-between; gap: .5em; padding: .5em .9em .3em; }
      .bpnd-root { opacity: .5; font-size: .8em; text-transform: uppercase; letter-spacing: .05em; }
      .bpnd-actions { display: flex; gap: .4em; }
      .bpnd-btn { background: transparent; border: 1px solid rgba(127,127,127,.3); color: inherit; border-radius: 5px; padding: .1em .6em; font: inherit; font-size: .88em; cursor: pointer; }
      .bpnd-btn:hover { background: rgba(127,127,127,.14); }
      .bpnd-btn.is-on { background: rgba(127,127,127,.22); border-color: rgba(127,127,127,.5); }
      .bpnd-rows { overflow: auto; min-height: 0; flex: 1 1 auto; padding: .15em 0 .9em; }
      .bpnd-row { display: flex; align-items: center; gap: .55em; height: 2.15em; padding-right: .6em; cursor: pointer; user-select: none; outline: none; }
      .bpnd-row:hover { background: rgba(127,127,127,.12); }
      .bpnd-row:focus-visible { box-shadow: inset 0 0 0 1px rgba(127,127,127,.55); }
      .bpnd-chev { width: .85em; display: inline-flex; align-items: center; justify-content: center; color: rgba(0,0,0,.42); flex: 0 0 auto; }
      body[data-ds-dark-theme] .bpnd-chev { color: rgba(255,255,255,.5); }
      .bpnd-chev.is-empty { visibility: hidden; }
      .bpnd-icon { flex: 0 0 auto; display: block; overflow: visible; }
      .bpnd-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-note { height: 1.85em; display: flex; align-items: center; opacity: .55; font-size: .92em; }
      .bpnd-note.is-error { color: #e5534b; opacity: .9; }

      /* File area: one tab is one file, read-only until the editor lands. */
      .bpnd-editor-head { display: flex; align-items: center; gap: .55em; min-width: 0; padding: .5em .9em .45em; border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-editor-path { display: flex; align-items: baseline; gap: 0; min-width: 0; flex: 1 1 auto; font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace; font-size: .88em; }
      .bpnd-editor-dir { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .55; flex: 0 1 auto; }
      .bpnd-editor-name { flex: 0 0 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-chip { flex: 0 0 auto; font-size: .76em; line-height: 1.5; padding: 0 .55em; border: 1px solid rgba(127,127,127,.32); border-radius: 999px; opacity: .7; white-space: nowrap; }
      .bpnd-editor-body { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
      .bpnd-code { position: relative; flex: 1 1 auto; min-height: 0; overflow: auto; padding: .35em 0 .9em; font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace; font-size: 1em; line-height: 1.6; tab-size: 4; }
      .bpnd-line { display: flex; width: max-content; min-width: 100%; min-height: 1.6em; }
      .bpnd-line:hover { background: rgba(127,127,127,.08); }
      .bpnd-line.is-target { background: rgba(112,168,255,.18); }
      .bpnd-ln { flex: 0 0 auto; width: var(--bpnd-ln-width, 3.2ch); padding-right: .9em; text-align: right; color: rgba(127,127,127,.55); user-select: none; font-variant-numeric: tabular-nums; }
      .bpnd-src { flex: 1 1 auto; white-space: pre; padding-right: 1.4em; }
      .bpnd-more { display: block; margin: .6em auto .2em; background: transparent; border: 1px solid rgba(127,127,127,.3); color: inherit; border-radius: 5px; padding: .1em .8em; font: inherit; font-size: .82em; cursor: pointer; opacity: .8; }
      .bpnd-more:hover:not(:disabled) { background: rgba(127,127,127,.14); }
      .bpnd-more:disabled { cursor: default; opacity: .45; }
      .bpnd-inline-error { padding: .1em .9em .3em; color: #e5534b; font-size: .85em; }
      .bpnd-status { display: flex; align-items: center; gap: .7em; min-width: 0; padding: .3em .9em; border-top: 1px solid rgba(127,127,127,.18); font-size: .78em; opacity: .7; }
      .bpnd-status-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-status-meta { flex: 0 0 auto; margin-left: auto; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .bpnd-notice { padding: 2.2em 1.2em; text-align: center; opacity: .6; }
      .bpnd-notice.is-error { color: #e5534b; opacity: .95; }
      .bpnd-notice-sub { padding: 0 1.2em 2em; text-align: center; opacity: .45; font-size: .85em; word-break: break-all; }
      .bpnd-tab-title { display: inline-flex; align-items: center; gap: .35em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    `

    return {
      name: ID,

      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'remote', 'remote.workspaceFiles'],

      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dicts), 'bpnd-ide: dictionaries')

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
          // Visited bodies stay mounted: the tree keeps its expansion and
          // scroll while a file tab is active, and a file keeps its pages.
          keepMounted: true,
          priority: 'extension',
          patterns: ['dsh-resource://file/session/**'],
          canOpen(address) {
            try {
              return CLAIMED.test(new URL(address).pathname)
            } catch {
              return false
            }
          },
          title,
          guide: [{
            id: 'bpnd-ide.open',
            order: 700,
            title: () => ctx.locale.bind(NS)('title'),
            description: () => ctx.locale.bind(NS)('guideDescription'),
          }],
        }), 'bpnd-ide: tab type')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: ID,
          locale: NS,
        }, (props) => h(Panel, {
          ...props,
          remote: ctx.remote,
          sidebarRight: ctx.sidebarRight,
        }))), 'bpnd-ide: tab body')

        // The live chip title: a file's own name even for a tab whose title was
        // captured before the type existed, and the brand on the tree page.
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: ID,
        }, TabTitle)), 'bpnd-ide: tab title')
      },
    }
  },
})

/**
 * Client half of dsh-bpnd-ide: the sidebar tab type and its workspace tree.
 *
 * Icons are inline SVG (vector, so they stay sharp at any zoom): a gradient
 * page with a folded corner and its type on it, and a folder drawn as the same
 * page turned 90 degrees with a tab. Every size inside the tree is expressed in
 * `em`, so the zoom buttons only change one root font size.
 */

window.__ModuleLoader__.load({
  id: 'dsh-bpnd-ide',

  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const NS = 'bpnd-ide'
    const KIND = 'bpnd-ide.editor'
    const ID = 'dsh-bpnd-ide'

    /** Base font size at 100% zoom; every size below is relative to it. */
    const BASE_PX = 13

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
      },
    }

    const fallbackT = (key) => dicts.en[key] ?? key

    /** Tree zoom: persisted per browser profile, one step at a time. */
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

    /** Trim a dsh-resource address down to its workspace-relative path. */
    function relativePath(address) {
      if (typeof address !== 'string') return ''
      try {
        const { pathname } = new URL(address)
        const parts = pathname.split('/').filter(Boolean)
        const session = parts.indexOf('session')
        const rest = session >= 0 ? parts.slice(session + 2) : parts
        return decodeURIComponent(rest.join('/'))
      } catch {
        return address
      }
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

    /** Tab chip text for an address. */
    function title(address) {
      const path = relativePath(address)
      return path.split('/').filter(Boolean).at(-1) ?? 'BPND IDE'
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

    /** Panel body for one opened tab. */
    function Panel(props) {
      const { navigation, t, sessionId, remote, sidebarRight } = props
      const tr = typeof t === 'function' ? t : fallbackT
      const path = relativePath(navigation?.address)
      const [zoom, setZoom] = useState(readZoom)

      useEffect(() => {
        try { localStorage.setItem(ZOOM_KEY, String(zoom)) } catch { /* ignore quota */ }
      }, [zoom])

      const open = useCallback((rel) => {
        if (typeof sidebarRight?.openResourceIn !== 'function') return
        sidebarRight.openResourceIn(sessionId, addressFor(sessionId, rel), { destination: 'sidebar' })
      }, [sessionId, sidebarRight])

      return h('div', { className: 'bpnd-panel', 'data-bpnd-ide': 'panel' },
        h('style', null, CSS),
        h('div', { className: 'bpnd-head' },
          h('span', { className: 'bpnd-title' }, tr('title')),
          path ? h('span', { className: 'bpnd-path' }, path) : null,
          h('div', { className: 'bpnd-zoom' },
            h('button', {
              type: 'button', className: 'bpnd-zbtn', title: tr('zoomOut'),
              onClick: () => setZoom((value) => stepZoom(value, -ZOOM_STEP)),
            }, '−'),
            h('button', {
              type: 'button', className: 'bpnd-zval', title: tr('zoomReset'),
              onClick: () => setZoom(1),
            }, `${Math.round(zoom * 100)}%`),
            h('button', {
              type: 'button', className: 'bpnd-zbtn', title: tr('zoomIn'),
              onClick: () => setZoom((value) => stepZoom(value, ZOOM_STEP)),
            }, '+'),
          ),
        ),
        // Zoom is one font size: every size inside is em, SVG scales as vector.
        h('div', { className: 'bpnd-body', style: { fontSize: `${BASE_PX * zoom}px` } },
          h(Tree, { sessionId, remote, onOpen: open, t: tr }),
        ),
      )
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
    `

    return {
      name: ID,

      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'remote', 'remote.workspaceFiles'],

      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dicts), 'bpnd-ide: dictionaries')

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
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
            description: () => ctx.locale.bind(NS)('icon'),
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
      },
    }
  },
})

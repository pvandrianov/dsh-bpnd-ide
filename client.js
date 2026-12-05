/**
 * Client half of dsh-bpnd-ide: the sidebar tab type and its workspace tree.
 *
 * Icons are inline SVG: a gradient page with a folded corner and the file type
 * on it, and a folder drawn as the same page turned 90 degrees with a tab.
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

    /** Extensions the editor claims; anything else falls through to other viewers. */
    const CLAIMED = /\.(c|h|cpp|hpp|cc|hh|jsonc?|xml|md|markdown|ya?ml|js|mjs|cjs|jsx|ts|tsx|css|scss|html?|sqf|txt|log|ini|cfg)$/i

    /** Names never listed, whatever the hidden toggle says. */
    const ALWAYS_HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.idea', '.vscode'])

    /** Icon palette: [top, bottom] of the page gradient, per file type. */
    const PALETTE = {
      js: ['#7CC0F0', '#2E6FB0'],
      mjs: ['#7CC0F0', '#2E6FB0'],
      cjs: ['#7CC0F0', '#2E6FB0'],
      ts: ['#7AA8FF', '#245CBE'],
      tsx: ['#7AA8FF', '#245CBE'],
      jsx: ['#7CC0F0', '#2E6FB0'],
      json: ['#F6BE60', '#CB841E'],
      jsonc: ['#F6BE60', '#CB841E'],
      md: ['#56CCD6', '#188496'],
      markdown: ['#56CCD6', '#188496'],
      yml: ['#AC96FA', '#6C4AC8'],
      yaml: ['#AC96FA', '#6C4AC8'],
      css: ['#BB8CFF', '#7844C8'],
      scss: ['#BB8CFF', '#7844C8'],
      html: ['#FF9B6A', '#C8592A'],
      htm: ['#FF9B6A', '#C8592A'],
      xml: ['#FFB070', '#C86A2A'],
      py: ['#6ADB9B', '#1E8F5A'],
      c: ['#7AA8FF', '#2C62C8'],
      h: ['#7AA8FF', '#2C62C8'],
      cpp: ['#7AA8FF', '#2C62C8'],
      hpp: ['#7AA8FF', '#2C62C8'],
      sqf: ['#A8C96A', '#6E8F2A'],
      png: ['#FF8FB1', '#C84A78'],
      jpg: ['#FF8FB1', '#C84A78'],
      jpeg: ['#FF8FB1', '#C84A78'],
      gif: ['#FF8FB1', '#C84A78'],
      webp: ['#FF8FB1', '#C84A78'],
      ico: ['#FF8FB1', '#C84A78'],
      txt: ['#C8CCD4', '#7A808C'],
      log: ['#C8CCD4', '#7A808C'],
      ini: ['#C8CCD4', '#7A808C'],
      cfg: ['#C8CCD4', '#7A808C'],
    }
    const FALLBACK = ['#C0C4CC', '#767C88']

    const dicts = {
      en: {
        title: 'BPND IDE',
        empty: 'No file open',
        loading: 'Loading…',
        error: 'Cannot read folder',
        refresh: 'Refresh',
        hidden: 'Hidden',
        truncated: 'Listing truncated',
        emptyFolder: 'Empty folder',
        icon: 'Show hidden entries',
      },
      ru: {
        title: 'BPND IDE',
        empty: 'Файл не открыт',
        loading: 'Загрузка…',
        error: 'Не удалось прочитать папку',
        refresh: 'Обновить',
        hidden: 'Скрытые',
        truncated: 'Список обрезан',
        emptyFolder: 'Папка пуста',
        icon: 'Показывать скрытые',
      },
    }

    const fallbackT = (key) => dicts.en[key] ?? key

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

    /** A page icon with the folder's own gradient and its type written on it. */
    function PageIcon({ ext, label }) {
      const [top, bottom] = PALETTE[ext] ?? FALLBACK
      const gid = `bpnd-g-${ext || 'bin'}`
      const text = (label ?? ext ?? '').slice(0, 3)
      const size = text.length <= 2 ? 10.6 : 8.4
      return h('svg', { width: 24, height: 26, viewBox: '0 0 24 26', 'aria-hidden': true, className: 'bpnd-icon' },
        h('defs', null,
          h('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 },
            h('stop', { offset: 0, stopColor: top }),
            h('stop', { offset: 1, stopColor: bottom }),
          ),
        ),
        h('path', { d: 'M2 1 H17.5 L22 5.5 V25 H2 Z', fill: `url(#${gid})` }),
        h('path', { d: 'M17.5 1 L22 5.5 H17.5 Z', fill: '#000', opacity: 0.22 }),
        h('path', { d: 'M17.5 1 L22 5.5', stroke: '#fff', strokeOpacity: 0.55, strokeWidth: 1.1 }),
        text === ''
          ? null
          : h('text', {
            x: 12, y: 17.4, textAnchor: 'middle', fontSize: size, fontWeight: 700,
            fill: '#fff', style: { paintOrder: 'stroke' }, stroke: 'rgba(0,0,0,0.35)', strokeWidth: 1.4,
            strokeLinejoin: 'round', fontFamily: 'inherit',
          }, text),
      )
    }

    /** The folder: a page turned 90 degrees with a tab on top. */
    function FolderIcon() {
      return h('svg', { width: 26, height: 24, viewBox: '0 0 26 24', 'aria-hidden': true, className: 'bpnd-icon' },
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
        h('rect', { x: 0.8, y: 4.6, width: 24.4, height: 17.6, rx: 2.4, fill: 'url(#bpnd-g-folder-back)' }),
        h('rect', { x: 0.8, y: 1.2, width: 11, height: 6.4, rx: 1.6, fill: 'url(#bpnd-g-folder-back)' }),
        h('rect', { x: 0.8, y: 7.6, width: 24.4, height: 15.6, rx: 2.4, fill: 'url(#bpnd-g-folder-front)' }),
        h('rect', { x: 0.8, y: 7.6, width: 24.4, height: 15.6, rx: 2.4, fill: 'none', stroke: 'rgba(150,96,12,0.35)', strokeWidth: 1 }),
        h('path', { d: 'M2.2 7.9 H23.8', stroke: 'rgba(150,96,12,0.45)', strokeWidth: 1 }),
      )
    }

    /** Disclosure chevron, 13x10, rounded caps. */
    function Chevron({ open }) {
      return h('svg', { width: 13, height: 11, viewBox: '0 0 13 11', 'aria-hidden': true, className: 'bpnd-chev' },
        h('path', {
          d: open ? 'M1 3 L6.5 8.5 L12 3' : 'M3.5 1 L9 5.5 L3.5 10',
          fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** One tree row. */
    function Row({ node, path, depth, expanded, onToggle, onOpen }) {
      const isDir = node.type === 'directory'
      const isOpen = expanded.has(path)
      const ext = isDir ? '' : extensionOf(node.name)
      return h('div', {
        className: 'bpnd-row',
        style: { paddingLeft: 10 + depth * 14 },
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
        isDir ? h(FolderIcon) : h(PageIcon, { ext }),
        h('span', { className: 'bpnd-name' }, node.name),
      )
    }

    /** The workspace tree, loaded lazily one directory at a time. */
    function Tree({ sessionId, remote, onOpen, t }) {
      const [expanded, setExpanded] = useState(() => new Set(['']))
      const [nodes, setNodes] = useState(() => new Map())
      const [showHidden, setShowHidden] = useState(false)
      const alive = useRef(true)

      useEffect(() => () => { alive.current = false }, [])

      const load = useCallback(async (path) => {
        setNodes((prev) => new Map(prev).set(path, { status: 'loading' }))
        let next
        try {
          // The remote rejects an empty path; `.` resolves to the workspace root.
          const result = await remote.workspaceFiles.list(sessionId, path === '' ? '.' : path)
          if (result && result.ok === true) {
            next = {
              status: 'ready',
              entries: sorted(result.value.entries ?? []),
              truncated: result.value.truncated === true,
            }
          } else {
            next = { status: 'error', error: result?.error?.message ?? t('error') }
          }
        } catch (error) {
          next = { status: 'error', error: String(error?.message ?? error) }
        }
        if (!alive.current) return
        setNodes((prev) => new Map(prev).set(path, next))
      }, [remote, sessionId, t])

      useEffect(() => { void load('') }, [load])

      const toggle = useCallback((path) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else {
            next.add(path)
            if (!nodes.has(path)) void load(path)
          }
          return next
        })
      }, [load, nodes])

      const refresh = useCallback(() => {
        for (const path of ['', ...expanded]) void load(path)
      }, [expanded, load])

      const visible = (entry) => showHidden || !entry.name.startsWith('.')
      const keep = (entry) => !ALWAYS_HIDDEN.has(entry.name)

      const rows = []
      const note = (key, path, depth, text, error) => rows.push(h('div', {
        key: `${path}:${key}`, className: 'bpnd-note' + (error ? ' is-error' : ''),
        style: { paddingLeft: 10 + depth * 14 },
      }, text))

      const walk = (path, depth) => {
        const node = nodes.get(path)
        if (!node) return
        if (node.status === 'loading') { note('loading', path, depth, t('loading')); return }
        if (node.status === 'error') { note('error', path, depth, node.error, true); return }
        if (node.status !== 'ready') return
        const items = node.entries.filter((entry) => keep(entry) && visible(entry))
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
        h('div', { className: 'bpnd-rows', role: 'tree' }, rows),
      )
    }

    /** Panel body for one opened tab. */
    function Panel(props) {
      const { navigation, t, sessionId, remote, sidebarRight } = props
      const tr = typeof t === 'function' ? t : fallbackT
      const path = relativePath(navigation?.address)

      const open = useCallback((rel) => {
        if (typeof sidebarRight?.openResourceIn !== 'function') return
        sidebarRight.openResourceIn(sessionId, addressFor(sessionId, rel), { destination: 'sidebar' })
      }, [sessionId, sidebarRight])

      return h('div', { className: 'bpnd-panel', 'data-bpnd-ide': 'panel' },
        h('style', null, CSS),
        h('div', { className: 'bpnd-head' },
          h('span', { className: 'bpnd-title' }, tr('title')),
          path ? h('span', { className: 'bpnd-path' }, path) : null,
        ),
        h(Tree, { sessionId, remote, onOpen: open, t: tr }),
      )
    }

    const CSS = `
      .bpnd-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; color: inherit; font: inherit; }
      .bpnd-head { display: flex; align-items: baseline; gap: 8px; padding: 8px 12px 6px; border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-title { font-weight: 600; font-size: 13px; }
      .bpnd-path { opacity: .6; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px 4px; }
      .bpnd-root { opacity: .5; font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; }
      .bpnd-actions { display: flex; gap: 6px; }
      .bpnd-btn { background: transparent; border: 1px solid rgba(127,127,127,.3); color: inherit; border-radius: 5px; padding: 2px 8px; font: inherit; font-size: 11.5px; cursor: pointer; }
      .bpnd-btn:hover { background: rgba(127,127,127,.14); }
      .bpnd-btn.is-on { background: rgba(127,127,127,.22); border-color: rgba(127,127,127,.5); }
      .bpnd-rows { overflow: auto; min-height: 0; flex: 1 1 auto; padding: 2px 0 12px; }
      .bpnd-row { display: flex; align-items: center; gap: 8px; height: 28px; padding-right: 8px; cursor: pointer; user-select: none; outline: none; }
      .bpnd-row:hover { background: rgba(127,127,127,.12); }
      .bpnd-row:focus-visible { box-shadow: inset 0 0 0 1px rgba(127,127,127,.55); }
      .bpnd-chev { width: 13px; height: 11px; display: inline-flex; align-items: center; justify-content: center; color: rgba(0,0,0,.42); flex: 0 0 auto; }
      body[data-ds-dark-theme] .bpnd-chev { color: rgba(255,255,255,.5); }
      .bpnd-chev.is-empty { visibility: hidden; }
      .bpnd-icon { flex: 0 0 auto; display: block; }
      .bpnd-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
      .bpnd-note { height: 24px; display: flex; align-items: center; opacity: .55; font-size: 12px; }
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

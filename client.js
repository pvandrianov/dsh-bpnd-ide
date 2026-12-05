/**
 * Client half of dsh-bpnd-ide: the sidebar tab type and its body.
 *
 * M3: workspace tree backed by the core `workspaceFiles` Remote. The editor
 * arrives later; selecting a file opens (or focuses) a tab of this kind.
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

    /** Names hidden from the tree by default. */
    const HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.idea', '.vscode'])

    const dicts = {
      en: {
        title: 'BPND IDE',
        empty: 'No file open',
        hint: 'Tree is read-only for now; the editor comes next.',
        opened: 'File',
        loading: 'Loading…',
        error: 'Cannot read folder',
        refresh: 'Refresh',
        truncated: 'Listing truncated',
        emptyFolder: 'Empty folder',
      },
      ru: {
        title: 'BPND IDE',
        empty: 'Файл не открыт',
        hint: 'Пока только дерево; редактор — следующий шаг.',
        opened: 'Файл',
        loading: 'Загрузка…',
        error: 'Не удалось прочитать папку',
        refresh: 'Обновить',
        truncated: 'Список обрезан',
        emptyFolder: 'Папка пуста',
      },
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

    /** Base name of the opened address, used as the tab chip. */
    function title(address) {
      const path = relativePath(address)
      return path.split('/').filter(Boolean).at(-1) ?? 'BPND IDE'
    }

    function Chevron({ open }) {
      return h('svg', {
        width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': true,
        style: { flex: '0 0 auto', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .1s' },
      }, h('path', { d: 'M4 2 L8 6 L4 10', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))
    }

    function FolderIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, style: { flex: '0 0 auto', opacity: 0.85 } },
        h('path', { d: 'M1.5 4.2h4.2l1.4 1.9h7.4v7.2h-13z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }))
    }

    function FileIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, style: { flex: '0 0 auto', opacity: 0.7 } },
        h('path', { d: 'M3.5 1.8h5.6l3.4 3.4v9h-9z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
        h('path', { d: 'M9 1.8v3.6h3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2 }))
    }

    /** One tree row. */
    function Row({ node, path, depth, expanded, selected, onToggle, onOpen }) {
      const isDir = node.type === 'directory'
      const isOpen = expanded.has(path)
      return h('div', {
        className: 'bpnd-row' + (selected === path ? ' is-selected' : ''),
        style: { paddingLeft: 6 + depth * 12 },
        role: 'treeitem',
        'aria-expanded': isDir ? isOpen : undefined,
        'aria-selected': selected === path,
        tabIndex: 0,
        onClick: () => (isDir ? onToggle(path) : onOpen(path)),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            isDir ? onToggle(path) : onOpen(path)
          }
        },
      },
        h('span', { className: 'bpnd-chevron' }, isDir ? h(Chevron, { open: isOpen }) : null),
        isDir ? h(FolderIcon) : h(FileIcon),
        h('span', { className: 'bpnd-name' }, node.name),
      )
    }

    /** The workspace tree, loaded lazily one directory at a time. */
    function Tree({ sessionId, remote, onOpen, t }) {
      const [expanded, setExpanded] = useState(() => new Set(['']))
      const [nodes, setNodes] = useState(() => new Map())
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
              entries: sorted(result.value.entries ?? []).filter((entry) => !HIDDEN.has(entry.name)),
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
        const targets = ['', ...expanded]
        for (const path of targets) void load(path)
      }, [expanded, load])

      const rows = []
      const note = (key, path, depth, text, error) => rows.push(h('div', {
        key: `${path}:${key}`, className: 'bpnd-note' + (error ? ' is-error' : ''),
        style: { paddingLeft: 6 + depth * 12 },
      }, text))

      const walk = (path, depth) => {
        const node = nodes.get(path)
        if (!node) return
        if (node.status === 'loading') { note('loading', path, depth, t('loading')); return }
        if (node.status === 'error') { note('error', path, depth, node.error, true); return }
        if (node.status !== 'ready') return
        if (node.entries.length === 0 && path !== '') { note('empty', path, depth, t('emptyFolder')); return }
        for (const entry of node.entries) {
          const childPath = path === '' ? entry.name : `${path}/${entry.name}`
          rows.push(h(Row, {
            key: childPath, node: entry, path: childPath, depth,
            expanded, selected: undefined, onToggle: toggle, onOpen,
          }))
          if (entry.type === 'directory' && expanded.has(childPath)) walk(childPath, depth + 1)
        }
        if (node.truncated) note('cut', path, depth, t('truncated'))
      }
      walk('', 0)

      return h('div', { className: 'bpnd-tree' },
        h('div', { className: 'bpnd-toolbar' },
          h('span', { className: 'bpnd-root' }, 'workspace'),
          h('button', { type: 'button', className: 'bpnd-btn', onClick: refresh, title: t('refresh') }, t('refresh')),
        ),
        h('div', { className: 'bpnd-rows', role: 'tree' }, rows),
      )
    }

    /** Stable fallback translator so callbacks keep their identity. */
    const fallbackT = (key) => dicts.en[key] ?? key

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
      .bpnd-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; color: inherit; font: inherit; font-size: 13px; }
      .bpnd-head { display: flex; align-items: baseline; gap: 8px; padding: 8px 12px 6px; border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-title { font-weight: 600; }
      .bpnd-path { opacity: .6; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-tree { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
      .bpnd-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px; }
      .bpnd-root { opacity: .55; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
      .bpnd-btn { background: transparent; border: 1px solid rgba(127,127,127,.3); color: inherit; border-radius: 5px; padding: 2px 8px; font: inherit; font-size: 12px; cursor: pointer; }
      .bpnd-btn:hover { background: rgba(127,127,127,.14); }
      .bpnd-rows { overflow: auto; min-height: 0; padding: 2px 0 12px; }
      .bpnd-row { display: flex; align-items: center; gap: 6px; height: 26px; padding-right: 8px; cursor: pointer; user-select: none; outline: none; }
      .bpnd-row:hover { background: rgba(127,127,127,.12); }
      .bpnd-row:focus-visible { box-shadow: inset 0 0 0 1px rgba(127,127,127,.55); }
      .bpnd-row.is-selected { background: rgba(127,127,127,.2); }
      .bpnd-chevron { width: 12px; height: 12px; display: inline-flex; align-items: center; justify-content: center; opacity: .7; }
      .bpnd-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
            description: () => ctx.locale.bind(NS)('hint'),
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

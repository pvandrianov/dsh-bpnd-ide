/**
 * Client half of dsh-bpnd-ide: the sidebar tab type and its body.
 *
 * M2 skeleton: the tab exists, claims text files by address, and renders a
 * placeholder. The editor, tree and references arrive in later stages.
 */

window.__ModuleLoader__.load({
  id: 'dsh-bpnd-ide',

  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'bpnd-ide'
    const KIND = 'bpnd-ide.editor'
    const ID = 'dsh-bpnd-ide'

    /** Extensions the editor claims; anything else falls through to other viewers. */
    const CLAIMED = /\.(c|h|cpp|hpp|cc|hh|jsonc?|xml|md|markdown|ya?ml|js|mjs|cjs|jsx|ts|tsx|css|scss|html?|sqf|txt|log|ini|cfg)$/i

    const dicts = {
      en: {
        title: 'BPND IDE',
        empty: 'No file open',
        hint: 'Skeleton stage: the tree and editor are not built yet.',
        opened: 'Address',
      },
      ru: {
        title: 'BPND IDE',
        empty: 'Файл не открыт',
        hint: 'Этап каркаса: дерево и редактор ещё не сделаны.',
        opened: 'Адрес',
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

    /** Base name of the opened address, used as the tab chip. */
    function title(address) {
      const path = relativePath(address)
      return path.split('/').filter(Boolean).at(-1) ?? 'BPND IDE'
    }

    /** Placeholder body for one opened tab. */
    function Panel({ navigation, t }) {
      const tr = typeof t === 'function' ? t : (key) => dicts.en[key] ?? key
      const path = relativePath(navigation?.address)
      const style = {
        display: 'flex', flexDirection: 'column', gap: 8, height: '100%',
        padding: '16px 18px', boxSizing: 'border-box', overflow: 'auto',
        font: '13px/1.5 var(--dsh-font-family, sans-serif)',
        color: 'var(--dsh-text-primary, #222)',
      }
      return h('div', { style, 'data-bpnd-ide': 'panel' },
        h('div', { style: { fontWeight: 600 } }, tr('title')),
        path
          ? h('div', { style: { opacity: 0.75 } }, `${tr('opened')}: ${path}`)
          : h('div', { style: { opacity: 0.75 } }, tr('empty')),
        h('div', { style: { opacity: 0.55, fontSize: 12 } }, tr('hint')),
      )
    }

    return {
      name: ID,

      inject: ['slots', 'locale', 'sidebarRightTabs'],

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
        }, Panel)), 'bpnd-ide: tab body')
      },
    }
  },
})

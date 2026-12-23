/**
 * Client half of dsh-bpnd-ide: the IDE page of the right Sidebar.
 *
 * The page is a split: a resizable workspace tree on the left and editable
 * document tabs on the right. Text is read and saved through the host command
 * channel, which keeps the original BOM, encoding and line endings. The tab
 * type claims no resource address, so a tree click never leaves for another
 * plugin's viewer. Every size below is `em` and every glyph is inline SVG, so
 * the zoom buttons only change one root font size.
 *
 * This file is bundled with esbuild together with CodeMirror 6; see
 * `scripts/build.mjs`. `react` stays a runtime import provided by DSH.
 */

import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor, rectangularSelection, highlightSpecialChars, ViewPlugin, Decoration } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo, selectAll, undoDepth, redoDepth } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle, StreamLanguage, syntaxTree, ensureSyntaxTree, codeFolding, foldGutter, foldKeymap, foldService, LRLanguage } from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { search, SearchQuery, setSearchQuery, replaceNext, replaceAll, highlightSelectionMatches } from '@codemirror/search'
import { forceLinting, linter, lintGutter, forEachDiagnostic, setDiagnosticsEffect } from '@codemirror/lint'
import { tags } from '@lezer/highlight'
import { SETI_DEFAULT, SETI_EXT, SETI_NAMES, SETI_FONT } from './seti-icons.js'
import { SETTINGS_SCHEMA_VERSION, migrateSettings, migrationOps } from './settings-migrations.js'
import { redactCommandText, redactOutputText } from './secret-redaction.js'
import {
  isScrollAtBottom,
  isTerminalAtBottom,
  prefersReducedMotion,
  sameScrollControlsState,
  scrollAnimationDuration,
  scrollAnimationOffset,
  scrollControlsState,
  scrollToBottom,
  scrollToTop,
  terminalScrollControlsState,
} from './sticky-scroll.js'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { XTERM_CSS } from './xterm-css.data.js'
import { cpp as cppLanguage } from '@codemirror/lang-cpp'
import { javascript as javascriptLanguage } from '@codemirror/lang-javascript'
import { json as jsonLanguage } from '@codemirror/lang-json'
import { css as cssLanguage } from '@codemirror/lang-css'
import { html as htmlLanguage } from '@codemirror/lang-html'
import { xml as xmlLanguage } from '@codemirror/lang-xml'
import { markdown as markdownLanguage } from '@codemirror/lang-markdown'
import { yaml as yamlLanguage } from '@codemirror/lang-yaml'
import { php as phpLanguage } from '@codemirror/lang-php'
import { python as pythonLanguage } from '@codemirror/lang-python'
import { rust as rustLanguage } from '@codemirror/lang-rust'
import { go as goLanguage } from '@codemirror/lang-go'
import { java as javaLanguage } from '@codemirror/lang-java'
import { sass as sassLanguage } from '@codemirror/lang-sass'
import { powershell as powershellLanguage } from '@exercism/codemirror-lang-powershell'
import { batch as batchLanguage } from '@exercism/codemirror-lang-batch'
import { csharp as csharpLanguage } from '@exercism/codemirror-lang-csharp'
import { kotlin as kotlinLanguage } from '@codincod/codemirror-lang-kotlin'
import { swift as swiftLanguage } from '@codincod/codemirror-lang-swift'
import { scala as scalaLanguage } from '@codincod/codemirror-lang-scala'
import { dart as dartLanguage } from '@codincod/codemirror-lang-dart'
import { groovy as groovyLanguage } from 'codemirror-lang-groovy'
import { sql as sqlLanguage } from '@codemirror/lang-sql'
import { parser as tomlParser } from 'lezer-toml'
import { C_FAMILY_EXTENSIONS, ENFORCE_MARKER, LINT_DELAY_MS, lintEnabledFor, syntaxDiagnostics } from './syntax-diagnostics.js'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { lua } from '@codemirror/legacy-modes/mode/lua'
import { perl } from '@codemirror/legacy-modes/mode/perl'
import { ruby } from '@codemirror/legacy-modes/mode/ruby'
import { clojure } from '@codemirror/legacy-modes/mode/clojure'
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile'
import { cmake } from '@codemirror/legacy-modes/mode/cmake'
import { diff } from '@codemirror/legacy-modes/mode/diff'
import { r } from '@codemirror/legacy-modes/mode/r'
import { julia } from '@codemirror/legacy-modes/mode/julia'
import { vb } from '@codemirror/legacy-modes/mode/vb'
import { vbScript } from '@codemirror/legacy-modes/mode/vbscript'
import { pascal } from '@codemirror/legacy-modes/mode/pascal'
import { haskell } from '@codemirror/legacy-modes/mode/haskell'
import { erlang } from '@codemirror/legacy-modes/mode/erlang'
import { tcl } from '@codemirror/legacy-modes/mode/tcl'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import * as pdfjs from 'pdfjs-dist'
import { PDF_WORKER_BASE64 } from './pdf-worker.data.js'
import { requestSshConnect, startSshSessions } from './ssh-sessions.js'

/** The TOML parser ships its own highlighting tags but no CodeMirror wrapper. */
const tomlLanguage = LRLanguage.define({ parser: tomlParser })

window.__ModuleLoader__.load({
  id: 'dsh-bpnd-ide',

  factory(require) {
    const React = require('react')
    const createElement = React.createElement
    /**
     * DOM `title` props of the plugin become fading tooltips (`data-bpnd-tip`)
     * so the browser never paints its own instant tooltip. An iframe keeps its
     * native title: there it is the frame's accessible document name.
     */
    const h = (type, props, ...children) => {
      if (typeof type !== 'string' || type === 'iframe' || props == null
        || typeof props.title !== 'string' || props.title === '') {
        return createElement(type, props, ...children)
      }
      const { title, ...rest } = props
      const next = { ...rest, 'data-bpnd-tip': title }
      if (next['aria-label'] === undefined) next['aria-label'] = title
      return createElement(type, next, ...children)
    }
    const { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, useSyncExternalStore } = React
    const { createPortal } = require('react-dom')

    const NS = 'bpnd-ide'
    const KIND = 'bpnd-ide.editor'
    const ID = 'dsh-bpnd-ide'
    const TITLE = 'BPND IDE'

    /** The brand mark's two inks: fixed, so the panda reads on both themes. */
    const BRAND_INK = '#12131a'
    const BRAND_PAPER = '#ffffff'

    /** Host command the panel uses as its file-action channel. */
    const CREATE_COMMAND = 'bpnd-ide'

    /**
     * Base font size at 100% zoom. Matches the DSH chat text (15 px), so the
     * panel reads at the same scale as the conversation.
     */
    const BASE_PX = 15

    /**
     * The whole interface sits at 90% of the former base: a 100% zoom now looks
     * like the old 90%, so the four zooms keep a familiar 100% label.
     */
    const BASE_SCALE = 0.9

    /**
     * A size that must stay at `px` device pixels at 100% zoom, written in em
     * for the current base; it still follows the zoom with the rest of the UI.
     */
    function pxEm(px) {
      return `${px / BASE_PX}em`
    }

    /**
     * Keep a fixed-position menu inside the visible part of the IDE panel and
     * the window. Measure the actual menu: a fixed row-count estimate pulled
     * small menus far above the pointer near the bottom edge.
     */
    function clampPopupToPanel(node, x, y, edge = 4) {
      const box = node.getBoundingClientRect()
      const panel = node.closest('[data-bpnd-ide="panel"]')
      const panelBox = panel === null ? null : panel.getBoundingClientRect()
      const left = Math.max(edge, panelBox === null ? 0 : panelBox.left)
      const top = Math.max(edge, panelBox === null ? 0 : panelBox.top)
      const right = Math.min(window.innerWidth, panelBox === null ? window.innerWidth : panelBox.right) - edge
      const bottom = Math.min(window.innerHeight, panelBox === null ? window.innerHeight : panelBox.bottom) - edge
      return {
        x: Math.max(left, Math.min(x, right - box.width)),
        y: Math.max(top, Math.min(y, bottom - box.height)),
      }
    }

    /**
     * Drag ceiling for one of the two bottom panes: the editor column's real
     * height minus the other visible pane, the splitter bars and a minimum
     * editor area. Reading the DOM covers a hidden or empty terminal pane and
     * the collapsed agent strip without guessing from state.
     */
    function bottomPaneMaxHeight(splitter, otherSelectors, minHeight) {
      const editorColumn = splitter.closest?.('.bpnd-editor-column') ?? null
      const chatHost = splitter.closest?.('.bpnd-chat-dock-host') ?? null
      const scope = editorColumn ?? chatHost ?? splitter.closest?.('.bpnd-dock-root') ?? splitter.parentElement
      const inEditor = editorColumn !== null && editorColumn.clientHeight > 0
      const measured = inEditor ? editorColumn.clientHeight : window.innerHeight * 0.6
      const columnHeight = measured > 0 ? measured : window.innerHeight * 0.72
      let other = 0
      if (scope !== null) {
        for (const selector of otherSelectors) {
          const element = scope.querySelector(selector)
          if (element !== null) other += element.offsetHeight
        }
      }
      const own = splitter.offsetHeight > 0 ? splitter.offsetHeight : 5
      const reserve = inEditor ? 100 : 0
      return Math.max(minHeight, columnHeight - other - own - reserve)
    }

    /** Dot-files and dot-folders keep their icon and name muted. */
    const HIDDEN_ICON_OPACITY = 0.4
    /** Seti and Office glyphs read thinner, so they keep a slightly higher muted level. */
    const HIDDEN_SETI_OPACITY = 0.55

    /** Names never listed, whatever the hidden toggle says. */
    const ALWAYS_HIDDEN = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.idea', '.vscode', '.bpnd-ide'])

    /**
     * Whether a workspace path is filtered out of the tree: `'filtered'` means
     * the hidden-files toggle would show it, `'never'` means it is always
     * hidden. `null` means the row can be revealed as usual.
     */
    function hiddenPathKind(path, showHidden) {
      const parts = path.split(/[\\/]/u).filter((part) => part !== '')
      if (parts.some((part) => ALWAYS_HIDDEN.has(part))) return 'never'
      if (!showHidden && parts.some((part) => part.startsWith('.'))) return 'filtered'
      return null
    }

    /** Whether one tree entry passes the hidden-files filter. */
    function visibleTreeEntry(entry, showHidden) {
      return !ALWAYS_HIDDEN.has(entry.name) && (showHidden || !entry.name.startsWith('.'))
    }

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
        collapseAll: 'Collapse all',
        truncated: 'Listing truncated',
        emptyFolder: 'Empty folder',
        menu: 'Settings',
        showHidden: 'Show hidden files and folders',
        hideHidden: 'Hide hidden files and folders',
        hiddenReveal: 'Show hidden and select',
        iconTheme: 'Icon theme',
        iconThemeColor: 'Color',
        iconThemePastel: 'Pastel',
        iconThemeContrast: 'Contrast',
        iconThemeVsCode: 'VS Code',
        treeMenu: 'Tree settings',
        hiddenEntries: 'Hidden files and folders',
        attachedFolders: 'Attached folders',
        attachFolder: 'Attach folder…',
        attachManual: 'Enter the path manually',
        attachPlaceholder: 'Absolute path, Enter to attach',
        attachEmpty: 'No attached folders',
        attachWritable: 'read-write',
        attachAllowWrite: 'Allow writing',
        attachReadOnlyHint: 'Read-only. Right-click the folder and choose “Allow writing”.',
        attachWritableHint: 'Writing is allowed for this folder.',
        attachDetach: 'Detach folder',
        detachTitle: 'Detach folder?',
        detachConfirm: 'Detach',
        detachWarning: 'The folder is removed from the panel list. Files on disk are not affected.',
        attachInvalidPath: 'Enter an absolute folder path',
        attachNotFound: 'Folder not found',
        attachNotDirectory: 'This path is not a folder',
        attachNested: 'The folder overlaps the project or another attached folder',
        attachDuplicate: 'The folder is already attached',
        attachDuplicateAlias: 'The alias is already in use',
        attachFailed: 'Cannot attach the folder',
        attachPickerUnavailable: 'The system folder dialog is unavailable here; type the path below.',
        attachPickerFailed: 'The system folder dialog did not open; type the path below.',
        attachUnavailable: 'Folder actions are unavailable',
        appZoomTitle: 'App zoom',
        contentZoomTitle: 'Editor and preview content zoom',
        terminalContentZoomTitle: 'Terminal content zoom',
        agentContentZoomTitle: 'Agent commands content zoom',
        menuZoomTitle: 'Context and pop-up menu zoom',
        resetZooms: 'Reset all zooms to 100%',
        debugLog: 'Debug log',
        debugLogHint: 'Detailed JSONL events in ~/.dsh/bpnd-ide/debug. Use only while reproducing the issue.',
        treeZoomTitle: 'Local file tree zoom',
        zoomIn: 'Zoom in',
        zoomOut: 'Zoom out',
        zoomReset: 'Reset to 100%',
        watchOff: 'Live updates unavailable - use Refresh in the … menu',
        readOnly: 'read-only',
        unsaved: 'unsaved',
        saved: 'saved',
        saving: 'Saving…',
        save: 'Save',
        discard: 'Don’t save',
        closeDirtyTitle: 'Save changes?',
        closeDirtyBody: 'This file has unsaved changes.',
        saveConflictTitle: 'The file changed on disk',
        saveConflictBody: 'Reload it from disk, or overwrite it with the editor content?',
        reloadFromDisk: 'Reload',
        overwrite: 'Overwrite',
        editorTooLarge: 'This file is too large to edit, so it opens read-only.',
        preview: 'Preview',
        table: 'Table',
        source: 'Source',
        browser: 'Browser',
        fit: 'Fit',
        imageTooLarge: 'This image is over 50 MiB.',
        fileDeleted: 'The file was deleted on disk',
        saveFailed: 'Could not save the file',
        readFailed: 'Could not read the file',
        loadMore: 'Load more lines',
        lines: 'lines',
        emptyFile: 'Empty file',
        notText: 'This file is not plain text',
        tooLarge: 'This file is too large to show',
        notFound: 'File not found',
        notRegular: 'This is not a regular file',
        noFileOpen: 'No file open',
        noFileOpenSub: 'Pick a file in the tree to open it here.',
        closeTab: 'Close',
        closeTabMenu: 'Close tab',
        splitRight: 'Split right',
        splitDown: 'Split down',
        openInNewAreaRight: 'Open in a new area to the right',
        openInNewAreaDown: 'Open in a new area below',
        terminalToChat: 'Move terminals under chat',
        terminalToIde: 'Return terminals to IDE',
        agentToChat: 'Move Agent commands under chat',
        agentToIde: 'Return Agent commands to IDE',
        closeGroup: 'Close area',
        closeGroupDirty: 'Save or close the dirty tabs in this area first',
        findPlaceholder: 'Find',
        replacePlaceholder: 'Replace',
        matchCase: 'Match case',
        wholeWord: 'Match whole word',
        useRegex: 'Use regular expression',
        previousMatch: 'Previous match',
        nextMatch: 'Next match',
        toggleReplace: 'Toggle replace',
        replaceOne: 'Replace',
        replaceAll: 'Replace all',
        closeFind: 'Close find',
        noResults: 'No results',
        syntaxError: 'Syntax error',
        syntaxErrors: 'Errors',
        syntaxErrorMissing: 'Syntax error — a token may be missing after this point',
        syntaxErrorUnclosed: 'This construct is probably not closed',
        syntaxErrorInlineSuite: 'The inline suite after ":" already ends the block — the next line cannot be indented',
        syntaxErrorUnexpectedIndent: 'Unexpected indentation',
        syntaxErrorUnindent: 'Unindent does not match any outer indentation level',
        syntaxErrorExpectedBlock: 'Expected an indented block',
        problems: 'Errors',
        showProblems: 'Show error list',
        hideProblems: 'Hide error list',
        resizeProblems: 'Resize the error list (double-click to reset)',
        previousError: 'Previous error',
        nextError: 'Next error',
        newFolder: 'New folder',
        newFile: 'New file',
        cancel: 'Cancel',
        createError: 'Could not create the entry',
        invalidName: 'Enter a valid name',
        nameExists: 'An entry with this name already exists',
        noWorkspace: 'This session has no workspace',
        fileActionsUnavailable: 'File actions are unavailable; restart Harness after updating the plugin',
        delete: 'Delete',
        deleteTitle: 'Delete?',
        deleting: 'Deleting…',
        deleteFileWarning: 'The file will be deleted permanently.',
        deleteFolderWarning: 'The folder and all its contents will be deleted permanently.',
        deleteError: 'Could not delete the entry',
        deleteWarning: 'The entry will be deleted permanently. Folders are deleted with all contents.',
        deleteOpenTabs: 'These files are open in the panel. Deleting closes their tabs in every area and discards unsaved changes.',
        deleteCloseTabs: 'Close tabs and delete',
        deleted: 'Deleted',
        rename: 'Rename',
        renameError: 'Could not rename the entry',
        copyName: 'Copy name',
        copyRelativePath: 'Copy relative path',
        copyFullPath: 'Copy full path',
        copied: 'Copied',
        copyFailed: 'Could not copy',
        copySuffix: 'copy',
        moveInvalid: 'Cannot move the entry there',
        moveError: 'Could not move the entry',
        moved: 'Moved',
        copy: 'Copy',
        cut: 'Cut',
        paste: 'Paste',
        undo: 'Undo',
        redo: 'Redo',
        selectAll: 'Select all',
        cutEntry: 'Cut to clipboard',
        pasteConflictTitle: 'Entry already exists',
        pasteConflictCopy: 'Copy with a new name or replace the existing entry?',
        pasteConflictCut: 'Move with a new name or replace the existing entry?',
        pasteRename: 'With a new name',
        replace: 'Replace',
        pasting: 'Pasting…',
        copying: 'Copying…',
        moving: 'Moving…',
        pasteError: 'Could not paste the entry',
        sameLocation: 'The entry is already in this folder',
        crossDevice: 'Moving between volumes is not supported',
        selected: 'Selected',
        applyToAll: 'Apply to all',
        addedToChat: 'Added to chat',
        chatUnavailable: 'Chat is unavailable right now',
        dropToChat: 'Drop to add to chat',
        removeReference: 'Remove reference',
        addToChat: 'Add to Chat',
        externalChanged: 'The file changed on disk. Reloading discards unsaved changes.',
        externalDeleted: 'The file was deleted on disk. The buffer is kept.',
        savedElsewhere: 'The file was saved in another area. Reloading discards your changes.',
        unsavedReferenceTitle: 'Unsaved changes',
        unsavedReferenceBody: 'The reference points to the saved file on disk. Save it before adding the link?',
        saveAndAdd: 'Save and add',
        addWithoutSaving: 'Add without saving',
        foldLine: 'Fold block',
        unfoldLine: 'Unfold block',
        guideDescription: 'Workspace tree and file editor',
        panelRenderFailed: 'BPND IDE: panel render failed',
        reload: 'Reload',
        sshTitle: 'SSH sessions',
        sshAddTitle: 'New SSH connection',
        sshAdd: 'Add an SSH connection',
        sshAddButton: 'Add',
        sshEditTitle: 'Edit SSH connection',
        sshEdit: 'Edit',
        sshSave: 'Save',
        sshEmpty: 'No SSH connections yet. Press “+” to add one.',
        sshLoading: 'Loading…',
        sshConnected: 'Connected',
        sshConnecting: 'Connecting…',
        sshAttempting: 'Attempting to connect…',
        sshShowPassword: 'Show password',
        sshHidePassword: 'Hide password',
        sshReconnecting: 'Reconnecting…',
        sshAuthRequired: 'Password required again',
        agentLogTitle: 'Agent commands',
        agentLogEmpty: 'No commands yet',
        agentLogRunning: 'running…',
        scrollToTop: 'Scroll to top',
        scrollToBottom: 'Scroll to bottom',
        paneHide: 'Hide',
        agentLogTruncated: '…output truncated',
        paneCollapse: 'Collapse to strip',
        paneExpand: 'Expand',
        agentLogFold: 'Collapse output',
        agentLogUnfold: 'Show output',
        agentLogFoldAll: 'Collapse all commands',
        agentLogUnfoldAll: 'Expand all commands',
        agentLogNoOutput: 'No commands with output',
        agentLogSessions: 'Sessions with commands',
        agentLogCopyCommand: 'Copy command',
        agentLogCopyOutput: 'Copy command with output',
        agentLogCopyAll: 'Copy all',
        agentLogEnable: 'Enable command logging',
        agentLogDisable: 'Disable command logging',
        agentLogToggleBusy: 'Logging cannot be changed while a command is running',
        agentLogImportTitle: 'Enable command logging?',
        agentLogImportText: 'All tabs of the pane contain {count} commands not yet in the log. Add all of them?',
        agentLogImportAll: 'Add all and enable',
        agentLogImportNew: 'Only new commands',
        agentLogImportProgress: 'Adding commands to the log…',
        agentLogBadge: 'LOG',
        agentLogSafeMode: 'Safe mode (mask secrets)',
        agentLogSafeOn: 'safe mode on',
        agentLogSafeOff: 'safe mode off',
        agentLogNotice: 'Command logging is on by default. Logs are saved to .dsh-bpnd-agent-logs in the project root.',
        agentLogNoticeSafe: 'Command logging is on by default; safe mode masks recognizable secrets. Logs are saved to .dsh-bpnd-agent-logs in the project root.',
        railLabel: 'Panel windows',
        sudoTitle: 'Sudo password',
        sudoHint: 'Used once for this command. Not saved and never shown in the chat.',
        sudoSubmit: 'Run',
        sudoSubmitting: 'Running…',
        sudoEmpty: 'Enter the password',
        sudoWrongPassword: 'Wrong password',
        sudoFailed: 'Could not run the command',
        execErrTimeout: 'Command timed out',
        execErrCancelled: 'Cancelled',
        execErrNotConnected: 'No active SSH connection',
        execErrSudoTimeout: 'Sudo password was not entered',
        execErrFailed: 'Command failed',
        sudoWaiting: 'waiting for the sudo password…',
        sshHostKeyNeeded: 'Server confirmation needed',
        sshError: 'Error',
        sshIdle: 'Not connected',
        sshConnect: 'Connect',
        sshDisconnect: 'Disconnect',
        sshRetry: 'Retry',
        sshCancel: 'Cancel',
        sshFieldTitle: 'Name (optional)',
        sshPlaceholderTitle: 'devbox',
        sshPlaceholderHost: '192.168.1.10',
        sshPlaceholderUser: 'panda',
        sshFieldHost: 'Host',
        sshFieldPort: 'Port',
        sshFieldUser: 'User',
        sshLogin: 'Login',
        sshAuthPassword: 'Login and password',
        sshAuthKey: 'SSH key',
        sshKeyGenerate: 'Generate a key',
        sshKeyImport: 'Use a key file',
        sshKeyKeep: 'Keep the current key',
        sshKeyPassphrase: 'Key passphrase (optional)',
        sshKeyFile: 'Private key file',
        sshKeyOtherFile: 'Another key file (optional)',
        sshChooseFile: 'Choose file',
        sshNoFile: 'No file chosen',
        sshPassword: 'Password',
        sshKeyHintSaved: 'The key is stored in the connection folder. You can choose a new file instead.',
        sshKeyHintMissing: 'No key is stored. Choose a private key file.',
        sshKeyEditHint: 'The key is stored in the connection folder. Keep it or replace it.',
        sshKeyStaysOnDisk: 'The stored key remains in the connection folder.',
        sshBootstrapHint: 'If the key is not on the server yet, sign in once with login and password: the plugin appends the public key to ~/.ssh/authorized_keys (existing keys are kept) and reconnects with the key.',
        sshBootstrapPassword: 'Password',
        sshBootstrapGo: 'Sign in with login and password and add the key',
        sshBootstrapWorking: 'Adding the key and reconnecting…',
        sshConnectTo: 'Connect to “{title}”',
        sshHostKeyTitle: 'Confirm the server',
        sshHostKeyReported: 'Server {host} reported fingerprint:',
        sshHostKeyStored: 'Stored fingerprint: {fingerprint}',
        sshHostKeyTrust: 'Trust and connect',
        sshDeleteTitle: 'Delete the connection?',
        sshDeleteText: '“{title}” ({user}@{host}). All connection data and copied keys will be deleted. This cannot be undone.',
        sshDeleteConfirm: 'I understand that the connection data and copied keys will be deleted without recovery.',
        sshDelete: 'Delete',
        sshDeleteBlocked: 'While the connection is active, it cannot be deleted. Press “Disconnect” first.',
        sshEditBlocked: 'While the connection is active, it cannot be edited. Press “Disconnect” first.',
        sshConsentTitle: 'BPND IDE: SSH sessions',
        sshConsentIntro: 'The plugin adds independent SSH connections. The local project and its tree stay as they are; SSH sessions are a separate layer.',
        sshConsentReinstall: 'The confirmation is shown again after every installation, reinstallation, or update of the plugin; saved connections and keys are kept.',
        sshConsentStorage: 'Connections and keys are stored in {path}. Generated keys are kept there in a single copy; imported keys are copied into the connection folder. Passwords and passphrases are not stored.',
        sshConsentUninstall: 'Removing the plugin does not delete this folder. Until the connections are deleted, the keys stay on disk and grant access to the servers. Delete a connection and its key in the SSH sessions block with the delete button.',
        sshConsentRights: 'Access to remote files and commands is exactly the rights of the account used to connect. There is no separate read-only mode for SSH.',
        sshConsentKeys: 'Keys are readable by the local user. This is convenience, not a security boundary: do not connect to servers you would not trust this machine with.',
        sshConsentOk: 'I understand',
        sshConsentSaveError: 'Could not save the acknowledgement',
        sshErrBridge: 'The plugin bridge is unavailable',
        sshErrForbidden: 'No access to the plugin bridge',
        sshErrHostUnavailable: 'The SSH host half is not loaded in the current DSH process. Fully restart DSH (tray → Exit) and open the panel again.',
        sshErrBusy: 'A connection is already in progress',
        sshErrKeyMissing: 'Add a key to the connection first',
        sshErrInvalid: 'Check the host, port and user',
        sshErrConfirm: 'Deletion confirmation is required',
        sshErrNotFound: 'Connection not found',
        sshErrHostkeyMismatch: 'The stored fingerprint is different',
        sshErrKeyExists: 'A key already exists',
        sshErrKeygen: 'Could not generate the key',
        sshErrAuth: 'Wrong login, password or key',
        sshErrHostKeyVerify: 'The server fingerprint was not confirmed',
        sshErrRefused: 'The server refused the connection (port closed?)',
        sshErrDns: 'Host not found',
        sshErrTimeout: 'Timed out',
        sshErrConnect: 'Could not connect',
        sshErrNetwork: 'Network error',
        sshErrUnknown: 'Request failed',
        sshErrDelete: 'Could not delete the connection',
        sshErrActive: 'Disconnect the active connection first',
        sshErrHostkeySave: 'Could not save the fingerprint',
        sshErrFields: 'Fill in the host and the user.',
        sshErrDuplicateTitle: 'A connection with this name already exists.',
        sshErrPort: 'The port must be a number from 1 to 65535.',
        sshErrKeyFile: 'Choose a private key file.',
        sshErrLoginRequired: 'Enter the login',
        sshErrPasswordRequired: 'Enter the password',
        sshErrPassword: 'Wrong password',
        sshErrPassphrase: 'Wrong key passphrase',
        sshErrBootstrap: 'Could not sign in with login and password or add the key to the server',
        sshErrKeyNotAccepted: 'The key was added to authorized_keys, but key sign-in still failed. Check ~/.ssh (700), authorized_keys (600) and sshd settings.',
        sshErrKeyPresentNotAccepted: 'The key is already in authorized_keys, but key sign-in still failed. Check ~/.ssh (700), authorized_keys (600) and sshd settings.',
        sshErrKeyNotAcceptedWindows: 'The key was added, but Windows still rejected key sign-in. An administrator account reads C:\\ProgramData\\ssh\\administrators_authorized_keys (Administrators/SYSTEM only), not ~/.ssh/authorized_keys. Also check PubkeyAuthentication in sshd_config.',
        sshErrKeyPresentNotAcceptedWindows: 'The key is present, but Windows still rejected key sign-in. For an administrator account check C:\\ProgramData\\ssh\\administrators_authorized_keys and its Administrators/SYSTEM-only permissions; also check PubkeyAuthentication in sshd_config.',
        sshAttach: 'Attach SSH session…',
        sshAttachTitle: 'Attach an SSH session',
        sshAttachEmpty: 'No active SSH sessions. Connect one in the SSH sessions block first.',
        sshAttachAllAttached: 'Every connected SSH session is already attached to this project.',
        sshUsedInOtherWorkspaces: 'also used by other workspaces: {count}',
        sshAttachFailed: 'Could not attach the SSH session',
        copyTitle: 'Copy to another tree',
        copySource: 'From',
        copyTarget: 'To',
        copyConflicts: 'Already present',
        copyReplaceAll: 'Replace all',
        copySummary: 'folders, files, total',
        copyDirs: 'folders',
        copyFiles: 'files',
        copyMerge: 'Folders to merge',
        copySymlinks: 'Symlinks skipped',
        copyStart: 'Copy',
        copyProgress: 'Copying…',
        copyStop: 'Stop',
        copyDone: 'Copy finished',
        copyStopped: 'Copy stopped',
        copyErrors: 'Errors',
        copySkipped: 'Skipped',
        copyTypeConflict: 'type mismatch',
        copyNoItems: 'Nothing to copy',
        close: 'Close',
        sshRootSwitchTo: 'Switch to',
        sshRootDrives: 'Local drives',
        sshRootHome: 'Home folder',
        sshOpenTerminal: 'New terminal',
        terminalTitle: 'Terminal',
        terminalWindowTitle: 'Terminals',
        terminalEmpty: 'No terminals yet. Open one from an SSH connection.',
        terminalNew: 'New terminal',
        terminalClose: 'Close terminal',
        terminalOpenFailed: 'Could not open the terminal',
        terminalWaiting: 'Waiting for the SSH connection…',
        terminalClosed: 'Session closed',
        createAction: 'Create',
        sshEntryDeleteTitle: 'Delete this object?',
        sshEntryDeleteText: 'The object will be removed permanently.',
        sshActionFailed: 'SSH action failed',
        sshDetach: 'Detach SSH session',
        sshDetachTitle: 'Detach the SSH session?',
        sshDetachText: 'The session is detached from this project only. The SSH connection stays active for other workspaces.',
        sshDetachConfirm: 'Detach',
        sshDetachFailed: 'Could not detach the SSH session',
        sshMissingConnection: 'SSH connection not found',
        sshTab: 'SSH',
        mcpTab: 'MCP',
        mcpTitle: 'MCP servers',
        mcpAdd: 'Add',
        mcpEmpty: 'No MCP servers yet. Add a server to use it in a chat.',
        mcpAttachHint: 'Servers are attached to one chat only.',
        mcpAttach: 'Attach to chat',
        mcpDetach: 'Detach',
        mcpEdit: 'Edit',
        mcpDelete: 'Delete',
        mcpDeleteTitle: 'Delete MCP server?',
        mcpDeleteText: '“{name}” will be removed from the catalog and from every chat. Its saved credentials will be deleted.',
        mcpSave: 'Save',
        mcpCancel: 'Cancel',
        mcpAddTitle: 'New MCP server',
        mcpEditTitle: 'Edit MCP server',
        mcpFieldName: 'Name',
        mcpFieldNameHint: 'Latin letters, digits, _ and -; up to 32 characters. Used in tool names.',
        mcpFieldUrl: 'URL',
        mcpFieldAuth: 'Authorization',
        mcpAuthNone: 'None (anonymous)',
        mcpAuthBearer: 'Bearer token',
        mcpAuthApiKey: 'API key in header',
        mcpAuthBasic: 'Basic (username and password)',
        mcpAuthOAuth: 'OAuth 2.1',
        mcpFieldHeader: 'Header name',
        mcpFieldToken: 'Token',
        mcpFieldUsername: 'Username',
        mcpFieldPassword: 'Password',
        mcpFieldScope: 'Scope (optional)',
        mcpSecretKeep: 'Leave empty to keep the saved value',
        mcpOAuthHint: 'Save the server and attach it to a chat. Then start sign-in and open the authorization page.',
        mcpPreferLabel: 'Prefer MCP tools',
        mcpPreferHint: 'When several tools fit the request, use the tools of this server first.',
        mcpPriorityTitleOn: 'MCP priority is enabled in this chat',
        mcpPriorityTitleOff: 'Enable MCP priority in this chat',
        mcpPreferBadge: 'MCP priority',
        mcpOAuthStart: 'Sign in',
        mcpOpenAuth: 'Open sign-in page',
        mcpStatusConnected: 'Connected · {count} tools',
        mcpStatusWaitingAuth: 'Sign-in required',
        mcpStatusWaitingCred: 'Credentials required',
        mcpStatusConnecting: 'Connecting…',
        mcpStatusReconnecting: 'Reconnecting…',
        mcpStatusFailed: 'Connection failed',
        mcpStatusClosed: 'Disconnected',
        mcpStatusInactive: 'Not running',
        mcpChat: 'MCP',
        mcpChatAttached: 'Attached',
        mcpShowAll: 'Show all attached servers',
        mcpError: 'MCP action failed',
        mcpErrUnavailable: 'The MCP host service is unavailable.',
        mcpErrInvalidName: 'Name: Latin letters, digits, _ or -, up to 32 characters.',
        mcpErrInvalidUrl: 'Use an http:// or https:// URL without credentials or a fragment.',
        mcpErrInvalidAuth: 'Choose an authorization type.',
        mcpErrInvalidHeader: 'Invalid header name.',
        mcpErrInvalidScope: 'Invalid OAuth scope.',
        mcpErrInvalidServer: 'Invalid MCP server fields.',
        mcpErrInvalidRequest: 'Invalid MCP request.',
        mcpErrNameTaken: 'An MCP server with that name already exists.',
        mcpErrNotFound: 'MCP server not found.',
        mcpErrSecretRequired: 'Enter the token or password for the selected authorization type.',
        mcpErrTooMany: 'Too many MCP servers or attachments.',
        mcpErrNoActiveChat: 'Open a chat before signing in.',
        mcpErrNotAttached: 'Attach the server to this chat first.',
        mcpErrOAuthStart: 'Could not start OAuth sign-in.',
        mcpErrOAuthUnavailable: 'Attach the server to this chat before signing in.',
        mcpErrRequest: 'MCP request failed.',
      },
      ru: {
        title: 'BPND IDE',
        loading: 'Загрузка…',
        error: 'Не удалось прочитать папку',
        refresh: 'Обновить',
        collapseAll: 'Свернуть все',
        truncated: 'Список обрезан',
        emptyFolder: 'Папка пуста',
        menu: 'Настройки',
        showHidden: 'Показывать скрытые файлы и папки',
        hideHidden: 'Скрывать скрытые файлы и папки',
        hiddenReveal: 'Показать скрытые и выделить',
        iconTheme: 'Тема значков',
        iconThemeColor: 'Цветная',
        iconThemePastel: 'Пастельная',
        iconThemeContrast: 'Контрастная',
        iconThemeVsCode: 'VS Code',
        treeMenu: 'Настройки дерева',
        hiddenEntries: 'Скрытые файлы и папки',
        attachedFolders: 'Подключённые папки',
        attachFolder: 'Подключить папку…',
        attachManual: 'Ввести путь вручную',
        attachPlaceholder: 'Абсолютный путь, Enter — подключить',
        attachEmpty: 'Нет подключённых папок',
        attachWritable: 'запись',
        attachAllowWrite: 'Разрешить запись',
        attachReadOnlyHint: 'Только чтение. Правый клик по папке — «Разрешить запись».',
        attachWritableHint: 'Запись в эту папку разрешена.',
        attachDetach: 'Отсоединить папку',
        detachTitle: 'Отсоединить папку?',
        detachConfirm: 'Отсоединить',
        detachWarning: 'Папка будет убрана из списка панели. Файлы на диске не изменятся.',
        attachInvalidPath: 'Введите абсолютный путь к папке',
        attachNotFound: 'Папка не найдена',
        attachNotDirectory: 'Это не папка',
        attachNested: 'Папка пересекается с проектом или другой подключённой папкой',
        attachDuplicate: 'Папка уже подключена',
        attachDuplicateAlias: 'Псевдоним уже занят',
        attachFailed: 'Не удалось подключить папку',
        attachPickerUnavailable: 'Системный диалог выбора папки здесь недоступен — введите путь ниже.',
        attachPickerFailed: 'Системный диалог не открылся — введите путь ниже.',
        attachUnavailable: 'Файловые действия недоступны',
        appZoomTitle: 'Масштаб приложения',
        contentZoomTitle: 'Масштаб содержимого редактора и превью',
        terminalContentZoomTitle: 'Масштаб содержимого терминалов',
        agentContentZoomTitle: 'Масштаб содержимого команд агента',
        menuZoomTitle: 'Масштаб контекстного и всплывающего меню',
        resetZooms: 'Сбросить все масштабы до 100%',
        debugLog: 'Дебаг-лог',
        debugLogHint: 'Подробные JSONL-события в ~/.dsh/bpnd-ide/debug. Включать только на время воспроизведения сбоя.',
        treeZoomTitle: 'Масштаб локального дерева файлов',
        zoomIn: 'Крупнее',
        zoomOut: 'Мельче',
        zoomReset: 'Сбросить на 100%',
        watchOff: 'Автообновление недоступно — «Обновить» в меню «…»',
        readOnly: 'только чтение',
        unsaved: 'не сохранено',
        saved: 'сохранено',
        saving: 'Сохранение…',
        save: 'Сохранить',
        discard: 'Не сохранять',
        closeDirtyTitle: 'Сохранить изменения?',
        closeDirtyBody: 'В файле есть несохранённые изменения.',
        saveConflictTitle: 'Файл изменён на диске',
        saveConflictBody: 'Перезагрузить его с диска или перезаписать содержимым редактора?',
        reloadFromDisk: 'Перезагрузить',
        overwrite: 'Перезаписать',
        editorTooLarge: 'Файл слишком большой для редактирования — открыт только для чтения.',
        preview: 'Просмотр',
        table: 'Таблица',
        source: 'Исходник',
        browser: 'Браузер',
        fit: 'Вписать',
        imageTooLarge: 'Изображение больше 50 МиБ.',
        fileDeleted: 'Файл удалён с диска',
        saveFailed: 'Не удалось сохранить файл',
        readFailed: 'Не удалось прочитать файл',
        loadMore: 'Показать ещё строки',
        lines: 'строк',
        emptyFile: 'Пустой файл',
        notText: 'Файл не является текстовым',
        tooLarge: 'Файл слишком большой для просмотра',
        notFound: 'Файл не найден',
        notRegular: 'Это не обычный файл',
        noFileOpen: 'Файл не открыт',
        noFileOpenSub: 'Выберите файл в дереве — он откроется здесь.',
        closeTab: 'Закрыть',
        closeTabMenu: 'Закрыть вкладку',
        splitRight: 'Разделить вправо',
        splitDown: 'Разделить вниз',
        openInNewAreaRight: 'Открыть в новой области справа',
        openInNewAreaDown: 'Открыть в новой области снизу',
        terminalToChat: 'Перенести терминалы под чат',
        terminalToIde: 'Вернуть терминалы в IDE',
        agentToChat: 'Перенести команды агента под чат',
        agentToIde: 'Вернуть команды агента в IDE',
        closeGroup: 'Закрыть область',
        closeGroupDirty: 'Сначала сохраните или закройте изменённые вкладки этой области',
        findPlaceholder: 'Найти',
        replacePlaceholder: 'Заменить',
        matchCase: 'Учитывать регистр',
        wholeWord: 'Слово целиком',
        useRegex: 'Регулярное выражение',
        previousMatch: 'Предыдущее совпадение',
        nextMatch: 'Следующее совпадение',
        toggleReplace: 'Показать замену',
        replaceOne: 'Заменить',
        replaceAll: 'Заменить все',
        closeFind: 'Закрыть поиск',
        noResults: 'Нет результатов',
        syntaxError: 'Синтаксическая ошибка',
        syntaxErrors: 'Ошибок',
        syntaxErrorMissing: 'Синтаксическая ошибка — возможно, после этого места пропущен символ',
        syntaxErrorUnclosed: 'Похоже, эта конструкция не закрыта',
        syntaxErrorInlineSuite: 'Однострочное тело после «:» уже завершает блок — следующая строка не должна быть с отступом',
        syntaxErrorUnexpectedIndent: 'Неожиданный отступ',
        syntaxErrorUnindent: 'Отступ не совпадает ни с одним внешним уровнем',
        syntaxErrorExpectedBlock: 'Ожидался блок с отступом',
        problems: 'Ошибки',
        showProblems: 'Показать список ошибок',
        hideProblems: 'Скрыть список ошибок',
        resizeProblems: 'Изменить высоту списка ошибок (двойной клик — сброс)',
        previousError: 'Предыдущая ошибка',
        nextError: 'Следующая ошибка',
        newFolder: 'Новая папка',
        newFile: 'Новый файл',
        cancel: 'Отмена',
        createError: 'Не удалось создать запись',
        invalidName: 'Введите корректное имя',
        nameExists: 'Запись с таким именем уже существует',
        noWorkspace: 'У этой сессии нет workspace',
        fileActionsUnavailable: 'Действия с файлами недоступны — перезапустите Harness после обновления плагина',
        delete: 'Удалить',
        deleteTitle: 'Удалить?',
        deleting: 'Удаление…',
        deleteFileWarning: 'Файл будет удалён без возможности восстановления.',
        deleteFolderWarning: 'Папка будет удалена со всем содержимым. Восстановить нельзя.',
        deleteError: 'Не удалось удалить запись',
        deleteWarning: 'Запись будет удалена безвозвратно. Папки — со всем содержимым.',
        deleteOpenTabs: 'Эти файлы открыты в панели. Удаление закроет их вкладки во всех областях и потеряет несохранённые изменения.',
        deleteCloseTabs: 'Закрыть вкладки и удалить',
        deleted: 'Удалено',
        rename: 'Переименовать',
        renameError: 'Не удалось переименовать запись',
        copyName: 'Скопировать имя',
        copyRelativePath: 'Скопировать относительный путь',
        copyFullPath: 'Скопировать полный путь',
        copied: 'Скопировано',
        copyFailed: 'Не удалось скопировать',
        copySuffix: 'Копия',
        moveInvalid: 'Сюда переместить нельзя',
        moveError: 'Не удалось переместить запись',
        moved: 'Перемещено',
        copy: 'Копировать',
        cut: 'Вырезать',
        paste: 'Вставить',
        undo: 'Отменить',
        redo: 'Повторить',
        selectAll: 'Выделить всё',
        cutEntry: 'Вырезано',
        pasteConflictTitle: 'Запись уже существует',
        pasteConflictCopy: 'Скопировать с новым именем или заменить существующую запись?',
        pasteConflictCut: 'Переместить с новым именем или заменить существующую запись?',
        pasteRename: 'С новым именем',
        replace: 'Заменить',
        pasting: 'Вставка…',
        copying: 'Копирование…',
        moving: 'Перемещение…',
        pasteError: 'Не удалось вставить запись',
        sameLocation: 'Запись уже находится в этой папке',
        crossDevice: 'Перемещение между томами не поддерживается',
        selected: 'Выбрано',
        applyToAll: 'Применить ко всем',
        addedToChat: 'Добавлено в чат',
        chatUnavailable: 'Чат сейчас недоступен',
        dropToChat: 'Отпустите, чтобы добавить в чат',
        removeReference: 'Убрать ссылку',
        addToChat: 'Добавить в чат',
        externalChanged: 'Файл изменён на диске. Перезагрузка отменит несохранённые изменения.',
        externalDeleted: 'Файл удалён на диске. Буфер сохранён.',
        savedElsewhere: 'Файл сохранён в другой области. Перезагрузка отменит ваши изменения.',
        unsavedReferenceTitle: 'Файл изменён',
        unsavedReferenceBody: 'Ссылка указывает на сохранённую на диске версию. Сохранить файл перед добавлением?',
        saveAndAdd: 'Сохранить и добавить',
        addWithoutSaving: 'Добавить без сохранения',
        foldLine: 'Свернуть блок',
        unfoldLine: 'Развернуть блок',
        guideDescription: 'Дерево workspace и редактор файлов',
        panelRenderFailed: 'BPND IDE: ошибка отрисовки панели',
        reload: 'Перезагрузить',
        sshTitle: 'SSH-сессии',
        sshAddTitle: 'Новое SSH-подключение',
        sshAdd: 'Добавить SSH-подключение',
        sshAddButton: 'Добавить',
        sshEditTitle: 'Редактировать SSH-подключение',
        sshEdit: 'Редактировать',
        sshSave: 'Сохранить',
        sshEmpty: 'Пока нет SSH-подключений. Нажмите «+», чтобы добавить.',
        sshLoading: 'Загрузка…',
        sshConnected: 'Подключено',
        sshConnecting: 'Подключение…',
        sshAttempting: 'Идёт попытка подключения…',
        sshShowPassword: 'Показать пароль',
        sshHidePassword: 'Скрыть пароль',
        sshReconnecting: 'Переподключение…',
        sshAuthRequired: 'Нужно ввести пароль снова',
        agentLogTitle: 'Команды агента',
        agentLogEmpty: 'Команд пока нет',
        agentLogRunning: 'выполняется…',
        scrollToTop: 'Прокрутить в начало',
        scrollToBottom: 'Прокрутить в конец',
        paneHide: 'Скрыть',
        agentLogTruncated: '…вывод обрезан',
        paneCollapse: 'Свернуть в полоску',
        paneExpand: 'Развернуть',
        agentLogFold: 'Свернуть вывод',
        agentLogUnfold: 'Показать вывод',
        agentLogFoldAll: 'Свернуть все команды',
        agentLogUnfoldAll: 'Развернуть все команды',
        agentLogNoOutput: 'Нет команд с выводом',
        agentLogSessions: 'Сессии с командами',
        agentLogCopyCommand: 'Копировать команду',
        agentLogCopyOutput: 'Копировать команду с выводом',
        agentLogCopyAll: 'Скопировать всё',
        agentLogEnable: 'Включить логирование команд',
        agentLogDisable: 'Выключить логирование команд',
        agentLogToggleBusy: 'Логирование нельзя переключить во время выполнения команды',
        agentLogImportTitle: 'Включить логирование команд?',
        agentLogImportText: 'Во всех вкладках панели есть команды, ещё не записанные в лог ({count}). Добавить их все?',
        agentLogImportAll: 'Добавить всё и включить',
        agentLogImportNew: 'Только новые команды',
        agentLogImportProgress: 'Добавление команд в лог…',
        agentLogBadge: 'LOG',
        agentLogSafeMode: 'Безопасный режим (маскировать секреты)',
        agentLogSafeOn: 'безопасный режим включён',
        agentLogSafeOff: 'безопасный режим выключен',
        agentLogNotice: 'Логирование команд включено по умолчанию. Логи сохраняются в .dsh-bpnd-agent-logs в корне проекта.',
        agentLogNoticeSafe: 'Логирование команд включено по умолчанию; безопасный режим маскирует распознаваемые секреты. Логи сохраняются в .dsh-bpnd-agent-logs в корне проекта.',
        railLabel: 'Окна панели',
        sudoTitle: 'Пароль sudo',
        sudoHint: 'Используется один раз для этой команды. Не сохраняется и не попадает в чат.',
        sudoSubmit: 'Выполнить',
        sudoSubmitting: 'Выполняется…',
        sudoEmpty: 'Введите пароль',
        sudoWrongPassword: 'Неверный пароль',
        sudoFailed: 'Не удалось выполнить команду',
        execErrTimeout: 'Команда не завершилась',
        execErrCancelled: 'Отменено',
        execErrNotConnected: 'Нет активного SSH-соединения',
        execErrSudoTimeout: 'Пароль sudo не введён',
        execErrFailed: 'Команда не выполнена',
        sudoWaiting: 'ожидает пароль sudo…',
        sshHostKeyNeeded: 'Нужно подтверждение',
        sshError: 'Ошибка',
        sshIdle: 'Не подключено',
        sshConnect: 'Подключиться',
        sshDisconnect: 'Отключиться',
        sshRetry: 'Повторить',
        sshCancel: 'Отмена',
        sshFieldTitle: 'Название (необязательно)',
        sshPlaceholderTitle: 'devbox',
        sshPlaceholderHost: '192.168.1.10',
        sshPlaceholderUser: 'panda',
        sshFieldHost: 'Хост',
        sshFieldPort: 'Порт',
        sshFieldUser: 'Пользователь',
        sshLogin: 'Логин',
        sshAuthPassword: 'Логин и пароль',
        sshAuthKey: 'SSH-ключ',
        sshKeyGenerate: 'Сгенерировать ключ',
        sshKeyImport: 'Использовать файл',
        sshKeyKeep: 'Оставить текущий ключ',
        sshKeyPassphrase: 'Парольная фраза ключа (необязательно)',
        sshKeyFile: 'Файл приватного ключа',
        sshKeyOtherFile: 'Другой файл ключа (необязательно)',
        sshChooseFile: 'Выбрать файл',
        sshNoFile: 'Файл не выбран',
        sshPassword: 'Пароль',
        sshKeyHintSaved: 'Ключ сохранён в папке подключения. Можно выбрать новый файл вместо него.',
        sshKeyHintMissing: 'Ключ не сохранён. Выберите файл приватного ключа.',
        sshKeyEditHint: 'Ключ уже сохранён в папке подключения. Его можно оставить или заменить.',
        sshKeyStaysOnDisk: 'Сохранённый ключ остаётся в папке подключения.',
        sshBootstrapHint: 'Если ключа ещё нет на сервере, можно один раз войти по логину и паролю: плагин добавит публичный ключ в ~/.ssh/authorized_keys (существующие ключи сохранятся) и переподключится по ключу.',
        sshBootstrapPassword: 'Пароль',
        sshBootstrapGo: 'Войти по логину и паролю и добавить ключ',
        sshBootstrapWorking: 'Добавляю ключ и переподключаюсь…',
        sshConnectTo: 'Подключение к «{title}»',
        sshHostKeyTitle: 'Подтверждение сервера',
        sshHostKeyReported: 'Сервер {host} сообщил отпечаток:',
        sshHostKeyStored: 'Сохранённый отпечаток: {fingerprint}',
        sshHostKeyTrust: 'Доверять и подключиться',
        sshDeleteTitle: 'Удалить подключение?',
        sshDeleteText: '«{title}» ({user}@{host}). Будут удалены все данные подключения и скопированные ключи. Восстановить их будет нельзя.',
        sshDeleteConfirm: 'Я понимаю, что данные подключения и скопированные ключи будут удалены без возможности восстановления.',
        sshDelete: 'Удалить',
        sshDeleteBlocked: 'Пока соединение активно, удаление недоступно. Сначала нажмите «Отключиться».',
        sshEditBlocked: 'Пока соединение активно, редактирование недоступно. Сначала нажмите «Отключиться».',
        sshConsentTitle: 'BPND IDE: SSH-сессии',
        sshConsentIntro: 'Плагин добавляет независимые SSH-подключения. Локальный проект и его дерево остаются как есть; SSH-сессии — отдельный слой.',
        sshConsentReinstall: 'Подтверждение показывается заново после каждой установки, повторной установки или обновления плагина; сохранённые подключения и ключи при этом сохраняются.',
        sshConsentStorage: 'Подключения и ключи хранятся в {path}. Ключи, сгенерированные плагином, лежат там в единственном экземпляре; импортированные ключи копируются в папку подключения. Пароли и парольные фразы не сохраняются.',
        sshConsentUninstall: 'Удаление плагина не удаляет эту папку. Пока подключения не удалены, ключи остаются на диске и дают доступ к серверам. Удалить подключение и его ключ можно в блоке SSH-сессий, кнопкой удаления у подключения.',
        sshConsentRights: 'Доступ к удалённым файлам и командам — ровно в правах учётной записи, под которой выполняется вход. Отдельного режима «только чтение» для SSH нет.',
        sshConsentKeys: 'Ключи читаемы локальным пользователем. Это удобство, а не граница безопасности: не подключайтесь к серверам, доступ к которым нельзя доверить этой машине.',
        sshConsentOk: 'Я понял',
        sshConsentSaveError: 'Не удалось сохранить подтверждение',
        sshErrBridge: 'Мост плагина недоступен',
        sshErrForbidden: 'Нет доступа к мосту плагина',
        sshErrHostUnavailable: 'Хост-часть SSH не загружена в текущем процессе DSH. Полностью перезапустите DSH (трей → Exit) и откройте панель заново.',
        sshErrBusy: 'Подключение уже выполняется',
        sshErrKeyMissing: 'Сначала добавьте ключ к подключению',
        sshErrInvalid: 'Проверьте хост, порт и пользователя',
        sshErrConfirm: 'Нужно подтверждение удаления',
        sshErrNotFound: 'Подключение не найдено',
        sshErrHostkeyMismatch: 'Сохранённый отпечаток отличается',
        sshErrKeyExists: 'Ключ уже существует',
        sshErrKeygen: 'Не удалось сгенерировать ключ',
        sshErrAuth: 'Неверный логин, пароль или ключ',
        sshErrHostKeyVerify: 'Отпечаток сервера не подтверждён',
        sshErrRefused: 'Сервер отказал в подключении (порт закрыт?)',
        sshErrDns: 'Хост не найден',
        sshErrTimeout: 'Истекло время ожидания',
        sshErrConnect: 'Не удалось подключиться',
        sshErrNetwork: 'Ошибка сети',
        sshErrUnknown: 'Запрос не выполнен',
        sshErrDelete: 'Не удалось удалить подключение',
        sshErrActive: 'Сначала отключите активное подключение',
        sshErrHostkeySave: 'Не удалось сохранить отпечаток',
        sshErrFields: 'Заполните хост и пользователя.',
        sshErrDuplicateTitle: 'Подключение с таким названием уже существует.',
        sshErrPort: 'Порт должен быть числом от 1 до 65535.',
        sshErrKeyFile: 'Выберите файл приватного ключа.',
        sshErrLoginRequired: 'Введите логин',
        sshErrPasswordRequired: 'Введите пароль',
        sshErrPassword: 'Неверный пароль',
        sshErrPassphrase: 'Неверная парольная фраза ключа',
        sshErrBootstrap: 'Не удалось войти по логину и паролю или добавить ключ на сервер',
        sshErrKeyNotAccepted: 'Ключ добавлен в authorized_keys, но вход по ключу не сработал. Проверьте права ~/.ssh (700), authorized_keys (600) и настройки sshd.',
        sshErrKeyPresentNotAccepted: 'Ключ уже есть в authorized_keys, но вход по нему не сработал. Проверьте права ~/.ssh (700), authorized_keys (600) и настройки sshd.',
        sshErrKeyNotAcceptedWindows: 'Ключ добавлен, но Windows всё равно не принял вход по ключу. Для учётной записи администратора ключ должен быть в C:\\ProgramData\\ssh\\administrators_authorized_keys с доступом только у Administrators и SYSTEM, а не в ~/.ssh/authorized_keys. Также проверьте PubkeyAuthentication в sshd_config.',
        sshErrKeyPresentNotAcceptedWindows: 'Ключ уже есть, но Windows всё равно не принял вход по ключу. Для администратора проверьте C:\\ProgramData\\ssh\\administrators_authorized_keys и права только у Administrators и SYSTEM; также проверьте PubkeyAuthentication в sshd_config.',
        sshAttach: 'Добавить SSH-сессию…',
        sshAttachTitle: 'Добавить SSH-сессию',
        sshAttachEmpty: 'Нет активных SSH-сессий. Сначала подключитесь в блоке SSH-сессий.',
        sshAttachAllAttached: 'Все подключённые SSH-сессии уже привязаны к этому проекту.',
        sshUsedInOtherWorkspaces: 'также используется в других workspace: {count}',
        sshAttachFailed: 'Не удалось прикрепить SSH-сессию',
        copyTitle: 'Копирование в другое дерево',
        copySource: 'Откуда',
        copyTarget: 'Куда',
        copyConflicts: 'Уже есть',
        copyReplaceAll: 'Заменить все',
        copySummary: 'папок, файлов, общий размер',
        copyDirs: 'папок',
        copyFiles: 'файлов',
        copyMerge: 'Папок к слиянию',
        copySymlinks: 'Симлинков пропущено',
        copyStart: 'Копировать',
        copyProgress: 'Копирование…',
        copyStop: 'Остановить',
        copyDone: 'Копирование завершено',
        copyStopped: 'Копирование остановлено',
        copyErrors: 'Ошибки',
        copySkipped: 'Пропущено',
        copyTypeConflict: 'не совпадает тип',
        copyNoItems: 'Нечего копировать',
        close: 'Закрыть',
        sshRootSwitchTo: 'Переключить на',
        sshRootDrives: 'Локальные диски',
        sshRootHome: 'Домашняя папка',
        sshOpenTerminal: 'Новый терминал',
        terminalTitle: 'Терминал',
        terminalWindowTitle: 'Терминалы',
        terminalEmpty: 'Терминалов пока нет. Откройте терминал в SSH-подключении.',
        terminalNew: 'Новый терминал',
        terminalClose: 'Закрыть терминал',
        terminalOpenFailed: 'Не удалось открыть терминал',
        terminalWaiting: 'Ожидание SSH-подключения…',
        terminalClosed: 'Сессия закрыта',
        createAction: 'Создать',
        sshEntryDeleteTitle: 'Удалить объект?',
        sshEntryDeleteText: 'Объект будет удалён безвозвратно.',
        sshActionFailed: 'Не удалось выполнить действие',
        sshDetach: 'Отсоединить SSH-сессию',
        sshDetachTitle: 'Отсоединить SSH-сессию?',
        sshDetachText: 'Сессия будет откреплена только от этого проекта. SSH-соединение останется активным для других workspace.',
        sshDetachConfirm: 'Отсоединить',
        sshDetachFailed: 'Не удалось отсоединить SSH-сессию',
        sshMissingConnection: 'SSH-подключение не найдено',
        sshTab: 'SSH',
        mcpTab: 'MCP',
        mcpTitle: 'MCP-серверы',
        mcpAdd: 'Добавить',
        mcpEmpty: 'MCP-серверов пока нет. Добавьте сервер, чтобы использовать его в чате.',
        mcpAttachHint: 'Серверы прикрепляются только к одному чату.',
        mcpAttach: 'Прикрепить к чату',
        mcpDetach: 'Открепить',
        mcpEdit: 'Изменить',
        mcpDelete: 'Удалить',
        mcpDeleteTitle: 'Удалить MCP-сервер?',
        mcpDeleteText: '«{name}» будет удалён из каталога и из всех чатов. Сохранённые учётные данные будут удалены.',
        mcpSave: 'Сохранить',
        mcpCancel: 'Отмена',
        mcpAddTitle: 'Новый MCP-сервер',
        mcpEditTitle: 'Изменить MCP-сервер',
        mcpFieldName: 'Имя',
        mcpFieldNameHint: 'Латинские буквы, цифры, _ и -; до 32 символов. Используется в именах инструментов.',
        mcpFieldUrl: 'URL',
        mcpFieldAuth: 'Авторизация',
        mcpAuthNone: 'Без авторизации (анонимно)',
        mcpAuthBearer: 'Bearer-токен',
        mcpAuthApiKey: 'API-ключ в заголовке',
        mcpAuthBasic: 'Basic (логин и пароль)',
        mcpAuthOAuth: 'OAuth 2.1',
        mcpFieldHeader: 'Имя заголовка',
        mcpFieldToken: 'Токен',
        mcpFieldUsername: 'Логин',
        mcpFieldPassword: 'Пароль',
        mcpFieldScope: 'Scope (необязательно)',
        mcpSecretKeep: 'Оставьте пустым, чтобы сохранить текущее значение',
        mcpOAuthHint: 'Сохраните сервер и прикрепите его к чату. Затем нажмите «Войти» и откройте страницу авторизации.',
        mcpPreferLabel: 'Приоритет MCP',
        mcpPreferHint: 'При выборе между подходящими инструментами сначала использовать инструменты этого сервера.',
        mcpPriorityTitleOn: 'Приоритет MCP в этом чате включён',
        mcpPriorityTitleOff: 'Включить приоритет MCP в этом чате',
        mcpPreferBadge: 'Приоритет MCP',
        mcpOAuthStart: 'Войти',
        mcpOpenAuth: 'Открыть страницу входа',
        mcpStatusConnected: 'Подключено · инструментов: {count}',
        mcpStatusWaitingAuth: 'Нужна авторизация',
        mcpStatusWaitingCred: 'Нужны данные доступа',
        mcpStatusConnecting: 'Подключение…',
        mcpStatusReconnecting: 'Переподключение…',
        mcpStatusFailed: 'Ошибка подключения',
        mcpStatusClosed: 'Отключено',
        mcpStatusInactive: 'Не запущено',
        mcpChat: 'MCP',
        mcpChatAttached: 'Прикреплено',
        mcpShowAll: 'Показать все прикреплённые серверы',
        mcpError: 'Действие MCP не выполнено',
        mcpErrUnavailable: 'Хост-служба MCP недоступна.',
        mcpErrInvalidName: 'Имя: латинские буквы, цифры, _ или -, до 32 символов.',
        mcpErrInvalidUrl: 'Нужен URL http:// или https:// без логина, пароля и фрагмента.',
        mcpErrInvalidAuth: 'Выберите тип авторизации.',
        mcpErrInvalidHeader: 'Неверное имя заголовка.',
        mcpErrInvalidScope: 'Неверный OAuth scope.',
        mcpErrInvalidServer: 'Неверные поля MCP-сервера.',
        mcpErrInvalidRequest: 'Неверный запрос MCP.',
        mcpErrNameTaken: 'MCP-сервер с таким именем уже есть.',
        mcpErrNotFound: 'MCP-сервер не найден.',
        mcpErrSecretRequired: 'Введите токен или пароль для выбранного типа авторизации.',
        mcpErrTooMany: 'Слишком много MCP-серверов или прикреплений.',
        mcpErrNoActiveChat: 'Откройте чат перед входом.',
        mcpErrNotAttached: 'Сначала прикрепите сервер к этому чату.',
        mcpErrOAuthStart: 'Не удалось начать вход OAuth.',
        mcpErrOAuthUnavailable: 'Прикрепите сервер к этому чату перед входом.',
        mcpErrRequest: 'Запрос MCP не выполнен.',
      },
    }

    const fallbackT = (key) => dicts.en[key] ?? key

    /** The plugin tooltip: fades in on hover and fades out on leave. */
    const TOOLTIP_CSS = `
      .bpnd-tip { position: fixed; z-index: 2147483647; box-sizing: border-box; max-width: min(320px, calc(100vw - 16px)); padding: 6px 8px; border-radius: 7px; border: 1px solid var(--bpnd-pop-border, rgba(0,0,0,.15)); background: var(--bpnd-pop-bg, #ffffff); color: var(--bpnd-pop-fg, #0f1115); box-shadow: var(--bpnd-dialog-shadow, 0 8px 24px rgba(0,0,0,.25)); font-family: inherit; font-size: 12px; line-height: 16px; white-space: pre-wrap; overflow-wrap: anywhere; opacity: 0; visibility: hidden; transition: opacity 180ms ease; pointer-events: none; }
      body[data-ds-dark-theme] .bpnd-tip { border-color: var(--bpnd-pop-border, rgba(255,255,255,.12)); background: var(--bpnd-pop-bg, #232327); color: var(--bpnd-pop-fg, #f9fafb); box-shadow: var(--bpnd-dialog-shadow, 0 8px 24px rgba(0,0,0,.5)); }
      .bpnd-tip.is-visible { opacity: 1; }
    `

    /**
     * One shared tooltip for every element carrying `data-bpnd-tip`, across the
     * panel and the SSH shadow root. It fades in on hover and fades out on
     * leave; the element stays mounted until the fade-out finishes.
     */
    function startTooltips() {
      if (typeof document === 'undefined' || document.body === null) return undefined
      const SHOW_DELAY_MS = 350
      const FADE_MS = 200
      const tip = document.createElement('div')
      tip.className = 'bpnd-tip'
      tip.setAttribute('role', 'tooltip')
      tip.setAttribute('aria-hidden', 'true')
      tip.style.visibility = 'hidden'
      document.body.append(tip)
      const style = document.createElement('style')
      style.dataset.bpndTooltip = 'true'
      style.textContent = TOOLTIP_CSS
      document.head.append(style)

      let current = null
      let showTimer = 0
      let hideTimer = 0
      let watchTimer = 0

      const stopWatching = () => {
        if (watchTimer) {
          window.clearInterval(watchTimer)
          watchTimer = 0
        }
      }
      const hide = () => {
        window.clearTimeout(showTimer)
        showTimer = 0
        stopWatching()
        if (!tip.classList.contains('is-visible')) {
          tip.setAttribute('aria-hidden', 'true')
          return
        }
        tip.classList.remove('is-visible')
        tip.setAttribute('aria-hidden', 'true')
        window.clearTimeout(hideTimer)
        hideTimer = window.setTimeout(() => {
          hideTimer = 0
          if (!tip.classList.contains('is-visible')) {
            tip.style.visibility = 'hidden'
            tip.textContent = ''
          }
        }, FADE_MS)
      }
      const targetOf = (event) => {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target]
        for (const node of path) {
          if (node instanceof Element) {
            const text = node.getAttribute('data-bpnd-tip')
            if (text !== null && text !== '') return node
          }
        }
        return null
      }
      const reveal = (element) => {
        if (element === null || !element.isConnected) return
        const text = element.getAttribute('data-bpnd-tip')
        if (text === null || text === '') return
        window.clearTimeout(hideTimer)
        hideTimer = 0
        tip.textContent = text
        tip.style.left = '0px'
        tip.style.top = '0px'
        tip.style.visibility = 'visible'
        const rect = element.getBoundingClientRect()
        const box = tip.getBoundingClientRect()
        const gap = 6
        const edge = 8
        let left = rect.left + (rect.width - box.width) / 2
        left = Math.max(edge, Math.min(left, window.innerWidth - box.width - edge))
        let top = rect.bottom + gap
        if (top + box.height > window.innerHeight - edge && rect.top - gap - box.height >= edge) {
          top = rect.top - gap - box.height
        }
        top = Math.max(edge, Math.min(top, window.innerHeight - box.height - edge))
        tip.style.left = `${Math.round(left)}px`
        tip.style.top = `${Math.round(top)}px`
        tip.setAttribute('aria-hidden', 'false')
        void tip.offsetWidth
        tip.classList.add('is-visible')
        stopWatching()
        watchTimer = window.setInterval(() => {
          if (!element.isConnected) {
            current = null
            hide()
          }
        }, 250)
      }
      const schedule = (next) => {
        if (current === next) return
        current = next
        window.clearTimeout(showTimer)
        showTimer = 0
        hide()
        if (next === null) return
        showTimer = window.setTimeout(() => {
          showTimer = 0
          if (current === next) reveal(next)
        }, SHOW_DELAY_MS)
      }
      const onOver = (event) => {
        schedule(targetOf(event))
      }
      const onOut = (event) => {
        if (current === null) return
        const related = event.relatedTarget
        if (related instanceof Node && current.contains(related)) return
        schedule(null)
      }
      const onDown = () => { schedule(null) }
      const onScroll = () => { schedule(null) }
      const onResize = () => { schedule(null) }

      document.addEventListener('pointerover', onOver, true)
      document.addEventListener('pointerout', onOut, true)
      document.addEventListener('pointerdown', onDown, true)
      window.addEventListener('scroll', onScroll, true)
      window.addEventListener('resize', onResize)
      return () => {
        window.clearTimeout(showTimer)
        window.clearTimeout(hideTimer)
        stopWatching()
        document.removeEventListener('pointerover', onOver, true)
        document.removeEventListener('pointerout', onOut, true)
        document.removeEventListener('pointerdown', onDown, true)
        window.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('resize', onResize)
        tip.remove()
        style.remove()
      }
    }

    /** Panel zoom: persisted per browser profile, one step at a time. */
    const ZOOM_KEY = 'bpnd-ide.zoom.v1'
    const ZOOM_MIN = 0.5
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
     * User settings: the Host config form is the source of truth, with a local
     * mirror for the first paint and for compositions without settings.
     *
     * The plugin entry id is the profile row id from cordis.patch.yml.
     */
    const SETTINGS_ENTRY = 'bpnd-ide'
    const SETTINGS_KEY = 'bpnd-ide.settings.v1'
    /**
     * Tree icon themes. Each theme draws its own file, folder and chevron
     * artwork for the light and the dark DSH scheme; sizes never change.
     */
    const ICON_THEME_COLOR = 'color'
    const ICON_THEME_PASTEL = 'pastel'
    const ICON_THEME_CONTRAST = 'contrast-c'
    const ICON_THEME_VSCODE = 'vscode'
    /** Retired ids, mapped onto the themes that remain. */
    const ICON_THEME_RETIRED = { 'contrast-a': ICON_THEME_CONTRAST, 'contrast-b': ICON_THEME_CONTRAST }
    /** First name of the flat artwork; kept so a saved value still resolves. */
    const ICON_THEME_PASTEL_LEGACY = 'contrast'
    const ICON_THEME_IDS = [ICON_THEME_VSCODE, ICON_THEME_PASTEL, ICON_THEME_CONTRAST, ICON_THEME_COLOR]
    const ICON_THEME_LABELS = {
      [ICON_THEME_VSCODE]: 'iconThemeVsCode',
      [ICON_THEME_PASTEL]: 'iconThemePastel',
      [ICON_THEME_CONTRAST]: 'iconThemeContrast',
      [ICON_THEME_COLOR]: 'iconThemeColor',
    }
    const SETTINGS_DEFAULTS = Object.freeze({
      zoom: 1,
      treeZoom: 1,
      contentZoom: 1,
      terminalContentZoom: 1,
      agentContentZoom: 1,
      menuZoom: 1,
      showHidden: false,
      iconTheme: ICON_THEME_VSCODE,
      debug: false,
    })
    const SETTINGS_KEYS = ['zoom', 'treeZoom', 'contentZoom', 'terminalContentZoom', 'agentContentZoom', 'menuZoom', 'showHidden', 'iconTheme', 'debug']

    /** Map any stored theme value onto a known id. */
    function normalizeIconTheme(value) {
      if (value === ICON_THEME_PASTEL_LEGACY) return ICON_THEME_PASTEL
      if (Object.prototype.hasOwnProperty.call(ICON_THEME_RETIRED, value)) return ICON_THEME_RETIRED[value]
      return ICON_THEME_IDS.includes(value) ? value : SETTINGS_DEFAULTS.iconTheme
    }

    /** Whether the id is the monochrome outline theme. */
    function isContrastTheme(value) {
      return value === ICON_THEME_CONTRAST
    }

    /** Opacity of a hidden entry's icon and label for the active icon theme. */
    function hiddenEntryOpacity(theme) {
      return theme === ICON_THEME_VSCODE ? HIDDEN_SETI_OPACITY : HIDDEN_ICON_OPACITY
    }

    /** Local mirror, also the migration source for the old zoom key. */
    function readLocalSettings() {
      const local = { ...SETTINGS_DEFAULTS, zoom: readZoom() }
      try {
        const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null')
        if (raw !== null && typeof raw === 'object') {
          if (Number.isFinite(raw.zoom) && raw.zoom >= ZOOM_MIN && raw.zoom <= ZOOM_MAX) local.zoom = raw.zoom
          if (Number.isFinite(raw.treeZoom) && raw.treeZoom >= ZOOM_MIN && raw.treeZoom <= ZOOM_MAX) local.treeZoom = raw.treeZoom
          if (Number.isFinite(raw.contentZoom) && raw.contentZoom >= ZOOM_MIN && raw.contentZoom <= ZOOM_MAX) local.contentZoom = raw.contentZoom
          if (Number.isFinite(raw.terminalContentZoom) && raw.terminalContentZoom >= ZOOM_MIN && raw.terminalContentZoom <= ZOOM_MAX) local.terminalContentZoom = raw.terminalContentZoom
          if (Number.isFinite(raw.agentContentZoom) && raw.agentContentZoom >= ZOOM_MIN && raw.agentContentZoom <= ZOOM_MAX) local.agentContentZoom = raw.agentContentZoom
          if (Number.isFinite(raw.menuZoom) && raw.menuZoom >= ZOOM_MIN && raw.menuZoom <= ZOOM_MAX) local.menuZoom = raw.menuZoom
          if (typeof raw.showHidden === 'boolean') local.showHidden = raw.showHidden
          if (typeof raw.debug === 'boolean') local.debug = raw.debug
          if (typeof raw.iconTheme === 'string') {
            local.iconTheme = normalizeIconTheme(raw.iconTheme)
          }
        }
      } catch { /* ignore broken or unavailable storage */ }
      return local
    }

    /** Small JSON slots in localStorage; broken or blocked storage reads as null. */
    function readStoreSlot(key) {
      try {
        const raw = localStorage.getItem(key)
        return raw === null ? null : JSON.parse(raw)
      } catch {
        return null
      }
    }

    function writeStoreSlot(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* quota or blocked */ }
    }

    // ---------------------------------------------------------------------
    // Opt-in diagnostic log. The settings menu toggles `debug`; the browser
    // writes a bounded localStorage ring first and ships batches to the Host,
    // which appends them synchronously to ~/.dsh/bpnd-ide/debug. Only IDs,
    // stages, durations, sizes and error metadata are recorded; file contents,
    // commands, terminal bytes and credentials are never passed here.
    // ---------------------------------------------------------------------
    const DEBUG_BUFFER_KEY = 'bpnd-ide.debug.buffer.v1'
    const DEBUG_MAX_BUFFER = 500
    const DEBUG_HEARTBEAT_MS = 5000
    const debugState = {
      enabled: false,
      starting: false,
      boot: '',
      seq: 0,
      dropped: 0,
      buffer: [],
      persistTimer: undefined,
      flushTimer: undefined,
      retryTimer: undefined,
      heartbeatTimer: undefined,
      flushing: false,
      flushAgain: false,
      listeners: undefined,
      longTaskObserver: undefined,
      hostFile: '',
      lastHeartbeatAt: 0,
      lastHeartbeatPerf: 0,
    }
    let debugRpcSeq = 0

    function debugNow() {
      return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
    }

    function debugRound(value) {
      return Math.round(value * 10) / 10
    }

    function debugClean(value, depth = 0, seen = new WeakSet()) {
      if (value === null || value === undefined) return value
      if (typeof value === 'boolean' || typeof value === 'number') {
        return Number.isFinite(value) ? value : String(value)
      }
      if (typeof value === 'bigint') return `${value.toString()}n`
      if (typeof value === 'string') {
        let safe
        try { safe = redactOutputText(value) } catch { safe = value }
        return safe.length > 4000 ? `${safe.slice(0, 4000)}…` : safe
      }
      if (typeof value !== 'object') return undefined
      if (depth >= 4) return '[depth]'
      if (seen.has(value)) return '[circular]'
      seen.add(value)
      try {
        if (value instanceof Error) {
          let stack = ''
          try { stack = redactOutputText(String(value.stack ?? '')) } catch { stack = String(value.stack ?? '') }
          let message = ''
          try { message = redactOutputText(String(value.message ?? '')) } catch { message = String(value.message ?? '') }
          return { name: value.name, message: message.slice(0, 1200), stack: stack.slice(0, 5000) }
        }
        if (Array.isArray(value)) return value.slice(0, 24).map((item) => debugClean(item, depth + 1, seen) ?? null)
        const out = {}
        let count = 0
        for (const [key, item] of Object.entries(value)) {
          if (count >= 40) break
          const next = debugClean(item, depth + 1, seen)
          if (next !== undefined) {
            out[String(key).slice(0, 80)] = next
            count += 1
          }
        }
        return out
      } finally {
        seen.delete(value)
      }
    }

    function readPersistedDebugBuffer() {
      try {
        const raw = JSON.parse(localStorage.getItem(DEBUG_BUFFER_KEY) ?? 'null')
        return Array.isArray(raw) ? raw.filter((item) => item !== null && typeof item === 'object') : []
      } catch {
        return []
      }
    }

    function persistDebugBuffer() {
      try {
        if (debugState.buffer.length === 0) localStorage.removeItem(DEBUG_BUFFER_KEY)
        else localStorage.setItem(DEBUG_BUFFER_KEY, JSON.stringify(debugState.buffer.slice(-DEBUG_MAX_BUFFER)))
      } catch { /* storage quota or private mode */ }
    }

    function scheduleDebugFlush(urgent = false) {
      if (!debugState.enabled) return
      if (urgent) {
        persistDebugBuffer()
        if (debugState.flushTimer !== undefined) {
          window.clearTimeout(debugState.flushTimer)
          debugState.flushTimer = undefined
        }
        void flushDebugBuffer()
        return
      }
      if (debugState.persistTimer === undefined) {
        debugState.persistTimer = window.setTimeout(() => {
          debugState.persistTimer = undefined
          persistDebugBuffer()
        }, 150)
      }
      if (debugState.flushTimer === undefined) {
        debugState.flushTimer = window.setTimeout(() => {
          debugState.flushTimer = undefined
          void flushDebugBuffer()
        }, 300)
      }
    }

    /**
     * Append one browser-side diagnostic event. Safe to call while debug is
     * off (returns immediately) and never throws into the instrumented code.
     * `urgent` persists synchronously and starts a flush for failure boundaries.
     */
    function clientDebugLog(event, data = {}, level = 'info', urgent = false) {
      if (!debugState.enabled) return
      try {
        let cleanData = {}
        try { cleanData = debugClean(data) ?? {} } catch { cleanData = {} }
        debugState.buffer.push({
          ts: new Date().toISOString(),
          seq: ++debugState.seq,
          boot: debugState.boot,
          level,
          event: String(event).slice(0, 120),
          data: cleanData,
        })
        if (debugState.buffer.length > DEBUG_MAX_BUFFER) {
          const excess = debugState.buffer.length - DEBUG_MAX_BUFFER
          debugState.buffer.splice(0, excess)
          debugState.dropped += excess
        }
        scheduleDebugFlush(urgent)
      } catch { /* diagnostics must never break the UI */ }
    }

    async function debugHostAction(op, extra = {}) {
      try {
        const token = await bridgeTokenValue()
        if (typeof token !== 'string') return undefined
        const response = await fetch('/bpnd-ide', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bpnd-token': token,
            'x-bpnd-debug-internal': '1',
          },
          body: JSON.stringify({ payload: { action: 'debug', op, ...extra } }),
        })
        if (response.status === 403) {
          bridgeToken = undefined
          return undefined
        }
        if (!response.ok) return undefined
        const data = await response.json()
        const result = data?.result
        if (result?.kind !== 'ok') return undefined
        try { return JSON.parse(result.text) } catch { return undefined }
      } catch {
        return undefined
      }
    }

    async function flushDebugBuffer() {
      if (!debugState.enabled) return
      if (debugState.flushing) {
        debugState.flushAgain = true
        while (debugState.flushing) {
          await new Promise((resolve) => window.setTimeout(resolve, 10))
        }
        if (debugState.enabled && debugState.buffer.length > 0) return flushDebugBuffer()
        return
      }
      while (debugState.enabled && debugState.buffer.length > 0) {
        debugState.flushing = true
        debugState.flushAgain = false
        const batch = debugState.buffer.slice(0, 200)
        let sent = false
        try {
          const data = await debugHostAction('log', { entries: batch })
          if (data?.ok === true && data?.enabled === true && Number(data.accepted) > 0) {
            sent = true
            const accepted = new Set(batch.slice(0, Number(data.accepted)))
            debugState.buffer = debugState.buffer.filter((entry) => !accepted.has(entry))
            persistDebugBuffer()
          }
        } catch { /* retried below */ } finally {
          debugState.flushing = false
        }
        if (!sent || debugState.buffer.length === 0) break
      }
      if (debugState.enabled && debugState.buffer.length > 0 && debugState.flushTimer === undefined) {
        debugState.flushTimer = window.setTimeout(() => {
          debugState.flushTimer = undefined
          void flushDebugBuffer()
        }, 1000)
      }
    }

    function debugHeartbeat() {
      if (!debugState.enabled) return
      const now = debugNow()
      const lagMs = debugState.lastHeartbeatPerf === 0 ? 0 : Math.max(0, now - debugState.lastHeartbeatPerf - DEBUG_HEARTBEAT_MS)
      debugState.lastHeartbeatPerf = now
      let memory
      try {
        const value = performance.memory
        if (value && typeof value.usedJSHeapSize === 'number') {
          memory = {
            usedMb: debugRound(value.usedJSHeapSize / 1048576),
            totalMb: debugRound(value.totalJSHeapSize / 1048576),
            limitMb: debugRound(value.jsHeapSizeLimit / 1048576),
          }
        }
      } catch { /* Chromium-only, optional */ }
      let dom
      try {
        dom = {
          elements: document.getElementsByTagName('*').length,
          panels: document.querySelectorAll('[data-bpnd-ide="panel"]').length,
          terminals: document.querySelectorAll('.bpnd-term-host').length,
          editors: document.querySelectorAll('.cm-editor').length,
          resources: performance.getEntriesByType?.('resource')?.length,
        }
      } catch { /* optional */ }
      clientDebugLog('client.heartbeat', {
        visibility: document.visibilityState,
        lagMs: debugRound(lagMs),
        memory,
        dom,
        bufferedEvents: debugState.buffer.length,
        droppedEvents: debugState.dropped,
        hostFile: debugState.hostFile,
      }, lagMs >= 1000 ? 'warn' : 'debug')
    }

    function installDebugListeners() {
      if (typeof window === 'undefined' || debugState.listeners !== undefined) return
      const listeners = {}
      listeners.error = (event) => {
        clientDebugLog('window.error', {
          message: event.message,
          file: typeof event.filename === 'string' ? event.filename.split(/[\\/]/u).pop() : undefined,
          line: event.lineno,
          column: event.colno,
          error: event.error,
        }, 'error', true)
      }
      listeners.rejection = (event) => {
        clientDebugLog('window.unhandledrejection', { reason: event.reason }, 'error', true)
      }
      listeners.visibility = () => {
        clientDebugLog('client.visibility', { state: document.visibilityState }, 'info', true)
      }
      listeners.pagehide = () => {
        clientDebugLog('client.pagehide', { visibility: document.visibilityState }, 'info', true)
      }
      listeners.beforeunload = () => {
        clientDebugLog('client.beforeunload', { visibility: document.visibilityState }, 'info', true)
      }
      window.addEventListener('error', listeners.error)
      window.addEventListener('unhandledrejection', listeners.rejection)
      document.addEventListener('visibilitychange', listeners.visibility)
      window.addEventListener('pagehide', listeners.pagehide)
      window.addEventListener('beforeunload', listeners.beforeunload)
      if (typeof PerformanceObserver === 'function') {
        try {
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              clientDebugLog('ui.longtask', {
                durationMs: debugRound(entry.duration),
                startMs: debugRound(entry.startTime),
                name: entry.name,
              }, 'warn')
            }
          })
          try { observer.observe({ entryTypes: ['longtask'] }) } catch { observer.observe({ type: 'longtask' }) }
          debugState.longTaskObserver = observer
        } catch { /* unsupported */ }
      }
      debugState.listeners = listeners
    }

    function uninstallDebugListeners() {
      const listeners = debugState.listeners
      if (listeners !== undefined) {
        window.removeEventListener('error', listeners.error)
        window.removeEventListener('unhandledrejection', listeners.rejection)
        document.removeEventListener('visibilitychange', listeners.visibility)
        window.removeEventListener('pagehide', listeners.pagehide)
        window.removeEventListener('beforeunload', listeners.beforeunload)
      }
      debugState.listeners = undefined
      try { debugState.longTaskObserver?.disconnect() } catch { /* already gone */ }
      debugState.longTaskObserver = undefined
    }

    async function startDebugClient() {
      if (debugState.enabled || debugState.starting) return
      debugState.starting = true
      try {
        const previous = readPersistedDebugBuffer()
        debugState.enabled = true
        debugState.boot = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().slice(0, 8)
          : Math.random().toString(36).slice(2, 10)
        debugState.seq = 0
        debugState.dropped = 0
        debugState.buffer = previous.slice(-DEBUG_MAX_BUFFER)
        debugState.lastHeartbeatPerf = debugNow()
        debugState.lastHeartbeatAt = Date.now()
        installDebugListeners()
        const status = await debugHostAction('enable')
        debugState.hostFile = typeof status?.file === 'string' ? status.file : ''
        clientDebugLog('client.debug.start', {
          recovered: previous.length,
          hostEnabled: status?.enabled === true,
          hostFile: debugState.hostFile,
          origin: location.origin,
          path: location.pathname,
          userAgent: navigator.userAgent,
          visibility: document.visibilityState,
          deviceMemoryGb: navigator.deviceMemory,
          hardwareConcurrency: navigator.hardwareConcurrency,
        }, 'info', true)
        debugState.heartbeatTimer = window.setInterval(debugHeartbeat, DEBUG_HEARTBEAT_MS)
        if (status?.enabled !== true) {
          debugState.retryTimer = window.setInterval(() => {
            if (!debugState.enabled) return
            void debugHostAction('enable').then((next) => {
              if (next?.enabled === true) {
                debugState.hostFile = typeof next.file === 'string' ? next.file : debugState.hostFile
                if (debugState.retryTimer !== undefined) window.clearInterval(debugState.retryTimer)
                debugState.retryTimer = undefined
                void flushDebugBuffer()
              }
            })
          }, 2000)
        }
        void flushDebugBuffer()
      } catch {
        debugState.enabled = false
        uninstallDebugListeners()
      } finally {
        debugState.starting = false
      }
    }

    async function stopDebugClient() {
      if (!debugState.enabled) return
      clientDebugLog('client.debug.stop', { reason: 'setting-disabled' }, 'info', false)
      if (debugState.persistTimer !== undefined) window.clearTimeout(debugState.persistTimer)
      if (debugState.flushTimer !== undefined) window.clearTimeout(debugState.flushTimer)
      debugState.persistTimer = undefined
      debugState.flushTimer = undefined
      persistDebugBuffer()
      try { await flushDebugBuffer() } catch { /* best effort */ }
      try { await debugHostAction('disable') } catch { /* host may be shutting down */ }
      debugState.enabled = false
      if (debugState.heartbeatTimer !== undefined) window.clearInterval(debugState.heartbeatTimer)
      if (debugState.retryTimer !== undefined) window.clearInterval(debugState.retryTimer)
      debugState.heartbeatTimer = undefined
      debugState.retryTimer = undefined
      uninstallDebugListeners()
      persistDebugBuffer()
      debugState.hostFile = ''
    }

    function syncDebugClientSetting() {
      if (settingsValues.debug === true) {
        if (!debugState.enabled) void startDebugClient()
      } else if (debugState.enabled) {
        void stopDebugClient()
      }
    }

    /** Read a saved area tree, remapping its area ids to normalized ones. */
    function readSplitNode(node, remap, depth) {
      if (node === null || typeof node !== 'object' || depth > 8) return null
      if (node.type === 'leaf') {
        return typeof node.groupId === 'string' && remap.has(node.groupId)
          ? { type: 'leaf', groupId: remap.get(node.groupId) }
          : null
      }
      if (node.type !== 'split' || (node.direction !== 'row' && node.direction !== 'column')) return null
      if (!Array.isArray(node.children) || node.children.length < 2) return null
      const children = node.children.map((child) => readSplitNode(child, remap, depth + 1))
      if (children.some((child) => child === null)) return null
      const sizes = Array.isArray(node.sizes) && node.sizes.length === children.length
        && node.sizes.every((size) => Number.isFinite(size) && size > 0)
        ? node.sizes.map(Number)
        : children.map(() => 1)
      return { type: 'split', direction: node.direction, children, sizes }
    }

    function splitLeaves(node) {
      return node.type === 'leaf' ? [node.groupId] : node.children.flatMap(splitLeaves)
    }

    function fallbackAreaLayout(groups) {
      if (groups.length === 1) return { type: 'leaf', groupId: groups[0].id }
      return {
        type: 'split',
        direction: 'row',
        children: groups.map((group) => ({ type: 'leaf', groupId: group.id })),
        sizes: groups.map(() => 1),
      }
    }

    /** Keep a saved tree only when it covers every normalized area exactly once. */
    function normalizeAreaLayout(raw, remap, groups) {
      let layout = readSplitNode(raw, remap, 0)
      if (layout !== null) {
        const leaves = splitLeaves(layout)
        const all = groups.map((group) => group.id)
        if (leaves.length !== all.length || new Set(leaves).size !== leaves.length
          || !all.every((id) => leaves.includes(id))) layout = null
      }
      return layout === null ? fallbackAreaLayout(groups) : layout
    }

    function savedAreaGroupIds(raw, limit) {
      const ids = []
      if (raw !== null && typeof raw === 'object' && Array.isArray(raw.groups)) {
        for (const item of raw.groups) {
          if (item === null || typeof item !== 'object') continue
          if (typeof item.id !== 'string' || item.id === '') continue
          if (ids.includes(item.id)) continue
          ids.push(item.id)
          if (ids.length >= limit) break
        }
      }
      return ids
    }

    /** Terminal tabs with their areas, active tabs and host terminal ids. */
    function normalizeTerminalState(raw) {
      const saved = []
      if (raw !== null && typeof raw === 'object' && Array.isArray(raw.items)) {
        for (const item of raw.items) {
          if (item === null || typeof item !== 'object') continue
          if (typeof item.key !== 'string' || typeof item.connectionId !== 'string') continue
          if (saved.some((known) => known.key === item.key)) continue
          saved.push({
            key: item.key,
            connectionId: item.connectionId,
            title: typeof item.title === 'string' && item.title !== '' ? item.title : item.connectionId,
            ...(typeof item.terminalId === 'string' && item.terminalId !== '' ? { terminalId: item.terminalId } : null),
            rawGroup: typeof item.group === 'string' ? item.group : '',
          })
        }
      }
      const savedGroups = savedAreaGroupIds(raw, 9)
      const rawIds = savedGroups.length > 0 ? savedGroups : ['tg0']
      const assigned = saved.map((item) => ({
        ...item,
        rawGroup: rawIds.includes(item.rawGroup) ? item.rawGroup : rawIds[0],
      }))
      let used = rawIds.filter((id) => assigned.some((item) => item.rawGroup === id))
      if (used.length === 0) used = [rawIds[0]]
      const remap = new Map(used.map((id, index) => [id, `tg${index}`]))
      const inverse = new Map(used.map((id, index) => [`tg${index}`, id]))
      const groups = used.map((id, index) => ({ id: `tg${index}` }))
      const items = assigned.map((item) => ({
        key: item.key,
        connectionId: item.connectionId,
        title: item.title,
        ...(item.terminalId !== undefined ? { terminalId: item.terminalId } : null),
        group: remap.get(item.rawGroup),
      }))
      const layout = normalizeAreaLayout(raw?.layout, remap, groups)
      const savedActive = raw?.groupActive !== null && typeof raw?.groupActive === 'object' ? raw.groupActive : {}
      const groupActive = {}
      for (const group of groups) {
        const original = inverse.get(group.id)
        const groupItems = items.filter((item) => item.group === group.id)
        let wanted = original === undefined ? undefined : savedActive[original]
        if (typeof wanted !== 'string' && groups.length === 1 && typeof raw?.active === 'string') {
          wanted = raw.active
        }
        groupActive[group.id] = typeof wanted === 'string' && groupItems.some((item) => item.key === wanted)
          ? wanted
          : (groupItems.at(-1)?.key ?? '')
      }
      const rawActiveGroup = typeof raw?.activeGroupId === 'string' && remap.has(raw.activeGroupId)
        ? remap.get(raw.activeGroupId)
        : ''
      const activeGroupId = rawActiveGroup !== '' && groups.some((group) => group.id === rawActiveGroup)
        ? rawActiveGroup
        : groups[0].id
      return { items, groups, layout, groupActive, activeGroupId }
    }

    /** Split areas of the Agent commands pane. Connections are assigned to one area. */
    function normalizeAgentView(raw) {
      const savedGroups = savedAreaGroupIds(raw, 9)
      const rawIds = savedGroups.length > 0 ? savedGroups : ['ag0']
      const remap = new Map(rawIds.map((id, index) => [id, `ag${index}`]))
      const inverse = new Map(rawIds.map((id, index) => [`ag${index}`, id]))
      const groups = rawIds.map((id, index) => ({ id: `ag${index}` }))
      const layout = normalizeAreaLayout(raw?.layout, remap, groups)
      const assignment = {}
      if (raw !== null && typeof raw === 'object' && raw.assignment !== null
        && typeof raw.assignment === 'object' && !Array.isArray(raw.assignment)) {
        for (const [connectionId, areaId] of Object.entries(raw.assignment)) {
          if (typeof connectionId !== 'string' || connectionId === '') continue
          if (typeof areaId !== 'string' || !remap.has(areaId)) continue
          assignment[connectionId] = remap.get(areaId)
        }
      }
      const savedActive = raw !== null && typeof raw === 'object' && raw.groupActive !== null
        && typeof raw.groupActive === 'object' && !Array.isArray(raw.groupActive) ? raw.groupActive : {}
      const groupActive = {}
      for (const group of groups) {
        const original = inverse.get(group.id)
        const value = original === undefined ? undefined : savedActive[original]
        if (typeof value === 'string' && value !== '') groupActive[group.id] = value
      }
      const rawActive = typeof raw?.activeGroupId === 'string' && remap.has(raw.activeGroupId)
        ? remap.get(raw.activeGroupId)
        : ''
      const activeGroupId = rawActive !== '' && groups.some((group) => group.id === rawActive)
        ? rawActive
        : groups[0].id
      return { groups, layout, groupActive, activeGroupId, assignment }
    }

    /**
     * Keep every connection in exactly one area. New sessions go to the active
     * area, and an area that loses its last connection closes while other
     * connections remain. An empty log keeps the saved layout so a session
     * switch or a poll does not destroy it.
     */
    function reconcileAgentView(view, sessionIds, preferredId) {
      const ids = Array.isArray(sessionIds)
        ? sessionIds.filter((id) => typeof id === 'string' && id !== '')
        : []
      if (ids.length === 0) return view
      const idSet = new Set(ids)
      const groupIds = new Set(view.groups.map((group) => group.id))
      let changed = false
      let assignment = view.assignment
      const writeAssignment = (connectionId, groupId) => {
        if (assignment[connectionId] === groupId) return
        if (assignment === view.assignment) assignment = { ...assignment }
        if (groupId === undefined) delete assignment[connectionId]
        else assignment[connectionId] = groupId
        changed = true
      }
      for (const [connectionId, areaId] of Object.entries(view.assignment)) {
        if (!idSet.has(connectionId) || !groupIds.has(areaId)) writeAssignment(connectionId, undefined)
      }
      let activeGroupId = view.activeGroupId
      if (!groupIds.has(activeGroupId)) {
        activeGroupId = view.groups[0]?.id ?? 'ag0'
        changed = true
      }
      for (const id of ids) {
        if (typeof assignment[id] !== 'string' || !groupIds.has(assignment[id])) {
          writeAssignment(id, activeGroupId)
        }
      }
      let groups = view.groups
      let layout = view.layout
      const occupied = groups.filter((group) => ids.some((id) => assignment[id] === group.id))
      if (occupied.length !== groups.length && occupied.length > 0) {
        const keep = new Set(occupied.map((group) => group.id))
        let nextLayout = layout
        for (const group of groups) {
          if (!keep.has(group.id)) nextLayout = removeGroupFromLayout(nextLayout, group.id)
        }
        layout = nextLayout === null ? { type: 'leaf', groupId: occupied[0].id } : nextLayout
        groups = occupied
        changed = true
      }
      let groupActive = view.groupActive
      let activeTouched = false
      for (const group of groups) {
        const assigned = ids.filter((id) => assignment[id] === group.id)
        const wanted = typeof groupActive[group.id] === 'string' ? groupActive[group.id] : ''
        if (assigned.includes(wanted)) continue
        const fallback = group.id === activeGroupId && typeof preferredId === 'string'
          && assigned.includes(preferredId)
          ? preferredId
          : (assigned[0] ?? '')
        if (groupActive === view.groupActive) groupActive = { ...groupActive }
        groupActive[group.id] = fallback
        activeTouched = true
        changed = true
      }
      const activeKeys = Object.keys(groupActive)
      if (activeTouched || activeKeys.some((id) => !groups.some((group) => group.id === id))) {
        if (groupActive === view.groupActive) groupActive = { ...groupActive }
        for (const key of Object.keys(groupActive)) {
          if (!groups.some((group) => group.id === key)) delete groupActive[key]
        }
      }
      if (!changed) return view
      return { groups, layout, groupActive, activeGroupId, assignment }
    }

    const workspaceDocCaches = new Map()

    /** IDE state is owned by the workspace, not by the DSH chat session. */
    function workspaceStorageKey(sessionId) {
      const cwd = sessionsService?.list?.getSnapshot?.()?.byId?.[sessionId]?.cwd
      if (typeof cwd === 'string' && cwd !== '') {
        const normalized = cwd.replace(/\\/gu, '/').replace(/\/+$/u, '')
        return `ws:${/^[A-Za-z]:\//u.test(normalized) ? normalized.toLowerCase() : normalized}`
      }
      return `session:${sessionId ?? ''}`
    }

    function workspaceDocCache(sessionId) {
      const key = workspaceStorageKey(sessionId)
      let cache = workspaceDocCaches.get(key)
      if (cache === undefined) {
        cache = new Map()
        workspaceDocCaches.set(key, cache)
      }
      return cache
    }

    function loadTerminalState(sessionId) {
      return normalizeTerminalState(readStoreSlot(`bpnd-ide.terminals.v1:${workspaceStorageKey(sessionId)}`))
    }

    /** Expanded remote folders and the chosen root of one bound session. */
    function normalizeSshTreeState(raw) {
      return {
        rootPath: typeof raw?.rootPath === 'string' ? raw.rootPath : '',
        expanded: Array.isArray(raw?.expanded)
          ? raw.expanded.filter((path) => typeof path === 'string')
          : [],
      }
    }

    function loadSshTreeState(sessionId, connectionId) {
      return normalizeSshTreeState(readStoreSlot(`bpnd-ide.sshTree.v1:${workspaceStorageKey(sessionId)}:${connectionId}`))
    }

    /** Expanded folders of the local workspace tree. */
    function loadLocalTreeState(sessionId) {
      const raw = readStoreSlot(`bpnd-ide.tree.v1:${workspaceStorageKey(sessionId)}`)
      return Array.isArray(raw?.expanded)
        ? raw.expanded.filter((path) => typeof path === 'string' && path !== '' && !path.startsWith('/') && !path.split('/').includes('..'))
        : []
    }

    /** Open documents, split areas and active tabs of one session. */
    function normalizeEditorState(raw) {
      const empty = {
        groups: [{ id: 'g0' }],
        docs: [],
        layout: { type: 'leaf', groupId: 'g0' },
        groupActive: {},
        activeGroupId: 'g0',
      }
      if (raw === null || typeof raw !== 'object') return empty
      const savedGroups = []
      if (Array.isArray(raw.groups)) {
        for (const item of raw.groups) {
          if (item === null || typeof item !== 'object') continue
          if (typeof item.id !== 'string' || item.id === '') continue
          if (savedGroups.includes(item.id)) continue
          savedGroups.push(item.id)
          if (savedGroups.length >= 9) break
        }
      }
      const docs = []
      const seen = new Set()
      if (Array.isArray(raw.docs)) {
        for (const doc of raw.docs) {
          if (doc === null || typeof doc !== 'object') continue
          if (typeof doc.path !== 'string' || doc.path === '') continue
          if (!savedGroups.includes(doc.group)) continue
          const key = `${doc.path}\u0000${doc.group}`
          if (seen.has(key)) continue
          if (docs.length >= 60) break
          seen.add(key)
          docs.push({ path: doc.path, group: doc.group })
        }
      }
      const used = savedGroups.filter((id) => docs.some((doc) => doc.group === id))
      if (used.length === 0) return empty
      const remap = new Map(used.map((id, index) => [id, `g${index}`]))
      const inverse = new Map(used.map((id, index) => [`g${index}`, id]))
      const groups = used.map((id, index) => ({ id: `g${index}` }))
      const nextDocs = docs.map((doc, index) => ({
        id: `d${index + 1}`,
        path: doc.path,
        dirty: false,
        group: remap.get(doc.group),
      }))
      const readNode = (node, depth) => {
        if (node === null || typeof node !== 'object' || depth > 8) return null
        if (node.type === 'leaf') {
          return typeof node.groupId === 'string' && remap.has(node.groupId)
            ? { type: 'leaf', groupId: remap.get(node.groupId) }
            : null
        }
        if (node.type !== 'split' || (node.direction !== 'row' && node.direction !== 'column')) return null
        if (!Array.isArray(node.children) || node.children.length < 2) return null
        const children = node.children.map((child) => readNode(child, depth + 1))
        if (children.some((child) => child === null)) return null
        const sizes = Array.isArray(node.sizes) && node.sizes.length === children.length
          && node.sizes.every((size) => Number.isFinite(size) && size > 0)
          ? node.sizes.map(Number)
          : children.map(() => 1)
        return { type: 'split', direction: node.direction, children, sizes }
      }
      const leavesOf = (node) => (node.type === 'leaf' ? [node.groupId] : node.children.flatMap(leavesOf))
      let layout = readNode(raw.layout, 0)
      if (layout !== null) {
        const leaves = leavesOf(layout)
        const all = groups.map((group) => group.id)
        if (leaves.length !== all.length || new Set(leaves).size !== leaves.length
          || !all.every((id) => leaves.includes(id))) layout = null
      }
      if (layout === null) {
        layout = groups.length === 1
          ? { type: 'leaf', groupId: groups[0].id }
          : {
            type: 'split',
            direction: 'row',
            children: groups.map((group) => ({ type: 'leaf', groupId: group.id })),
            sizes: groups.map(() => 1),
          }
      }
      const savedActive = raw.groupActive !== null && typeof raw.groupActive === 'object' ? raw.groupActive : {}
      const groupActive = {}
      for (const group of groups) {
        const original = inverse.get(group.id)
        const wanted = original === undefined ? undefined : savedActive[original]
        const groupDocs = nextDocs.filter((doc) => doc.group === group.id)
        groupActive[group.id] = typeof wanted === 'string' && groupDocs.some((doc) => doc.path === wanted)
          ? wanted
          : (groupDocs[0]?.path ?? '')
      }
      const wantedActive = typeof raw.activeGroupId === 'string' && remap.has(raw.activeGroupId)
        ? remap.get(raw.activeGroupId)
        : groups[0].id
      return { groups, docs: nextDocs, layout, groupActive, activeGroupId: wantedActive }
    }

    let settingsForm
    let settingsValues = readLocalSettings()
    const settingsListeners = new Map()
    let pendingSettingsWrites = 0
    let settingsMigrationDone = false
    let settingsSchemaMigrationStarted = false

    function notifySetting(key) {
      const listeners = settingsListeners.get(key)
      if (listeners !== undefined) {
        for (const listener of listeners) listener()
      }
      if (key === 'debug') syncDebugClientSetting()
    }

    function writeLocalSettings() {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settingsValues))
        localStorage.setItem(ZOOM_KEY, String(settingsValues.zoom))
      } catch { /* ignore quota */ }
    }

    /** Change one user setting: update the UI at once, then persist it. */
    function settingsSet(key, value) {
      if (settingsValues[key] === value) return
      settingsValues = { ...settingsValues, [key]: value }
      writeLocalSettings()
      notifySetting(key)
      if (settingsForm === undefined) return
      const snapshot = settingsForm.getSnapshot()
      if (snapshot.status !== 'ready' || !snapshot.writable) return
      pendingSettingsWrites += 1
      void settingsForm.set(key, value).then((accepted) => {
        if (!accepted) console.warn('[bpnd-ide] settings write refused:', key)
      }).catch((error) => {
        console.warn('[bpnd-ide] settings write failed:', key, error)
      }).finally(() => {
        pendingSettingsWrites -= 1
        adoptSettings()
      })
    }

    /**
     * Adopt the Host section once its writes settle. The first ready snapshot
     * also migrates local values that the user has not saved to the Host yet.
     */
    function adoptSettings() {
      if (settingsForm === undefined || pendingSettingsWrites > 0) return
      const snapshot = settingsForm.getSnapshot()
      if (snapshot.status !== 'ready' || snapshot.value === undefined) return
      // Only values the user saved on the Host are authoritative. A key the user
      // never set reads back as the schema default (now `vscode` for the icon
      // theme), and adopting it would silently undo the local choice.
      const saved = snapshot.user !== null && typeof snapshot.user === 'object' ? snapshot.user : {}
      if (!settingsMigrationDone && snapshot.writable) {
        settingsMigrationDone = true
        const user = saved
        const ops = []
        if (!('zoom' in user) && settingsValues.zoom !== SETTINGS_DEFAULTS.zoom) {
          ops.push({ op: 'set', path: ['zoom'], value: settingsValues.zoom })
        }
        if (!('showHidden' in user) && settingsValues.showHidden !== SETTINGS_DEFAULTS.showHidden) {
          ops.push({ op: 'set', path: ['showHidden'], value: settingsValues.showHidden })
        }
        if (!('treeZoom' in user) && settingsValues.treeZoom !== SETTINGS_DEFAULTS.treeZoom) {
          ops.push({ op: 'set', path: ['treeZoom'], value: settingsValues.treeZoom })
        }
        if (!('contentZoom' in user) && settingsValues.contentZoom !== SETTINGS_DEFAULTS.contentZoom) {
          ops.push({ op: 'set', path: ['contentZoom'], value: settingsValues.contentZoom })
        }
        if (!('terminalContentZoom' in user) && settingsValues.terminalContentZoom !== SETTINGS_DEFAULTS.terminalContentZoom) {
          ops.push({ op: 'set', path: ['terminalContentZoom'], value: settingsValues.terminalContentZoom })
        }
        if (!('agentContentZoom' in user) && settingsValues.agentContentZoom !== SETTINGS_DEFAULTS.agentContentZoom) {
          ops.push({ op: 'set', path: ['agentContentZoom'], value: settingsValues.agentContentZoom })
        }
        if (!('menuZoom' in user) && settingsValues.menuZoom !== SETTINGS_DEFAULTS.menuZoom) {
          ops.push({ op: 'set', path: ['menuZoom'], value: settingsValues.menuZoom })
        }
        if (!('iconTheme' in user) && settingsValues.iconTheme !== SETTINGS_DEFAULTS.iconTheme) {
          ops.push({ op: 'set', path: ['iconTheme'], value: settingsValues.iconTheme })
        }
        if (!('debug' in user) && settingsValues.debug !== SETTINGS_DEFAULTS.debug) {
          ops.push({ op: 'set', path: ['debug'], value: settingsValues.debug })
        }
        if (ops.length > 0 && snapshot.writable) {
          pendingSettingsWrites += 1
          void settingsForm.mutate(ops).catch((error) => {
            console.warn('[bpnd-ide] settings migration failed:', error)
          }).finally(() => {
            pendingSettingsWrites -= 1
            adoptSettings()
          })
          return
        }
      }
      // Schema migrations run once per session, after the local values have been
      // pushed to the Host. A user who skipped several releases is migrated in
      // one pass; a config written by a newer release is left alone.
      const storedSchemaVersion = Number.isInteger(saved.schemaVersion) ? saved.schemaVersion : 0
      if (!settingsSchemaMigrationStarted && snapshot.writable && storedSchemaVersion < SETTINGS_SCHEMA_VERSION) {
        settingsSchemaMigrationStarted = true
        const migrated = migrateSettings(saved)
        const ops = migrationOps(saved, migrated.config)
        if (ops.length > 0) {
          pendingSettingsWrites += 1
          void settingsForm.mutate(ops).catch((error) => {
            console.warn('[bpnd-ide] settings schema migration failed:', error)
          }).finally(() => {
            pendingSettingsWrites -= 1
            adoptSettings()
          })
          return
        }
      }

      let changed = false
      const next = { ...settingsValues }
      for (const key of SETTINGS_KEYS) {
        if (!(key in saved)) continue
        const raw = snapshot.value[key]
        const value = key === 'iconTheme' && typeof raw === 'string' ? normalizeIconTheme(raw) : raw
        if (value !== undefined && next[key] !== value) {
          next[key] = value
          changed = true
        }
      }
      if (!changed) return
      settingsValues = next
      writeLocalSettings()
      for (const key of SETTINGS_KEYS) notifySetting(key)
    }

    /** Bind the Host config form; absent services leave the local mirror in charge. */
    function initSettings(scope) {
      try {
        settingsForm = scope.configForms.get(SETTINGS_ENTRY)
      } catch (error) {
        console.warn('[bpnd-ide] settings form unavailable; using browser storage', error)
        settingsForm = undefined
        return
      }
      adoptSettings()
      scope.effect(() => settingsForm.subscribe(adoptSettings), 'bpnd-ide: settings adoption')
    }

    /** Subscribe one component to a setting; the store is shared by all panels. */
    function useSettingsValue(key) {
      const [value, setValue] = useState(settingsValues[key])
      useEffect(() => {
        const listener = () => setValue(settingsValues[key])
        let listeners = settingsListeners.get(key)
        if (listeners === undefined) {
          listeners = new Set()
          settingsListeners.set(key, listeners)
        }
        listeners.add(listener)
        setValue(settingsValues[key])
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) settingsListeners.delete(key)
        }
      }, [key])
      return value
    }

    /**
     * Every confirmation/input dialog belongs to the whole plugin, not to the
     * pane or tree section that opened it. Render it above the page in a fixed
     * layer so narrow sidebars and chat-docked panes cannot clip it.
     *
     * A click outside the dialog is not a dismissal gesture: a drag-selection
     * started in a field and released over the backdrop must not close the
     * dialog. Dismiss only with Escape or an explicit dialog button.
     */
    function DialogLayer({ children }) {
      const zoom = useSettingsValue('zoom')
      const menuZoom = useSettingsValue('menuZoom')
      const backdrop = h('div', {
        className: 'bpnd-dialog-backdrop',
      }, children)
      if (typeof document === 'undefined') return backdrop
      return createPortal(h('div', {
        className: 'bpnd-panel bpnd-dialog-layer',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 10010,
          height: 'auto',
          minHeight: 0,
          width: 'auto',
          fontSize: `${BASE_PX * zoom * BASE_SCALE}px`,
          '--bpnd-menu-zoom': `${menuZoom}em`,
        },
      }, backdrop), document.body)
    }

    /** Tree column width in the split view: px, persisted, clamped. */
    const TREE_WIDTH_KEY = 'bpnd-ide.tree-width.v1'
    const TREE_MIN = 200
    const TREE_MAX = 560

    function readTreeWidth() {
      try {
        const value = Number(localStorage.getItem(TREE_WIDTH_KEY))
        return Number.isFinite(value) && value >= TREE_MIN && value <= TREE_MAX ? Math.round(value) : 240
      } catch {
        return 240
      }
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

    /** Basename of a workspace path. */
    function nameOf(path) {
      return String(path).split(/[\\/]/u).at(-1) ?? path
    }

    /** Normalize a native absolute path for client-side comparisons. */
    function attachedPathKey(path) {
      const value = String(path).replace(/\\/gu, '/').replace(/\/+$/u, '')
      return /^[A-Za-z]:/u.test(value) ? value.toLowerCase() : value
    }

    /** Relative `/`-joined path below one attached root, or null when outside it. */
    function attachedRelativeToRoot(path, rootPath) {
      const value = String(path).replace(/\\/gu, '/').replace(/\/+$/u, '')
      const base = String(rootPath).replace(/\\/gu, '/').replace(/\/+$/u, '')
      const key = attachedPathKey(value)
      const baseKey = attachedPathKey(base)
      if (key === baseKey) return ''
      if (!key.startsWith(`${baseKey}/`)) return null
      return value.slice(base.length + 1)
    }

    let attachedRootsSnapshot = []
    const attachedRootsListeners = new Set()

    function publishAttachedRoots(roots) {
      attachedRootsSnapshot = roots.map((root) => ({
        id: root.id,
        alias: root.alias,
        path: root.path,
        writable: root.writable === true,
      }))
      for (const listener of attachedRootsListeners) {
        try { listener() } catch (error) { console.warn('[bpnd-ide] attached roots listener failed', error) }
      }
    }

    function subscribeAttachedRoots(listener) {
      attachedRootsListeners.add(listener)
      return () => { attachedRootsListeners.delete(listener) }
    }

    function useAttachedRoots() {
      return useSyncExternalStore(subscribeAttachedRoots, () => attachedRootsSnapshot)
    }

    function attachedRootForPath(path) {
      let found
      for (const root of attachedRootsSnapshot) {
        const relative = attachedRelativeToRoot(path, root.path)
        if (relative === null) continue
        if (found === undefined || root.path.length > found.root.path.length) {
          found = { root, relative }
        }
      }
      return found
    }

    /** Absolute native path for one alias-relative attached reference. */
    function attachedAbsolutePath(root, relative) {
      const base = String(root.path).replace(/[\\/]+$/u, '')
      const windows = String(root.path).includes('\\')
        || /^[A-Za-z]:(?:[\\/]|$)/u.test(String(root.path))
      const separator = windows ? '\\' : '/'
      const parts = String(relative ?? '').split(/[\\/]+/u).filter((part) => part !== '')
      if (parts.length === 0) return String(root.path)
      return `${base}${separator}${parts.join(separator)}`
    }

    /** `ext/<alias>/<relative>` token path for one absolute attached path. */
    function attachedReferencePath(path, folder) {
      const found = attachedRootForPath(path)
      if (found === undefined) return null
      const relative = found.relative.replace(/\\/gu, '/')
      const tokenPath = relative === ''
        ? `ext/${found.root.alias}`
        : `ext/${found.root.alias}/${relative}`
      return folder ? `${tokenPath}/` : tokenPath
    }

    /** Full `@...` chat token of one attached path. */
    function attachedReferenceToken(path, folder) {
      const tokenPath = attachedReferencePath(path, folder)
      return tokenPath === null ? null : referenceToken(tokenPath, false)
    }

    /** Resolve `ext/<alias>/...` (without the leading `@`) to an absolute path. */
    function attachedPathFromToken(tokenPath) {
      const match = /^ext\/([a-z0-9][a-z0-9_-]*)(?:\/([\s\S]*))?$/u.exec(String(tokenPath))
      if (match === null) return null
      const root = attachedRootsSnapshot.find((entry) => entry.alias === match[1])
      if (root === undefined) return null
      const relative = String(match[2] ?? '').replace(/\/+$/u, '')
      return { path: attachedAbsolutePath(root, relative), root, relative }
    }

    /** Folder name of an absolute workspace root, either separator. */
    function workspaceNameOf(path) {
      const parts = path.split(/[\\/]/u).filter((part) => part !== '')
      return parts.at(-1) ?? ''
    }

    /** Image formats the panel previews; everything else opens as text. */
    const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'])

    /** Markdown files open in preview first and can switch to source. */
    const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown'])

    /** HTML files open as source first and can switch to the browser view. */
    const HTML_EXTENSIONS = new Set(['html', 'htm'])

    /** Files rendered by pdf.js instead of the text editor. */
    const PDF_EXTENSIONS = new Set(['pdf'])

    /** Delimited text shown as a table next to its source. */
    const CSV_EXTENSIONS = new Set(['csv'])

    /** Largest image the panel loads, read in bounded byte windows. */
    const IMAGE_LIMIT = 50 * 1024 * 1024

    /** One read window for files and images; the workspace-files page cap is 2 MiB by default. */
    const PAGE_CHUNK = 1024 * 1024

    /** MIME type by image extension. */
    const IMAGE_MIME = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      bmp: 'image/bmp',
      ico: 'image/x-icon',
      svg: 'image/svg+xml',
    }

    /** How one opened file is presented: text, markdown preview, html, image. */
    function viewKindOf(path) {
      const extension = extensionOf(path)
      if (IMAGE_EXTENSIONS.has(extension)) return 'image'
      if (PDF_EXTENSIONS.has(extension)) return 'pdf'
      if (MARKDOWN_EXTENSIONS.has(extension)) return 'markdown'
      if (HTML_EXTENSIONS.has(extension)) return 'html'
      return 'text'
    }

    let markdownHookReady = false

    /** Render Markdown to sanitized HTML; scripts and event handlers are removed. */
    function renderMarkdown(text) {
      if (!markdownHookReady) {
        markdownHookReady = true
        DOMPurify.addHook('afterSanitizeAttributes', (node) => {
          if (node.tagName === 'A') {
            node.setAttribute('target', '_blank')
            node.setAttribute('rel', 'noopener noreferrer')
          }
        })
      }
      return DOMPurify.sanitize(marked.parse(text), { USE_PROFILES: { html: true } })
    }

    /**
     * Read image or PDF bytes in bounded windows. Local files go through the
     * workspace service, remote `ssh://` files through the SSH bridge; both
     * are read in PAGE_CHUNK slices so a big file never arrives as one body.
     */
    async function readImageBytes(remote, sessionId, path, signal) {
      const ssh = parseSshPath(path)
      const readBytes = remote?.workspaceFiles?.readBytes
      if (ssh === null && typeof readBytes !== 'function') return { error: 'unavailable' }
      const parts = []
      let offset = 0
      let size
      try {
        for (let page = 0; page < 64; page += 1) {
          let data
          let eof
          let pageSize
          if (ssh !== null) {
            if (signal?.aborted) return { error: 'request-failed' }
            const result = await sshBridge('fs', {
              id: ssh.connectionId,
              sub: 'read',
              path: ssh.path,
              offset,
              length: PAGE_CHUNK,
            }, sessionId)
            if (!result?.ok) return { error: 'read-failed', code: result?.code }
            let value
            try { value = JSON.parse(result.text) } catch { return { error: 'read-failed' } }
            pageSize = value?.bytes
            eof = value?.eof === true
            data = new Uint8Array()
            if (value?.data) {
              try { data = Uint8Array.from(atob(value.data), (char) => char.charCodeAt(0)) } catch {
                return { error: 'read-failed' }
              }
            }
          } else {
            const result = await readBytes(
              sessionId,
              path,
              { range: { offset, length: PAGE_CHUNK } },
              signal,
            )
            if (!result || result.ok !== true) {
              return { error: 'read-failed', code: result?.error?.code }
            }
            const value = result.value
            if (value === undefined || value === null) return { error: 'read-failed' }
            pageSize = value.bytes
            eof = value.eof === true
            data = asBytes(value.data)
            if (data === undefined) return { error: 'read-failed' }
          }
          if (typeof pageSize === 'number') size = pageSize
          if (size !== undefined && size > IMAGE_LIMIT) return { tooLarge: true, size }
          parts.push(data)
          offset += data.length
          if (offset > IMAGE_LIMIT) return { tooLarge: true, size }
          if (eof || data.length === 0) break
        }
      } catch (cause) {
        return { error: String(cause?.message ?? cause) || 'read-failed' }
      }
      const total = parts.reduce((sum, part) => sum + part.length, 0)
      const merged = new Uint8Array(total)
      let at = 0
      for (const part of parts) {
        merged.set(part, at)
        at += part.length
      }
      return { bytes: merged, size: size ?? total }
    }

    /**
     * Binary read for a restored SSH preview: the tab may mount before the
     * session reconnects, so wait for the connection instead of failing once.
     */
    async function readImageBytesWhenConnected(remote, sessionId, path, signal) {
      let data = await readImageBytes(remote, sessionId, path, signal)
      if (parseSshPath(path) === null || data.code !== 'not-connected') return data
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (signal?.aborted) return data
        await new Promise((resolve) => setTimeout(resolve, 3000))
        if (signal?.aborted) return data
        data = await readImageBytes(remote, sessionId, path, signal)
        if (data.code !== 'not-connected') return data
      }
      return data
    }

    /** Filesystems are case-insensitive on Windows, so names compare lowercased. */
    function uniqueEntryName(base, entries) {
      const taken = new Set((entries ?? []).map((entry) => entry.name.toLowerCase()))
      if (!taken.has(base.toLowerCase())) return base
      for (let index = 2; index < 10000; index += 1) {
        const candidate = `${base} ${index}`
        if (!taken.has(candidate.toLowerCase())) return candidate
      }
      return base
    }

    /** RFC 4180-ish CSV: quoted fields, doubled quotes, CRLF, comma/semicolon/tab. */
    function parseCsv(text) {
      const sample = text.slice(0, 8192)
      const delimiter = sample.includes('\t')
        ? '\t'
        : (sample.includes(';') && !sample.includes(',') ? ';' : ',')
      const rows = []
      let row = []
      let field = ''
      let quoted = false
      for (let index = 0; index < text.length; index += 1) {
        const char = text[index]
        if (quoted) {
          if (char === '"') {
            if (text[index + 1] === '"') {
              field += '"'
              index += 1
            } else quoted = false
          } else field += char
          continue
        }
        if (char === '"') quoted = true
        else if (char === delimiter) { row.push(field); field = '' }
        else if (char === '\r') continue
        else if (char === '\n') { row.push(field); rows.push(row); row = []; field = '' }
        else field += char
      }
      if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
      return rows
    }

    /** Per-session composer actions, captured by the dock bridge below. */
    const composerActions = new Map()

    /** Per-session composer input state, used for whitespace around inserted references. */
    const composerStates = new Map()

    /**
     * Map a detect-coordinate composer offset (each chip is one U+FFFC) to
     * the clipboard-text coordinate used by InputState.draft.
     */
    function composerClipboardOffset(state, detect) {
      let shift = 0
      for (const occurrence of state.occurrences) {
        const start = occurrence.offset - shift
        if (detect <= start) break
        shift += occurrence.length - 1
      }
      return detect + shift
    }

    /** One chat reference token for a workspace path. */
    function referenceToken(path, isFolder) {
      const target = isFolder ? `${path}/` : path
      return /[\s"]/u.test(target) ? `@"${target}"` : `@${target}`
    }

    /** One structured composer reference for a workspace file or folder. */
    function referenceOf(item) {
      if (item.kind === 'connection') {
        const connectionId = String(item.connectionId)
        const token = sshConnectionToken(connectionId)
        const label = typeof item.title === 'string' && item.title !== ''
          ? item.title
          : sshConnectionLabelOf(connectionId)
        return {
          source: 'bpnd-ssh',
          ref: token,
          label,
          appearance: 'session',
          clipboardText: token,
        }
      }
      const folder = item.kind === 'folder'
      const attachedToken = attachedReferenceToken(item.path, folder)
      if (attachedToken !== null) {
        const name = nameOf(item.path)
        return {
          source: 'bpnd-ide',
          ref: attachedToken,
          label: folder ? `${name}/` : name,
          appearance: folder ? 'folder' : 'file',
          clipboardText: attachedToken,
        }
      }
      const token = referenceToken(item.path, folder)
      const name = nameOf(item.path)
      // An SSH reference travels as a resource address: DSH stores the chip's
      // `ref` as the message text, and only that form can be turned into a
      // clickable link by the chat. The panel's openReference handler parses it.
      const ssh = parseSshPath(item.path)
      const address = ssh === null ? null : sshAddressOf(ssh.connectionId, ssh.path)
      return {
        source: 'reference',
        ref: address ?? token,
        label: folder ? `${name}/` : name,
        appearance: folder ? 'folder' : 'file',
        clipboardText: address ?? token,
      }
    }

    /** 1-based column of one document position, counted in Unicode code points. */
    function codePointColumn(state, lineFrom, position) {
      let column = 1
      for (const _ of state.sliceDoc(lineFrom, position)) column += 1
      return column
    }

    /**
     * Reference token and readable label for the main editor selection.
     * Returns undefined for an empty or unusable selection.
     */
    function selectionReference(state, path) {
      const main = state.selection.main
      let from = main.from
      let to = main.to
      if (from > to) {
        const swap = from
        from = to
        to = swap
      }
      if (from === to) return undefined
      // A selection ending at the first character of the next line names the
      // end of the previous line, as the range grammar requires.
      if (to > 0) {
        const lineAtEnd = state.doc.lineAt(to)
        if (lineAtEnd.from === to) to = state.doc.lineAt(to - 1).to
      }
      if (to <= from) return undefined
      const startLine = state.doc.lineAt(from)
      const endLine = state.doc.lineAt(to)
      const fullStart = from === startLine.from
      const fullEnd = to === endLine.to
      const l1 = startLine.number
      const l2 = endLine.number
      const c1 = codePointColumn(state, startLine.from, from)
      const c2 = codePointColumn(state, endLine.from, to)
      const startPart = fullStart ? `L${l1}` : `L${l1}:${c1}`
      const endPart = fullEnd ? `L${l2}` : `L${l2}:${c2}`
      const rangeToken = l1 === l2 && fullStart && fullEnd ? `L${l1}` : `${startPart}-${endPart}`
      const rangeLabel = fullStart && fullEnd
        ? (l1 === l2 ? `${l1}` : `${l1}–${l2}`)
        : `${l1}${fullStart ? '' : `:${c1}`}–${l2}${fullEnd ? '' : `:${c2}`}`
      const referencePath = attachedReferencePath(path, false) ?? path
      const target = /[\s"]/u.test(referencePath) ? `@"${referencePath}"` : `@${referencePath}`
      return {
        token: `${target}#${rangeToken}`,
        ref: target,
        // The chip opens the file from `ref`; the model and the draft carry the
        // full range from `clipboardText`.
        label: `#L${rangeLabel} · ${nameOf(path)}`,
        path,
        range: rangeToken,
      }
    }

    /** Capture the per-session composer actions for the panel's drop bridge. */
    function ComposerBridge({ sessionId, inputActions, useInput }) {
      const state = typeof useInput === 'function' ? useInput((value) => value) : undefined
      useEffect(() => {
        if (sessionId === undefined || inputActions === undefined) return undefined
        composerActions.set(sessionId, inputActions)
        return () => {
          if (composerActions.get(sessionId) === inputActions) composerActions.delete(sessionId)
        }
      }, [sessionId, inputActions])
      useEffect(() => {
        if (sessionId === undefined) return undefined
        if (state === undefined) composerStates.delete(sessionId)
        else composerStates.set(sessionId, state)
        return () => {
          if (composerStates.get(sessionId) === state) composerStates.delete(sessionId)
        }
      }, [sessionId, state])
      return null
    }

    /** Hover-removal control for reference chips of the draft. */
    const DRAFT_REMOVE_CSS = `
      .bpnd-chip-remove { position: fixed; z-index: 2147483000; display: none; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 50%; background: rgba(0,0,0,.08); color: rgba(0,0,0,.62); cursor: pointer; line-height: 1; }
      .bpnd-chip-remove:hover, .bpnd-chip-remove:focus-visible { background: rgba(229,83,75,.22); color: rgb(229,83,75); outline: none; }
      body[data-ds-dark-theme] .bpnd-chip-remove { background: rgba(255,255,255,.14); color: rgba(255,255,255,.78); }
      body[data-ds-dark-theme] .bpnd-chip-remove:hover, body[data-ds-dark-theme] .bpnd-chip-remove:focus-visible { background: rgba(229,83,75,.3); color: rgb(255,160,150); }
      .bpnd-chip-remove svg { display: block; pointer-events: none; }
    `

    /** Composer chip chrome: no horizontal spacing; SSH chip icon override. */
    const COMPOSER_CHIP_CSS = `
      [data-composer-chip] span { margin-inline: 0 !important; padding-inline: 0 !important; }
      [data-composer-chip="bpnd-ssh"] svg { display: none; }
      [data-composer-chip="bpnd-ssh"]::before {
        content: 'SSH'; display: inline-flex; align-items: center; flex: none;
        padding: 0 3px 0 18px; color: rgb(9,105,218);
        background: url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMCAyMCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMDk2OWRhIiBzdHJva2Utd2lkdGg9IjEuNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cmVjdCB4PSIxLjUiIHk9IjIuNSIgd2lkdGg9IjE3IiBoZWlnaHQ9IjE1IiByeD0iMyIvPjxwYXRoIGQ9Ik01LjUgNy41bDMgMi41LTMgMi41Ii8+PHBhdGggZD0iTTEwLjUgMTIuNWg0Ii8+PC9zdmc+") no-repeat 1px center / 14px 14px;
        font-size: .68em; font-weight: 700; line-height: 1.5; letter-spacing: .02em;
        vertical-align: middle;
      }
      body[data-ds-dark-theme] [data-composer-chip="bpnd-ssh"]::before {
        color: rgb(130,180,255);
        background-image: url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMCAyMCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjODJiNGZmIiBzdHJva2Utd2lkdGg9IjEuNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cmVjdCB4PSIxLjUiIHk9IjIuNSIgd2lkdGg9IjE3IiBoZWlnaHQ9IjE1IiByeD0iMyIvPjxwYXRoIGQ9Ik01LjUgNy41bDMgMi41LTMgMi41Ii8+PHBhdGggZD0iTTEwLjUgMTIuNWg0Ii8+PC9zdmc+");
      }
    `

    /** One SSH reference in a user message reads as a compact blue link. */
    const USER_REF_CSS = `
      [data-ref-chip] { margin-inline: 0 !important; }
      .bpnd-user-ref { display: inline-flex; align-items: baseline; gap: 3px; max-width: 240px; border: 0; border-radius: var(--dsw-radius-sm, 4px); background: transparent; color: var(--dsw-alias-state-business-primary, rgb(9,105,218)); font: inherit; font-size: inherit; line-height: inherit; cursor: pointer; text-align: left; vertical-align: baseline; }
      .bpnd-user-ref:hover { background: var(--dsw-alias-state-business-tertiary, rgba(112,168,255,.12)); text-decoration: none; }
      .bpnd-user-ref-icon { flex: none; opacity: .85; font-size: .95em; }
      .bpnd-user-ref-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-ssh-badge { flex: none; display: inline-flex; align-items: center; gap: 3px; }
      .bpnd-ssh-badge svg { width: 1em; height: 1em; flex: none; }
      .bpnd-ssh-caption { font-size: .68em; font-weight: 700; line-height: 1.5; letter-spacing: .02em; }
      body[data-ds-dark-theme] .bpnd-user-ref { color: var(--dsw-alias-state-business-primary, rgb(130,180,255)); }
    `

    /**
     * Hover cross over the reference chips of the current draft. The core chip
     * has no remove control, so a fixed button is placed over the hovered chip
     * without touching the editor's own DOM.
     */
    function DraftReferenceRemover({ useInput, inputActions, t }) {
      const state = typeof useInput === 'function' ? useInput((value) => value) : undefined
      const label = typeof t === 'function' ? t : fallbackT
      const removeLabel = label('removeReference')
      const anchorRef = useRef(null)
      const stateRef = useRef(state)
      stateRef.current = state
      const actionsRef = useRef(inputActions)
      actionsRef.current = inputActions
      const hideRef = useRef(null)
      const targetRef = useRef(null)

      useEffect(() => {
        const anchor = anchorRef.current
        if (anchor === null || typeof document === 'undefined') return undefined
        const seat = anchor.closest('[data-composer-seat]') ?? anchor.closest('[data-conversation-content]')
        if (seat === null) return undefined

        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'bpnd-chip-remove'
        button.setAttribute('data-bpnd-tip', removeLabel)
        button.setAttribute('aria-label', removeLabel)
        button.innerHTML = '<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>'

        let hideTimer = 0
        let current = null
        const hide = () => {
          window.clearTimeout(hideTimer)
          current = null
          targetRef.current = null
          button.style.display = 'none'
        }
        hideRef.current = hide

        // Occurrences are in clipboard offsets; insertText takes detect offsets,
        // where every chip is one U+FFFC. Walk the chips before this one and
        // subtract their extra clipboard length.
        const spanOf = (chip) => {
          const value = stateRef.current
          const actions = actionsRef.current
          if (value === undefined || actions === undefined) return null
          const root = chip.closest('[data-composer-input]')
          if (root === null) return null
          const chips = Array.from(root.querySelectorAll('[data-composer-chip]'))
          const index = chips.indexOf(chip)
          if (index < 0 || index >= value.occurrences.length) return null
          const occurrence = value.occurrences[index]
          if (occurrence.source !== 'reference' && occurrence.source !== 'bpnd-ide'
            && occurrence.source !== 'bpnd-ssh') return null
          let shift = 0
          for (let i = 0; i < index; i += 1) shift += value.occurrences[i].length - 1
          const start = occurrence.offset - shift
          return { start, end: start + 1, draftRev: value.draftRev }
        }

        const show = (chip) => {
          if (spanOf(chip) === null) return
          window.clearTimeout(hideTimer)
          current = chip
          targetRef.current = chip
          const rect = chip.getBoundingClientRect()
          button.style.left = `${Math.round(rect.right - 16)}px`
          button.style.top = `${Math.round(rect.top + (rect.height - 16) / 2)}px`
          button.style.display = 'inline-flex'
        }
        const scheduleHide = () => {
          window.clearTimeout(hideTimer)
          hideTimer = window.setTimeout(hide, 120)
        }
        const onOver = (event) => {
          if (event.target === button || button.contains(event.target)) {
            window.clearTimeout(hideTimer)
            return
          }
          if (!(event.target instanceof Element)) return
          const chip = event.target.closest('[data-composer-chip]')
          if (chip !== null && seat.contains(chip)) show(chip)
        }
        const onOut = (event) => {
          if (current === null) return
          const related = event.relatedTarget
          if (related instanceof Node && (button.contains(related) || current.contains(related))) return
          scheduleHide()
        }
        const onClick = (event) => {
          event.preventDefault()
          event.stopPropagation()
          const chip = targetRef.current
          const span = chip === null ? null : spanOf(chip)
          if (span === null) return
          if (actionsRef.current?.insertText('', span) === true) hide()
          else console.warn('[bpnd-ide] reference removal was refused', { start: span.start, draftRev: span.draftRev })
        }
        const onDown = (event) => { event.preventDefault() }
        const onViewportChange = () => { hide() }

        document.addEventListener('pointerover', onOver, true)
        document.addEventListener('pointerout', onOut, true)
        button.addEventListener('click', onClick)
        button.addEventListener('pointerdown', onDown)
        button.addEventListener('mousedown', onDown)
        window.addEventListener('scroll', onViewportChange, true)
        window.addEventListener('resize', onViewportChange)
        document.body.append(button)

        return () => {
          window.clearTimeout(hideTimer)
          document.removeEventListener('pointerover', onOver, true)
          document.removeEventListener('pointerout', onOut, true)
          window.removeEventListener('scroll', onViewportChange, true)
          window.removeEventListener('resize', onViewportChange)
          button.remove()
          if (hideRef.current === hide) hideRef.current = null
        }
      }, [removeLabel, inputActions])

      useEffect(() => {
        const chip = targetRef.current
        if (chip !== null && !chip.isConnected) hideRef.current?.()
      }, [state])

      return h('span', { ref: anchorRef, hidden: true, 'data-bpnd-draft-anchor': '' })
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

    /**
     * Resolve a string kept in UI state. Dictionary keys are translated at
     * render time, so switching the language updates a visible message; raw
     * text (host/technical detail) passes through unchanged.
     */
    function uiText(t, value) {
      if (value === undefined || value === null || value === '') return ''
      if (typeof value === 'object' && typeof value.key === 'string') {
        return t(value.key) + (typeof value.suffix === 'string' ? value.suffix : '')
      }
      return t(String(value))
    }

    /** State-friendly read error: a dictionary key, or raw technical text. */
    function readErrorValue(error) {
      switch (error?.code) {
        case 'workspace-file/not-text': return 'notText'
        case 'workspace-file/too-large': return 'tooLarge'
        case 'workspace-file/not-found': return 'notFound'
        case 'workspace-file/not-regular-file': return 'notRegular'
        case 'not-text': return 'notText'
        case 'not-found': return 'notFound'
        case 'permission-denied': return 'readFailed'
        default: return error?.message ? String(error.message) : 'error'
      }
    }

    /** Localized explanation of a failed page read. */
    function readError(t, error) {
      switch (error?.code) {
        case 'workspace-file/not-text': return t('notText')
        case 'workspace-file/too-large': return t('tooLarge')
        case 'workspace-file/not-found': return t('notFound')
        case 'workspace-file/not-regular-file': return t('notRegular')
        case 'not-text': return t('notText')
        case 'not-found': return t('notFound')
        case 'permission-denied': return t('readFailed')
        default: return error?.message ? String(error.message) : t('error')
      }
    }

    /** Localized agent/sudo command failure; known host codes never leak Russian. */
    function execFailureText(t, code, message) {
      switch (code) {
        case 'timeout': return t('execErrTimeout')
        case 'cancelled': return t('execErrCancelled')
        case 'not-connected': return t('execErrNotConnected')
        case 'sudo-password-timeout': return t('execErrSudoTimeout')
        case 'wrong-password': return t('sudoWrongPassword')
        case 'exec-failed': return message ? `${t('execErrFailed')}: ${message}` : t('execErrFailed')
        default: return code ? `${code}${message ? `: ${message}` : ''}` : (message || t('sudoFailed'))
      }
    }

    /** Localized explanation of a failed create command. */
    function createErrorKey(code) {
      switch (code) {
        case 'exists': return 'nameExists'
        case 'invalid-name':
        case 'invalid-request':
        case 'invalid-path': return 'invalidName'
        case 'no-workspace': return 'noWorkspace'
        default: return 'createError'
      }
    }

    /** Localized explanation of a failed delete command. */
    function deleteErrorKey(code) {
      switch (code) {
        case 'not-found': return 'notFound'
        case 'no-workspace': return 'noWorkspace'
        case 'invalid-name':
        case 'invalid-request':
        case 'unavailable': return 'fileActionsUnavailable'
        default: return 'deleteError'
      }
    }

    /** Localized explanation of a failed rename command. */
    function renameErrorKey(code) {
      switch (code) {
        case 'exists': return 'nameExists'
        case 'invalid-name': return 'invalidName'
        case 'not-found': return 'notFound'
        case 'no-workspace': return 'noWorkspace'
        default: return 'renameError'
      }
    }

    /** Localized explanation of a failed copy/cut paste. */
    function pasteErrorKey(code) {
      switch (code) {
        case 'not-found': return 'notFound'
        case 'same-location': return 'sameLocation'
        case 'invalid-path': return 'moveInvalid'
        case 'cross-device': return 'crossDevice'
        case 'no-workspace': return 'noWorkspace'
        case 'invalid-name':
        case 'invalid-request':
        case 'unavailable': return 'fileActionsUnavailable'
        default: return 'pasteError'
      }
    }

    /** Workspace-relative parent of a tree path ('' for the root). */
    function parentOf(path) {
      return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    }

    /** Keep only the outermost paths so a folder and its child are not handled twice. */
    function outermostPaths(paths) {
      return paths.filter((path) => !paths.some((other) => other !== path && path.startsWith(`${other}/`)))
    }

    /** Whether a document path is the entry or a descendant of it (both separators). */
    function pathIsUnder(path, parent) {
      return path === parent || path.startsWith(`${parent}/`) || path.startsWith(`${parent}\\`)
    }

    /** Address prefix DSH uses for files of a session. */
    const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'

    /**
     * Split a `dsh-resource://file/session/<sid>/<path>` address into the
     * workspace-relative path and the line/column a reference may carry
     * (`#L12:4`). A chat link without a fragment opens the file at the top.
     */
    function linkTargetOf(address, sessionId) {
      if (typeof address === 'string' && address.startsWith('dsh-resource://ssh/')) {
        const rest = address.slice('dsh-resource://ssh/'.length)
        const slash = rest.indexOf('/')
        if (slash < 0) return null
        let connectionId
        let remote
        try {
          connectionId = decodeURIComponent(rest.slice(0, slash))
          remote = rest.slice(slash + 1).split('/').map((part) => decodeURIComponent(part)).join('/')
        } catch {
          return null
        }
        if (connectionId === '' || remote === '') return null
        let line = 1
        let column = 1
        const fragment = /#L(\d+)(?::(\d+))?/.exec(remote)
        if (fragment !== null) {
          line = Number(fragment[1])
          column = Number(fragment[2] ?? 1)
          remote = remote.slice(0, fragment.index)
        }
        if (remote === '') return null
        return { path: sshPathOf(connectionId, remote), line, column }
      }
      if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return null
      const parts = address.slice(FILE_ADDRESS_PREFIX.length).split('/')
      if (parts.length < 3 || parts[0] !== 'session') return null
      let session
      let path
      try {
        session = decodeURIComponent(parts[1])
        path = parts.slice(2).map((part) => decodeURIComponent(part)).join('/')
      } catch {
        return null
      }
      if (sessionId !== undefined && session !== sessionId) return null
      let line = 1
      let column = 1
      const fragment = /#L(\d+)(?::(\d+))?/.exec(path)
      const query = /[?&](?:line|L)=(\d+)/.exec(path)
      if (fragment !== null) {
        line = Number(fragment[1])
        column = Number(fragment[2] ?? 1)
        path = path.slice(0, fragment.index)
      } else if (query !== null) {
        line = Number(query[1])
        path = path.slice(0, query.index)
      }
      if (path === '') return null
      return { path, line, column }
    }

    /** Clickable DSH address of one remote file, the form chat links use. */
    function sshAddressOf(connectionId, path) {
      const encoded = String(path).split('/').map((part) => encodeURIComponent(part)).join('/')
      return `dsh-resource://ssh/${encodeURIComponent(connectionId)}/${encoded}`
    }

    /** Model-visible token of one whole SSH connection, with no file path. */
    function sshConnectionToken(connectionId) {
      return `@ssh://${encodeURIComponent(String(connectionId))}`
    }

    /** Standard SSH URI of one connection, shown as the header hint. */
    function sshConnectionUrl(connection) {
      if (connection === null || connection === undefined) return ''
      const host = String(connection.host ?? '')
      const shownHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
      const portValue = Number(connection.port)
      const port = Number.isFinite(portValue) && portValue > 0 && portValue !== 22 ? `:${portValue}` : ''
      const user = typeof connection.user === 'string' && connection.user !== '' ? `${connection.user}@` : ''
      return `ssh://${user}${shownHost}${port}`
    }

    /** Connection titles by id, used by chat references to a whole server. */
    const sshConnectionTitles = new Map()
    const sshConnectionTitleListeners = new Set()

    /** Remember one connection title and refresh chat chips that show it. */
    function rememberSshConnectionTitle(connectionId, title) {
      if (typeof connectionId !== 'string' || connectionId === ''
        || typeof title !== 'string' || title === '') return
      if (sshConnectionTitles.get(connectionId) === title) return
      sshConnectionTitles.set(connectionId, title)
      for (const listener of sshConnectionTitleListeners) {
        try { listener() } catch (error) { console.warn('[bpnd-ide] connection title listener failed', error) }
      }
    }

    /** Display title of one connection reference, falling back to its id. */
    function sshConnectionLabelOf(connectionId) {
      const title = sshConnectionTitles.get(connectionId)
      return typeof title === 'string' && title !== '' ? title : connectionId
    }

    /** Parse a bare `@ssh://<connectionId>` or resource connection token. */
    function sshConnectionOfToken(text) {
      if (typeof text !== 'string') return null
      let rest
      if (text.startsWith('dsh-resource://ssh/')) rest = text.slice('dsh-resource://ssh/'.length)
      else if (text.startsWith('@ssh://')) rest = text.slice('@ssh://'.length)
      else return null
      if (rest === '' || rest.includes('/') || /[?#]/u.test(rest)) return null
      try {
        const connectionId = decodeURIComponent(rest)
        return connectionId === '' ? null : connectionId
      } catch {
        return null
      }
    }

    /** Parse a `dsh-resource://ssh/<connectionId>/<path>` address. */
    function sshAddressTarget(address) {
      const prefix = 'dsh-resource://ssh/'
      if (typeof address !== 'string' || !address.startsWith(prefix)) return null
      const rest = address.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash < 0) return null
      try {
        const connectionId = decodeURIComponent(rest.slice(0, slash))
        const path = rest.slice(slash + 1).split('/').map((part) => decodeURIComponent(part)).join('/')
        if (connectionId === '' || path === '') return null
        return { connectionId, path }
      } catch {
        return null
      }
    }

    /** Node id of one SSH reference inside user text. */
    const SSH_USER_TEXT_ID = 'bpnd-ssh'

    /** Parse one SSH reference in a user message: a resource address or the older token. */
    function parseSshReferenceText(text) {
      const bareConnection = sshConnectionOfToken(text)
      if (bareConnection !== null) {
        return {
          connectionId: bareConnection,
          path: '',
          line: 1,
          column: 1,
          label: sshConnectionLabelOf(bareConnection),
        }
      }
      let rest
      if (text.startsWith('dsh-resource://ssh/')) rest = text.slice('dsh-resource://ssh/'.length)
      else if (text.startsWith('@ssh://')) rest = text.slice('@ssh://'.length)
      else return null
      const slash = rest.indexOf('/')
      if (slash < 0) return null
      let connectionId
      let path
      try {
        connectionId = decodeURIComponent(rest.slice(0, slash))
        path = rest.slice(slash + 1).split('/').map((part) => decodeURIComponent(part)).join('/')
      } catch {
        return null
      }
      if (connectionId === '' || path === '') return null
      let fragment = ''
      const hash = path.indexOf('#')
      if (hash >= 0) {
        fragment = path.slice(hash + 1)
        path = path.slice(0, hash)
      }
      if (path === '') return null
      const range = /^L(\d+)(?::(\d+))?(?:-L?(\d+)(?::(\d+))?)?/u.exec(fragment)
      const line = range === null ? 1 : Number(range[1])
      const column = range === null ? 1 : Number(range[2] ?? 1)
      const endLine = range !== null && range[3] !== undefined ? Number(range[3]) : undefined
      const name = path.split('/').at(-1) ?? path
      const label = fragment === ''
        ? name
        : (endLine === undefined ? `#L${line} · ${name}` : `#L${line}–${endLine} · ${name}`)
      return { connectionId, path, line, column, label }
    }

    /** One user-text rule that finds SSH references and hands them to the node slot. */
    const SSH_USER_TEXT_RULE = {
      id: SSH_USER_TEXT_ID,
      // Before the core `@path` file rule (order 30): a bare `@ssh://<id>`
      // token must stay a server link, not become a missing-file mention.
      order: 25,
      match(text, from) {
        for (let start = from; start < text.length; start += 1) {
          const prefix = text.startsWith('dsh-resource://ssh/', start)
            ? 'dsh-resource://ssh/'
            : (text.startsWith('@ssh://', start) ? '@ssh://' : '')
          if (prefix === '') continue
          let end = start + prefix.length
          while (end < text.length && !/[\s)\]}>"'`]/u.test(text[end])) end += 1
          const data = parseSshReferenceText(text.slice(start, end))
          if (data === null) {
            start = end
            continue
          }
          return { id: SSH_USER_TEXT_ID, start, end, data }
        }
        return undefined
      },
    }

    /** Inline chip of one SSH reference in the transcript: a compact blue link. */
    function SshUserTextNode({ node, raw, interactive, sessionId }) {
      const data = node.data
      const isConnection = data.path === ''
      const [, setTitleVersion] = useState(0)
      useEffect(() => {
        if (!isConnection) return undefined
        const refresh = () => setTitleVersion((value) => value + 1)
        sshConnectionTitleListeners.add(refresh)
        return () => { sshConnectionTitleListeners.delete(refresh) }
      }, [isConnection])
      const label = isConnection ? sshConnectionLabelOf(data.connectionId) : data.label
      const open = (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (interactive === false) return
        const sidebar = pluginContext?.get?.('sidebarRight')
        if (sidebar === undefined) return
        if (typeof sidebar.openTabIn === 'function') sidebar.openTabIn(sessionId, KIND)
        else if (typeof sidebar.openTab === 'function') sidebar.openTab(KIND)
        else return
        if (data.path === '') return
        deliverLinkTarget(sessionId, {
          path: sshPathOf(data.connectionId, data.path),
          line: data.line,
          column: data.column,
        })
      }
      return h('button', {
        type: 'button',
        className: 'bpnd-user-ref',
        title: isConnection ? label : raw,
        onClick: open,
      },
        isConnection
          ? h('span', { className: 'bpnd-ssh-badge', 'aria-hidden': 'true' },
            h('svg', {
              viewBox: '0 0 20 20',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.4,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            },
              h('rect', { x: 1.5, y: 2.5, width: 17, height: 15, rx: 3 }),
              h('path', { d: 'M5.5 7.5l3 2.5-3 2.5' }),
              h('path', { d: 'M10.5 12.5h4' }),
            ),
            h('span', { className: 'bpnd-ssh-caption' }, 'SSH'),
          )
          : h('span', { className: 'bpnd-user-ref-icon', 'aria-hidden': 'true' }, '\u25a4'),
        h('span', { className: 'bpnd-user-ref-label' }, label),
      )
    }

    /** Node id of one attached-local-folder reference inside user text. */
    const ATTACHED_USER_TEXT_ID = 'bpnd-attached'

    /** Parse one `@ext/<alias>/...` token from a user message. */
    function parseAttachedReferenceText(text) {
      const raw = String(text)
      let body
      let fragment = ''
      if (raw.startsWith('@"ext/')) {
        const close = raw.indexOf('"', 2)
        if (close < 0) return null
        body = raw.slice(2, close)
        fragment = raw.slice(close + 1)
      } else if (raw.startsWith('@ext/')) {
        body = raw.slice(1)
        const hash = body.indexOf('#')
        if (hash >= 0) {
          fragment = body.slice(hash)
          body = body.slice(0, hash)
        }
      } else {
        return null
      }
      const target = attachedPathFromToken(body)
      if (target === null) return null
      let line = 1
      let column = 1
      let endLine
      const range = /^#L(\d+)(?::(\d+))?(?:-L?(\d+)(?::(\d+))?)?/u.exec(fragment)
      if (range !== null) {
        line = Number(range[1])
        column = Number(range[2] ?? 1)
        if (range[3] !== undefined) endLine = Number(range[3])
      }
      const isFolder = target.relative === '' || body.endsWith('/')
      const name = nameOf(target.path)
      const label = isFolder
        ? `${name}/`
        : fragment === ''
          ? name
          : (endLine === undefined ? `#L${line} · ${name}` : `#L${line}–${endLine} · ${name}`)
      return { path: target.path, line, column, label, isFolder }
    }

    /** One user-text rule that turns attached-reference tokens into links. */
    const ATTACHED_USER_TEXT_RULE = {
      id: ATTACHED_USER_TEXT_ID,
      // Before the SSH rule (25) and the core `@path` file rule (30).
      order: 24,
      match(text, from) {
        for (let start = from; start < text.length; start += 1) {
          if (text.startsWith('@"ext/', start)) {
            const close = text.indexOf('"', start + 2)
            if (close < 0) return undefined
            let end = close + 1
            if (text[end] === '#') {
              while (end < text.length && !/[\s)\]}>"'`]/u.test(text[end])) end += 1
            }
            const data = parseAttachedReferenceText(text.slice(start, end))
            if (data === null) {
              start = end - 1
              continue
            }
            return { id: ATTACHED_USER_TEXT_ID, start, end, data }
          }
          if (text.startsWith('@ext/', start)) {
            let end = start + 1
            while (end < text.length && !/[\s)\]}>"'`]/u.test(text[end])) end += 1
            const data = parseAttachedReferenceText(text.slice(start, end))
            if (data === null) {
              start = end - 1
              continue
            }
            return { id: ATTACHED_USER_TEXT_ID, start, end, data }
          }
        }
        return undefined
      },
    }

    /** Node id of a workspace file reference that carries a line range. */
    const WORKSPACE_USER_TEXT_ID = 'bpnd-workspace'

    /**
     * One user-text rule for local workspace references with a `#L…` range.
     * The core `file` rule checks its literal path through pathPresence, so a
     * range token such as `@script.py#L4` never matches an existing path and
     * falls back to raw text. Our rule claims only ranged tokens and leaves
     * plain `@path` mentions to the core renderer.
     */
    const WORKSPACE_USER_TEXT_RULE = {
      id: WORKSPACE_USER_TEXT_ID,
      // After attached (24) and SSH (25), before the core file rule (30).
      order: 26,
      match(text, from) {
        for (let start = from; start < text.length; start += 1) {
          if (text[start] !== '@') continue
          // The core file rule only recognises a mention at a word boundary.
          if (start > 0 && !/\s/u.test(text[start - 1])) continue
          let end
          if (text[start + 1] === '"') {
            const close = text.indexOf('"', start + 2)
            if (close < 0) continue
            end = close + 1
            if (text[end] === '#') {
              while (end < text.length && !/[\s)\]}>"'`]/u.test(text[end])) end += 1
            }
          } else {
            end = start + 1
            while (end < text.length && !/[\s)\]}>"'`]/u.test(text[end])) end += 1
          }
          const raw = text.slice(start, end).replace(/[.,;:!?，。；：！？]+$/u, '')
          if (raw.startsWith('@"ext/') || raw.startsWith('@ext/') || raw.startsWith('@ssh://')) continue
          let rest = raw.slice(1)
          let pathText
          let fragment
          if (rest.startsWith('"')) {
            const close = rest.indexOf('"', 1)
            if (close < 0) continue
            pathText = rest.slice(1, close)
            fragment = rest.slice(close + 1)
          } else {
            const hash = rest.indexOf('#')
            if (hash < 0) continue
            pathText = rest.slice(0, hash)
            fragment = rest.slice(hash)
          }
          if (pathText === '' || !/^#L\d+/u.test(fragment)) continue
          const target = referenceTargetOf(raw)
          if (target === null) continue
          return {
            id: WORKSPACE_USER_TEXT_ID,
            start,
            end: start + raw.length,
            data: {
              path: target.path,
              line: target.line,
              column: target.column,
              label: `${fragment} · ${nameOf(target.path)}`,
              isFolder: false,
            },
          }
        }
        return undefined
      },
    }

    /** Inline chip of one attached-local-folder reference in the transcript. */
    function AttachedUserTextNode({ node, raw, interactive, sessionId }) {
      const data = node.data
      const folderArtwork = [
        h('path', {
          key: 'outline',
          d: 'M1.50439 3.11059C1.50439 2.55831 1.95211 2.1106 2.50439 2.1106H5.43389C5.67773 2.1106 5.91318 2.19969 6.09593 2.36113L7.71649 3.79265C7.89924 3.95409 8.1347 4.04319 8.3785 4.04319H13.4958C14.0481 4.04319 14.4958 4.4909 14.4958 5.04319V12.8894C14.4958 13.4417 14.0481 13.8894 13.4958 13.8894H2.50439C1.95211 13.8894 1.50439 13.4417 1.50439 12.8894V4.04319V3.11059Z',
          stroke: 'currentColor',
          strokeWidth: 1,
          fill: 'none',
        }),
        h('path', {
          key: 'fold',
          d: 'M3.63501 7.66614H12.3647',
          stroke: 'currentColor',
          strokeWidth: 1,
          fill: 'none',
        }),
      ]
      const fileArtwork = [
        h('path', {
          key: 'line1',
          d: 'M4.9375 5.90295H11.0625',
          stroke: 'currentColor',
          strokeWidth: 1,
          fill: 'none',
        }),
        h('path', {
          key: 'line2',
          d: 'M4.9375 9.02991H8.27841',
          stroke: 'currentColor',
          strokeWidth: 1,
          fill: 'none',
        }),
        h('path', {
          key: 'sheet',
          d: 'M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z',
          fill: 'currentColor',
        }),
      ]
      const open = (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (interactive === false) return
        const sidebar = pluginContext?.get?.('sidebarRight')
        if (sidebar === undefined) return
        if (typeof sidebar.openTabIn === 'function') sidebar.openTabIn(sessionId, KIND)
        else if (typeof sidebar.openTab === 'function') sidebar.openTab(KIND)
        else return
        deliverLinkTarget(sessionId, {
          path: data.path,
          line: data.line,
          column: data.column,
        })
      }
      return h('button', {
        type: 'button',
        className: 'bpnd-user-ref',
        title: raw,
        onClick: open,
      },
        h('svg', {
          viewBox: '0 0 16 16',
          width: '1em',
          height: '1em',
          className: 'bpnd-user-ref-icon',
          'aria-hidden': 'true',
          fill: 'none',
        }, data.isFolder ? folderArtwork : fileArtwork),
        h('span', { className: 'bpnd-user-ref-label' }, data.label),
      )
    }

    /**
     * Split a composer reference token (`@path#L12:4-L14:8`, with optional
     * quotes around a path containing spaces) into a link target.
     */
    function referenceTargetOf(token) {
      if (typeof token !== 'string' || !token.startsWith('@')) return null
      let rest = token.slice(1)
      let path
      let fragment = ''
      if (rest.startsWith('"')) {
        const close = rest.indexOf('"', 1)
        if (close < 0) return null
        path = rest.slice(1, close)
        fragment = rest.slice(close + 1)
      } else {
        const hash = rest.indexOf('#')
        path = hash < 0 ? rest : rest.slice(0, hash)
        fragment = hash < 0 ? '' : rest.slice(hash)
      }
      let line = 1
      let column = 1
      const match = /^#L(\d+)(?::(\d+))?/.exec(fragment)
      if (match !== null) {
        line = Number(match[1])
        column = Number(match[2] ?? 1)
      }
      if (path === '') return null
      const attached = attachedPathFromToken(path)
      if (attached !== null) path = attached.path
      return { path, line, column }
    }

    /**
     * Chat links waiting for the IDE page of a session. A link tab is short
     * lived: it hands its target to the page and closes, so links never turn
     * into extra IDE instances.
     */
    const pendingLinkTargets = new Map()
    const linkTargetListeners = new Map()

    /** The client sessions service, captured in `apply`: it carries the workspace cwd. */
    let sessionsService = null

    /** The plugin context, captured in `apply`: the header button resolves the sidebar lazily. */
    let pluginContext = null

    /** Hand a target to the mounted IDE page, or keep it until that page mounts. */
    function deliverLinkTarget(sessionId, target) {
      const listeners = linkTargetListeners.get(sessionId)
      const listener = listeners === undefined ? undefined : [...listeners][0]
      if (listener !== undefined) {
        listener(target)
        return
      }
      const queue = pendingLinkTargets.get(sessionId)
      if (queue === undefined) pendingLinkTargets.set(sessionId, [target])
      else queue.push(target)
    }

    /** Take the targets queued while no IDE page was mounted. */
    function takePendingLinkTargets(sessionId) {
      const queue = pendingLinkTargets.get(sessionId)
      pendingLinkTargets.delete(sessionId)
      return queue ?? []
    }

    /** Subscribe the mounted IDE page to later link targets. */
    function subscribeLinkTargets(sessionId, listener) {
      let listeners = linkTargetListeners.get(sessionId)
      if (listeners === undefined) {
        listeners = new Set()
        linkTargetListeners.set(sessionId, listeners)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) linkTargetListeners.delete(sessionId)
      }
    }

    /** Copy text to the OS clipboard; fall back to a hidden textarea. */
    async function copyText(text) {
      try {
        if (navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch (error) {
        console.warn('[bpnd-ide] clipboard API unavailable:', error)
      }
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.left = '-9999px'
        area.style.top = '0'
        document.body.appendChild(area)
        area.focus()
        area.select()
        const ok = document.execCommand('copy')
        area.remove()
        return ok
      } catch (error) {
        console.warn('[bpnd-ide] clipboard fallback failed:', error)
        return false
      }
    }

    /** Tab chip text: the IDE page is always the brand. */
    function title() {
      return TITLE
    }

    /**
     * The BPND mark: a Black Panda head on a paper plate, the same drawing as
     * `icon.svg`.
     *
     * The plate is the point: the ink ears and patches would sink into a dark
     * card, so one fixed white plate carries the mark on both themes instead of
     * a per-theme variant. The guide hands the glyph 22 or 26 px (whether the
     * capsule carries a line).
     */
    function BrandIcon({ size = 26 }) {
      return h('svg', {
        viewBox: '0 0 36 36', width: size, height: size,
        className: 'bpnd-brand-icon', 'aria-hidden': true, focusable: 'false',
      },
        h('rect', { x: 1, y: 1, width: 34, height: 34, rx: 8, fill: BRAND_PAPER }),
        h('rect', {
          x: 1, y: 1, width: 34, height: 34, rx: 8, fill: 'none',
          stroke: BRAND_INK, strokeOpacity: 0.16, strokeWidth: 1,
        }),
        h('g', { transform: 'translate(18 18.5) scale(0.93) translate(-18 -18.5)' },
          h('circle', { cx: 9.6, cy: 9.3, r: 4.8, fill: BRAND_INK }),
          h('circle', { cx: 26.4, cy: 9.3, r: 4.8, fill: BRAND_INK }),
          h('path', {
            d: 'M18 7.4C23.6 7.4 28 9 29.5 12.5C30.7 15.2 30.4 19.4 29.5 22.8C28.6 26.4 25.8 29.4 21.8 30.1C19.8 30.4 16.2 30.4 14.2 30.1C10.2 29.4 7.4 26.4 6.5 22.8C5.6 19.4 5.3 15.2 6.5 12.5C8 9 12.4 7.4 18 7.4Z',
            fill: BRAND_PAPER, stroke: BRAND_INK, strokeWidth: 1.7, strokeLinejoin: 'round',
          }),
          h('path', {
            d: 'M16.4 19.1L9.4 13.7C7.8 14.5 7.6 17.2 8.4 19.2C9.2 21.3 11.6 22.1 13.8 21.6C15.6 21.2 16.5 20.3 16.4 19.1Z',
            fill: BRAND_INK,
          }),
          h('path', {
            d: 'M19.6 19.1L26.6 13.7C28.2 14.5 28.4 17.2 27.6 19.2C26.8 21.3 24.4 22.1 22.2 21.6C20.4 21.2 19.5 20.3 19.6 19.1Z',
            fill: BRAND_INK,
          }),
          h('rect', {
            x: 12.2, y: 16.9, width: 1.8, height: 1, rx: 0.5, fill: BRAND_PAPER,
            transform: 'rotate(26 13.1 17.4)',
          }),
          h('rect', {
            x: 22, y: 16.9, width: 1.8, height: 1, rx: 0.5, fill: BRAND_PAPER,
            transform: 'rotate(-26 22.9 17.4)',
          }),
          h('rect', { x: 15.375, y: 24.55, width: 5.25, height: 1.5, rx: 0.75, fill: BRAND_INK }),
          h('path', { d: 'M15.5 25.2H20.5L18 27.8Z', fill: BRAND_INK }),
        ),
      )
    }

    /**
     * A page icon: A-series proportions (1 : 1.414), padded so the type label
     * may run past the sheet, gradient by file type ("Color" theme).
     */
    function ColorPageIcon({ name, dim }) {
      const { colors, label } = styleFor(name)
      const [top, bottom] = colors
      const gid = `bpnd-g-${top.slice(1)}`
      return h('svg', {
        viewBox: '0 0 23 21', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(23), height: pxEm(21), opacity: dim ? HIDDEN_ICON_OPACITY : undefined },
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

    /** The folder ("Color" theme): a page turned 90 degrees with a tab on top. */
    function ColorFolderIcon({ dim }) {
      return h('svg', {
        viewBox: '0 0 21 17', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(21), height: pxEm(17), opacity: dim ? HIDDEN_ICON_OPACITY : undefined },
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

    /** Disclosure chevron ("Color" theme). */
    function ColorChevron({ open }) {
      return h('svg', {
        viewBox: '0 0 10 8', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(10), height: pxEm(8) },
      },
        h('path', {
          d: open ? 'M1 2 L5 6 L9 2' : 'M2.5 1 L6.5 4 L2.5 7',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /**
     * Pastel page: the same sheet and type label, but a flat fill with a
     * strong edge instead of a gradient. The edge follows the scheme: dark
     * on the light one, light on the dark one.
     */
    function PastelPageIcon({ name, dim, dark }) {
      const { colors, label } = styleFor(name)
      const edge = dark ? 'rgba(255,255,255,.72)' : 'rgba(0,0,0,.62)'
      return h('svg', {
        viewBox: '0 0 23 21', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(23), height: pxEm(21), opacity: dim ? HIDDEN_ICON_OPACITY : undefined },
      },
        h('path', {
          d: 'M4.6 1 H16 L19 4 V20.2 H4.6 Z', fill: colors[0],
          stroke: edge, strokeWidth: 1.1, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M16 1 L19 4 H16 Z', fill: 'rgba(0,0,0,.26)' }),
        h('path', { d: 'M16 1 L19 4', stroke: edge, strokeWidth: 1.1 }),
        label === ''
          ? null
          : h('text', {
            x: 11.8, y: 11, textAnchor: 'middle', dominantBaseline: 'central',
            fontSize: 7.2, fontWeight: 700, fill: '#fff', fontFamily: 'inherit',
            style: { paintOrder: 'stroke' }, stroke: 'rgba(0,0,0,0.5)', strokeWidth: 2.2,
            strokeLinejoin: 'round',
          }, label),
      )
    }

    /** The folder ("Pastel" theme): flat fills with a strong edge. */
    function PastelFolderIcon({ dim, dark }) {
      const edge = dark ? 'rgba(255,255,255,.72)' : 'rgba(0,0,0,.6)'
      const back = dark ? '#D99E33' : '#D79A2A'
      const front = dark ? '#F5C05A' : '#F2B440'
      return h('svg', {
        viewBox: '0 0 21 17', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(21), height: pxEm(17), opacity: dim ? HIDDEN_ICON_OPACITY : undefined },
      },
        h('rect', { x: 0.6, y: 3.4, width: 19.8, height: 12.4, rx: 1.8, fill: back, stroke: edge, strokeWidth: 1 }),
        h('rect', { x: 0.6, y: 0.9, width: 8.8, height: 4.5, rx: 1.2, fill: back, stroke: edge, strokeWidth: 1 }),
        h('rect', { x: 0.6, y: 5.6, width: 19.8, height: 11, rx: 1.8, fill: front, stroke: edge, strokeWidth: 1 }),
      )
    }

    /**
     * Attached local folder: the active theme's folder artwork with a small
     * link arrow overlaid inside it. The outer 21x17 box stays the same size
     * as the regular folder glyph.
     */
    function AttachedFolderIcon({ theme, dark }) {
      const plain = theme === ICON_THEME_VSCODE || isContrastTheme(theme)
      const pastel = theme === ICON_THEME_PASTEL
      const pastelEdge = dark ? 'rgba(255,255,255,.72)' : 'rgba(0,0,0,.6)'
      const arrow = h('g', {
        fill: 'none',
        stroke: plain ? 'currentColor' : '#5A3908',
        strokeWidth: plain ? 1.7 : 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
        h('path', { d: 'M11.4 13.8 L16.6 8.6' }),
        h('path', { d: 'M12.9 8.6 H16.6 V12.3' }),
      )
      return h('svg', {
        viewBox: '0 0 21 17', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(21), height: pxEm(17) },
      },
        plain
          ? h('path', {
            d: 'M0.9 3.4 V1 H9.5 L10.8 3.4 H20.1 V16 H0.9 Z',
            fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
            strokeLinejoin: 'round', strokeLinecap: 'round',
          })
          : pastel
            ? h(React.Fragment, null,
              h('rect', { x: 0.6, y: 3.4, width: 19.8, height: 12.4, rx: 1.8, fill: dark ? '#D99E33' : '#D79A2A', stroke: pastelEdge, strokeWidth: 1 }),
              h('rect', { x: 0.6, y: 0.9, width: 8.8, height: 4.5, rx: 1.2, fill: dark ? '#D99E33' : '#D79A2A', stroke: pastelEdge, strokeWidth: 1 }),
              h('rect', { x: 0.6, y: 5.6, width: 19.8, height: 11, rx: 1.8, fill: dark ? '#F5C05A' : '#F2B440', stroke: pastelEdge, strokeWidth: 1 }),
            )
            : h(React.Fragment, null,
              h('defs', null,
                h('linearGradient', { id: 'bpnd-g-linked-folder-back', x1: 0, y1: 0, x2: 0, y2: 1 },
                  h('stop', { offset: 0, stopColor: '#DFA43C' }),
                  h('stop', { offset: 1, stopColor: '#BA7E1C' }),
                ),
                h('linearGradient', { id: 'bpnd-g-linked-folder-front', x1: 0, y1: 0, x2: 0, y2: 1 },
                  h('stop', { offset: 0, stopColor: '#FACE70' }),
                  h('stop', { offset: 1, stopColor: '#E4A42E' }),
                ),
              ),
              h('rect', { x: 0.6, y: 3.4, width: 19.8, height: 12.4, rx: 1.8, fill: 'url(#bpnd-g-linked-folder-back)' }),
              h('rect', { x: 0.6, y: 0.9, width: 8.8, height: 4.5, rx: 1.2, fill: 'url(#bpnd-g-linked-folder-back)' }),
              h('rect', { x: 0.6, y: 5.6, width: 19.8, height: 11, rx: 1.8, fill: 'url(#bpnd-g-linked-folder-front)' }),
              h('path', { d: 'M1.2 5.7 H19.8', stroke: 'rgba(150,96,12,0.5)', strokeWidth: 1 }),
            ),
        arrow,
      )
    }

    /** Disclosure chevron ("Pastel" theme): a thicker, scheme-tuned stroke. */
    function PastelChevron({ open, dark }) {
      return h('svg', {
        viewBox: '0 0 10 8', className: 'bpnd-icon', 'aria-hidden': true,
        style: {
          width: pxEm(10), height: pxEm(8),
          color: dark ? 'rgba(255,255,255,.8)' : 'rgba(0,0,0,.68)',
        },
      },
        h('path', {
          d: open ? 'M1 2 L5 6 L9 2' : 'M2.5 1 L6.5 4 L2.5 7',
          fill: 'none', stroke: 'currentColor', strokeWidth: 2.2,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Unique mask ids for the monochrome outline pages. */
    let contrastMaskSeq = 0

    /**
     * Monochrome outline page ("Contrast A/B/C"). The frame and the type label
     * are the same currentColor; the frame is cut under the label by an SVG
     * mask, so the gap stays transparent on any row background.
     *
     * A keeps the label inside the frame, B cuts a background plate, C cuts a
     * halo around each glyph.
     */
    function ContrastPageIcon({ name, dim, variant }) {
      const { label } = styleFor(name)
      const idRef = useRef('')
      if (idRef.current === '') {
        contrastMaskSeq += 1
        idRef.current = `bpnd-knock-${contrastMaskSeq}`
      }
      const maskId = idRef.current
      const labelSize = variant === 'a' ? 5.4 : 7.2
      const knockout = variant === 'b'
        ? h('rect', { x: 2.9, y: 7.3, width: 18.2, height: 7.4, rx: 1.3, fill: '#000' })
        : variant === 'c' && label !== ''
          ? h('text', {
            x: 11.8, y: 11, textAnchor: 'middle', dominantBaseline: 'central',
            fontSize: 7.2, fontWeight: 700, fontFamily: 'inherit',
            fill: '#000', stroke: '#000', strokeWidth: 2.6, strokeLinejoin: 'round',
          }, label)
          : null
      return h('svg', {
        viewBox: '0 0 23 21', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(23), height: pxEm(21), opacity: dim ? HIDDEN_ICON_OPACITY : undefined },
      },
        h('defs', null,
          h('mask', { id: maskId, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 23, height: 21 },
            h('rect', { x: 0, y: 0, width: 23, height: 21, fill: '#fff' }),
            knockout,
          ),
        ),
        h('g', { mask: `url(#${maskId})` },
          h('path', {
            d: 'M4.6 1 H16 L19 4 V20.2 H4.6 Z', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.8, strokeLinejoin: 'round',
          }),
          h('path', {
            d: 'M16 1 V4 H19', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
        ),
        label === ''
          ? null
          : h('text', {
            x: 11.8, y: 11, textAnchor: 'middle', dominantBaseline: 'central',
            fontSize: labelSize, fontWeight: 700, fill: 'currentColor', fontFamily: 'inherit',
          }, label),
      )
    }

    /** The folder ("Contrast" themes): one outline with the tab, no fill. */
    function ContrastFolderIcon({ dim }) {
      return h('svg', {
        viewBox: '0 0 21 17', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: pxEm(21), height: pxEm(17), opacity: dim ? HIDDEN_ICON_OPACITY : undefined },
      },
        h('path', {
          d: 'M0.9 3.4 V1 H9.5 L10.8 3.4 H20.1 V16 H0.9 Z',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
          strokeLinejoin: 'round', strokeLinecap: 'round',
        }),
      )
    }

    /** Last resort icon for a type Seti does not name. */
    const SETI_FALLBACK = SETI_DEFAULT

    /**
     * VS Code's Seti artwork has one archive glyph (zip). Reuse that glyph for
     * the formats Seti does not name and tint each format differently.
     * Values are [dark ink, light ink].
     */
    const SETI_ARCHIVE_STYLE = {
      zip: ['#F2C14E', '#C98F1F'],
      '7z': ['#6FB3FF', '#2D6FB8'],
      tar: ['#E5A46A', '#B36B33'],
      gz: ['#8FD18B', '#3F8B44'],
      bz: ['#C79CFF', '#8A5AC8'],
      bz2: ['#C79CFF', '#8A5AC8'],
    }

    /** Extensions that borrow another Seti entry (conf/cfg use the .env gear). */
    const SETI_CONF_STYLE = SETI_NAMES['.env'] ?? SETI_EXT.config ?? SETI_FALLBACK
    const SETI_EXTRA_EXT = {
      conf: SETI_CONF_STYLE,
      '.conf': SETI_CONF_STYLE,
      cfg: SETI_CONF_STYLE,
      '.cfg': SETI_CONF_STYLE,
    }

    /** Office presentation extensions. Seti has no matching PowerPoint glyph. */
    const SETI_PRESENTATION_EXT = new Set([
      'ptt', 'pttx', 'ppt', 'pptx', 'pot', 'potx', 'pps', 'ppsx',
    ])

    /** Lower-case extension, including the dot-less name for dot-less files. */
    function fileExtension(name) {
      const base = name.toLowerCase()
      const dot = base.lastIndexOf('.')
      return dot > 0 ? base.slice(dot + 1) : base
    }

    /** Seti icon of a file: special names first, then the extension. */
    function setiIconFor(name) {
      const base = name.toLowerCase()
      const byName = SETI_NAMES[base]
      if (byName !== undefined) return byName
      const ext = fileExtension(base)
      const extra = SETI_EXTRA_EXT[ext]
      if (extra !== undefined) return extra
      const archive = SETI_ARCHIVE_STYLE[ext]
      if (archive !== undefined) {
        return [SETI_EXT.zip?.[0] ?? SETI_FALLBACK[0], ...archive]
      }
      return SETI_EXT[ext] ?? SETI_EXT.txt ?? SETI_EXT.plaintext ?? SETI_FALLBACK
    }

    /** Whether this file is a PowerPoint-style presentation. */
    function isPresentationFile(name) {
      return SETI_PRESENTATION_EXT.has(fileExtension(name))
    }

    /**
     * The Seti Word glyph is the right document shape, but its W is a cutout
     * in the page. Paint the page rowanberry, fill the W hole with the same
     * colour and put a P over it; the book edges and ruled lines stay Seti's.
     */
    function OfficePresentationIcon({ dim, dark }) {
      const fill = dark ? '#C94F5C' : '#A62B3A'
      const ink = '#2A0A12'
      const glyph = SETI_EXT.doc?.[0] ?? SETI_FALLBACK[0]
      return h('span', {
        className: 'bpnd-seti bpnd-office-icon',
        'aria-hidden': true,
        style: {
          position: 'relative',
          isolation: 'isolate',
          width: pxEm(11),
          height: pxEm(11),
          fontSize: pxEm(11),
          color: fill,
          opacity: dim ? HIDDEN_SETI_OPACITY : 1,
          transform: 'translateY(.07em) scale(2)',
          transformOrigin: 'center',
        },
      },
        h('span', {
          'aria-hidden': true,
          style: {
            position: 'absolute',
            zIndex: -1,
            left: pxEm(1.5),
            top: pxEm(1.5),
            width: pxEm(5.3),
            height: pxEm(8.5),
            background: fill,
            borderRadius: pxEm(0.35),
          },
        }),
        h('span', { style: { position: 'relative', zIndex: 0, display: 'inline-flex' } }, glyph),
        h('span', {
          'aria-hidden': true,
          style: {
            position: 'absolute',
            zIndex: 1,
            left: pxEm(2.95),
            top: pxEm(3.35),
            color: ink,
            fontFamily: 'Segoe UI, Arial, sans-serif',
            fontSize: pxEm(5.7),
            fontWeight: 700,
            lineHeight: 1,
            pointerEvents: 'none',
          },
        }, 'P'),
      )
    }

    /**
     * One file icon of the VS Code theme. The glyph comes from the Seti icon
     * font, so the artwork matches VS Code exactly; only the colour is applied
     * here, light or dark, depending on the DSH scheme.
     */
    function VsCodePageIcon({ name, dim, dark }) {
      if (isPresentationFile(name)) return h(OfficePresentationIcon, { dim, dark })
      const [glyph, darkInk, lightInk] = setiIconFor(name)
      return h('span', {
        className: 'bpnd-seti',
        'aria-hidden': true,
        style: { color: dark ? darkInk : lightInk, opacity: dim ? HIDDEN_SETI_OPACITY : 1 },
      }, glyph)
    }

    /** Tree icons: pick the artwork of the selected theme. */
    function PageIcon({ name, dim, theme, dark }) {
      if (theme === ICON_THEME_VSCODE) return h(VsCodePageIcon, { name, dim, dark })
      if (isContrastTheme(theme)) {
        const variant = 'c'
        return h(ContrastPageIcon, { name, dim, variant })
      }
      return theme === ICON_THEME_PASTEL
        ? h(PastelPageIcon, { name, dim, dark })
        : h(ColorPageIcon, { name, dim })
    }

    function FolderIcon({ dim, theme, dark }) {
      if (isContrastTheme(theme)) return h(ContrastFolderIcon, { dim })
      return theme === ICON_THEME_PASTEL
        ? h(PastelFolderIcon, { dim, dark })
        : h(ColorFolderIcon, { dim })
    }

    function Chevron({ open, theme, dark }) {
      return theme === ICON_THEME_PASTEL
        ? h(PastelChevron, { open, dark })
        : h(ColorChevron, { open })
    }

    /** Toolbar icon: a page with a plus, "new file". */
    function NewFileIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M3.2 1.9h5.4l3.2 3.2v3.3', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M3.2 1.9v12.2h4.6', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M8.6 1.9v3.2h3.2', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M11.7 9.4v4M9.7 11.4h4', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round',
        }),
      )
    }

    /** Toolbar icon: a folder with a plus, "new folder". */
    function NewFolderIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M1.8 4h4.3l1.4 1.6h6.7v7.1H1.8z', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M11.8 7.6v3.6M10 9.4h3.6', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round',
        }),
      )
    }

    /** Toolbar icon: a circular arrow, "refresh". */
    function RefreshIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M13 8a5 5 0 1 1-1.5-3.6', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M13.2 2.4v3.4H9.8', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Attached-session header: a plug, "connect". */
    function ConnectIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M6 2.2v3.6M10 2.2v3.6', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M4.2 5.8h7.6v2.1a3.8 3.8 0 0 1-7.6 0V5.8Z', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M8 11.7v2.1', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round',
        }),
      )
    }

    /** Toolbar icon: two chevrons pressed to a line, "collapse all". */
    function CollapseIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M3.4 7.4h9.2', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M4.9 3.1 8 6.2l3.1-3.1', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M4.9 12.9 8 9.8l3.1 3.1', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Rail icon: a framed terminal prompt, "terminals". */
    function TerminalWindowIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M2.4 3.2h11.2a.8.8 0 0 1 .8.8v8a.8.8 0 0 1-.8.8H2.4a.8.8 0 0 1-.8-.8V4a.8.8 0 0 1 .8-.8Z',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M4.8 6.2 7 8.4l-2.2 2.2M8.6 10.6h2.8', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Agent commands glyph shared by the unpressed rail button and pane header. */
    function AgentCommandsIcon() {
      return h('span', { className: 'bpnd-agent-commands-icon', 'aria-hidden': true }, '>_')
    }

    /** Header icon: left moves the widget to chat, right returns it to the IDE. */
    function DockPlacementIcon({ inChat }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.15em', height: '1.15em' },
      },
        h('path', {
          d: inChat ? 'M3 8h9.2M8.8 4.2 12.6 8l-3.8 3.8' : 'M13 8H3.8M7.2 4.2 3.4 8l3.8 3.8',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Agent-log row: copy the command text only. */
    function CopyCommandIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.3em', height: '1.3em' },
      },
        h('rect', {
          x: 5.2, y: 5.2, width: 8, height: 8, rx: 1.5,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
        }),
        h('path', {
          d: 'M3.6 10.2V4.6a1.2 1.2 0 0 1 1.2-1.2h5.6',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M7 7.5 8.6 8.9 7 10.2M9.5 10.2h2',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.2,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Agent-log row: copy the command together with its output. */
    function CopyOutputIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.3em', height: '1.3em' },
      },
        h('rect', {
          x: 5.2, y: 5.2, width: 8, height: 8, rx: 1.5,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
        }),
        h('path', {
          d: 'M3.6 10.2V4.6a1.2 1.2 0 0 1 1.2-1.2h5.6',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M7 7.4h4.4M7 9.1h4.4M7 10.8h2.8',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round',
        }),
      )
    }

    /** Agent-log header glyph: a command prompt in a log sheet. */
    function AgentLogFileIcon({ active }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.15em', height: '1.15em' },
      },
        h('rect', {
          x: 2.9, y: 1.8, width: 10.2, height: 12.4, rx: 2,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
        }),
        h('path', {
          d: 'M5 5l2.2 2L5 9',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M8.2 9H11M5 11.7h5.4',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
        active ? null : h('path', {
          d: 'M2.1 13.9L13.9 2.1',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
        }),
      )
    }

    /** Shield shown on the logging button while safe mode masks secrets. */
    function AgentLogSafeIcon({ active }) {
      return h('svg', {
        viewBox: '0 0 16 16',
        className: 'bpnd-icon bpnd-agent-log-safe' + (active ? '' : ' is-off'),
        'aria-hidden': true, style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M8 1.5l4.6 1.7v4.2c0 2.9-1.8 5.4-4.6 6.6-2.8-1.2-4.6-3.7-4.6-6.6V3.2L8 1.5Z',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M5.5 7.8l1.7 1.7 3.3-3.4',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.25,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Per-tab fold-all control: double chevrons, pointing at the next action. */
    function AgentLogTabFoldIcon({ expand }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.15em', height: '1.15em' },
      }, h('path', {
        d: expand
          ? 'M4 4l4 4 4-4 M4 8.5l4 4 4-4'
          : 'M4 11.5l4-4 4 4 M4 7l4-4 4 4',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /** Double chevron of an end-jump button: up for the start, down for the end. */
    function ScrollJumpIcon({ toBottom }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      }, h('path', {
        d: toBottom
          ? 'M4 5l4 4 4-4 M4 9l4 4 4-4'
          : 'M4 11l4-4 4 4 M4 7l4-4 4 4',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /**
     * Semi-transparent pair of end-jump buttons. It is rendered only when the
     * scroll container overflows; an end button becomes disabled at that end.
     */
    function ScrollJumpButtons({ t, state, onTop, onBottom }) {
      if (state === undefined || state === null || !state.scrollable) return null
      return h('div', { className: 'bpnd-scroll-jump' },
        h('button', {
          type: 'button',
          className: 'bpnd-scroll-jump-btn',
          title: t('scrollToTop'),
          'aria-label': t('scrollToTop'),
          disabled: state.atTop,
          onClick: onTop,
        }, h(ScrollJumpIcon, { toBottom: false })),
        h('button', {
          type: 'button',
          className: 'bpnd-scroll-jump-btn',
          title: t('scrollToBottom'),
          'aria-label': t('scrollToBottom'),
          disabled: state.atBottom,
          onClick: onBottom,
        }, h(ScrollJumpIcon, { toBottom: true })),
      )
    }

    /** Header chevron of a bottom pane: down when expanded, up when collapsed. */
    function PaneChevron({ collapsed }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      }, h('path', {
        d: collapsed ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /** Floppy-disk save button on a dirty document tab. */
    function FloppyIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M2.6 2.6h8.6l2.2 2.2v8.6H2.6z', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M5.1 2.6v3h4.6v-3', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.2, strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M4.8 9.2h6.4v4.2H4.8z', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.2, strokeLinejoin: 'round',
        }),
      )
    }

    /** Split-editor icon: a square frame with two vertical panes. */
    function SplitIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        width: 16, height: 16,
        style: { width: '15px', height: '15px' },
      },
        h('path', {
          d: 'M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z',
          fill: 'none', stroke: 'currentColor',
        }),
        h('path', {
          d: 'M8 1.5V14.5', fill: 'none', stroke: 'currentColor',
        }),
      )
    }

    /** Horizontal split icon: a square frame with two stacked panes. */
    function SplitDownIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        width: 16, height: 16,
        style: { width: '15px', height: '15px' },
      },
        h('path', {
          d: 'M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z',
          fill: 'none', stroke: 'currentColor',
        }),
        h('path', {
          d: 'M1.5 8H14.5', fill: 'none', stroke: 'currentColor',
        }),
      )
    }

    /** Magnifier for the document toolbar's find button. */
    function SearchIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.2em', height: '1.2em' },
      },
        h('circle', {
          cx: 6.6, cy: 6.6, r: 4.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
        }),
        h('line', {
          x1: 9.8, y1: 9.8, x2: 13.6, y2: 13.6, stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round',
        }),
      )
    }

    /** Disclosure chevron for the replace row. */
    function FindChevronIcon({ open = false }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.2em', height: '1.2em' },
      },
        h('path', {
          d: open ? 'M4 6.2 8 10.2l4-4' : 'M6.2 4 10.2 8l-4 4',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Large previous/next arrow for the find widget. */
    function FindArrowIcon({ down = false }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.35em', height: '1.35em' },
      },
        h('path', {
          d: down ? 'M8 3v9.5M4.2 8.7 8 12.5l3.8-3.8' : 'M8 13V3.5M4.2 7.3 8 3.5l3.8 3.8',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Small up/down chevron for the status-bar error widget. */
    function LintArrowIcon({ down = false }) {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: down ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.9,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** List glyph for the status-bar button that toggles the error panel. */
    function LintListIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1em', height: '1em' },
      },
        h('path', {
          d: 'M3 4.2h10M3 8h10M3 11.8h10',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
          strokeLinecap: 'round',
        }),
      )
    }

    /** Large close X for the find widget. */
    function FindCloseIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.35em', height: '1.35em' },
      },
        h('path', {
          d: 'M4 4l8 8M12 4l-8 8', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round',
        }),
      )
    }

    /** Replace the current match. */
    function ReplaceIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.3em', height: '1.3em' },
      },
        h('rect', {
          x: 2, y: 3.4, width: 5.6, height: 9.2, rx: 1.2,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
        }),
        h('path', {
          d: 'M8.8 8h4.4M11.2 6.1 13.3 8l-2.1 1.9', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** Replace every match. */
    function ReplaceAllIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
        style: { width: '1.3em', height: '1.3em' },
      },
        h('rect', {
          x: 1.6, y: 2.6, width: 5.2, height: 5.2, rx: 1.1,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.2,
        }),
        h('rect', {
          x: 3.8, y: 7.4, width: 5.2, height: 5.2, rx: 1.1,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.2,
        }),
        h('path', {
          d: 'M9.4 8h3.8M11.4 6.1 13.4 8l-2 1.9', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    /** One tree row, with an inline rename field while `editing`. */
    function Row({ node, path, depth, expanded, onToggle, onOpen, onContextMenu, editing, busy, onRenameCommit, onRenameCancel, dragging, dropTarget, dropCopy, cut, isSelected, onSelect, onSelectContext, onDragStartRow, onDragEndRow, onDragOverDir, onDragLeaveDir, onDropDir, theme = ICON_THEME_COLOR, dark = false, activeLevel = -1, activePath = '', size, onHover }) {
      const isDir = node.type === 'directory'
      const isOpen = expanded.has(path)
      // A dot entry is a hidden entry shown only while the setting is on.
      const muted = node.name.startsWith('.')
      const inputRef = useRef(null)
      const committing = useRef(false)

      useEffect(() => {
        if (!editing) return
        committing.current = false
        const input = inputRef.current
        if (input === null) return
        input.focus()
        const dot = node.name.lastIndexOf('.')
        const end = !isDir && dot > 0 ? dot : node.name.length
        input.setSelectionRange(0, end)
      }, [editing])

      useEffect(() => {
        if (!busy) committing.current = false
      }, [busy])

      const commit = (value) => {
        if (committing.current) return
        const name = value.trim()
        if (name === '' || name === node.name) {
          onRenameCancel()
          return
        }
        committing.current = true
        onRenameCommit(name)
      }

      return h('div', {
        className: 'bpnd-row' + (editing ? ' is-editing' : '') + (dragging ? ' is-drag' : '') + (dropTarget ? ' is-drop' : '') + (dropCopy ? ' is-drop-copy' : '') + (cut ? ' is-cut' : '') + (isSelected ? ' is-selected' : ''),
        style: { paddingLeft: `${(10 + depth * (theme === ICON_THEME_VSCODE ? 11 : 14)) / BASE_PX}em` },
        role: 'treeitem',
        'data-path': path,
        'data-kind': isDir ? 'folder' : 'file',
        title: isDir || size === undefined ? path : `${path} · ${formatBytes(size)}`,
        onMouseEnter: isDir ? undefined : () => onHover?.(path),
        'aria-expanded': isDir ? isOpen : undefined,
        tabIndex: editing ? -1 : 0,
        onDragOver: isDir
          ? (event) => {
            const effect = onDragOverDir?.(event)
            if (effect !== 'move' && effect !== 'copy') return
            event.preventDefault()
            event.dataTransfer.dropEffect = effect
          }
          : undefined,
        onDragLeave: isDir
          ? (event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
            onDragLeaveDir?.(event)
          }
          : undefined,
        onDrop: isDir
          ? (event) => {
            event.preventDefault()
            event.stopPropagation()
            onDropDir?.(event)
          }
          : undefined,
        onClick: (event) => {
          if (editing) return
          onSelect?.(event)
          if (event.shiftKey || event.ctrlKey || event.metaKey) return
          isDir ? onToggle(path) : onOpen(path)
        },
        onContextMenu: (event) => {
          if (editing) return
          event.preventDefault()
          event.stopPropagation()
          onSelectContext?.(path)
          onContextMenu?.(event, { kind: isDir ? 'folder' : 'file', path })
        },
        onKeyDown: (event) => {
          if (editing) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect?.(event)
            if (event.shiftKey || event.ctrlKey || event.metaKey) return
            isDir ? onToggle(path) : onOpen(path)
          }
        },
      },
        theme === ICON_THEME_VSCODE && depth > 0
          ? h('span', { className: 'bpnd-guides', 'aria-hidden': true },
            Array.from({ length: depth }, (_, level) => {
              const lit = level === activeLevel && activePath !== '' && path.startsWith(`${activePath}/`)
              return h('span', {
                className: lit ? 'bpnd-guide-line is-active' : 'bpnd-guide-line',
                style: { left: `${(10 + level * (theme === ICON_THEME_VSCODE ? 11 : 14)) / BASE_PX}em` },
              })
            }))
          : null,
        isDir ? h('span', {
          className: 'bpnd-chev',
          style: isContrastTheme(theme) ? { color: 'inherit' } : undefined,
        }, h(Chevron, { open: isOpen, theme, dark }))
          : (theme === ICON_THEME_VSCODE ? null : h('span', { className: 'bpnd-chev is-empty' })),
        h('span', {
          className: 'bpnd-row-drag' + (theme === ICON_THEME_VSCODE ? ' is-seti' : ''),
          draggable: !editing,
          onDragStart: (event) => {
            if (editing) return
            onDragStartRow?.(event)
          },
          onDragEnd: () => onDragEndRow?.(),
        },
          isDir
            ? (theme === ICON_THEME_VSCODE ? null : h(FolderIcon, { dim: muted, theme, dark }))
            : h(PageIcon, { name: node.name, dim: muted, theme, dark }),
          editing
            ? h('input', {
              ref: inputRef,
              className: 'bpnd-rename',
              defaultValue: node.name,
              disabled: busy,
              spellCheck: false,
              'aria-label': node.name,
              onClick: (event) => event.stopPropagation(),
              onMouseDown: (event) => event.stopPropagation(),
              onKeyDown: (event) => {
                event.stopPropagation()
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commit(event.currentTarget.value)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  committing.current = true
                  onRenameCancel()
                }
              },
              onBlur: (event) => {
                if (busy) return
                commit(event.currentTarget.value)
              },
            })
            : h('span', {
              className: 'bpnd-name',
              style: muted ? { opacity: hiddenEntryOpacity(theme) } : undefined,
            }, node.name),
        ),
      )
    }

    /** A transient inline row for creating one file or folder. */
    function CreateRow({ kind, depth, defaultName, busy, onCommit, onCancel, theme = ICON_THEME_COLOR, dark = false, rowClass = 'bpnd-row is-editing' }) {
      const inputRef = useRef(null)
      const committing = useRef(false)

      useEffect(() => {
        committing.current = false
        const input = inputRef.current
        if (input === null) return
        input.focus()
        input.select()
      }, [])

      useEffect(() => {
        if (!busy) committing.current = false
      }, [busy])

      const commit = (value) => {
        if (committing.current) return
        const name = value.trim()
        if (name === '') {
          onCancel()
          return
        }
        committing.current = true
        onCommit(name)
      }

      return h('div', {
        className: rowClass,
        style: { paddingLeft: `${(10 + depth * (theme === ICON_THEME_VSCODE ? 11 : 14)) / BASE_PX}em` },
        role: 'treeitem',
      },
        h('span', { className: 'bpnd-chev is-empty' }),
        kind === 'folder'
          ? (theme === ICON_THEME_VSCODE ? null : h(FolderIcon, { theme, dark }))
          : h(PageIcon, { name: defaultName, theme, dark }),
        h('input', {
          ref: inputRef,
          className: 'bpnd-rename',
          defaultValue: defaultName,
          disabled: busy,
          spellCheck: false,
          'aria-label': defaultName,
          onClick: (event) => event.stopPropagation(),
          onMouseDown: (event) => event.stopPropagation(),
          onKeyDown: (event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              commit(event.currentTarget.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              committing.current = true
              onCancel()
            }
          },
          onBlur: (event) => {
            if (busy) return
            commit(event.currentTarget.value)
          },
        }),
      )
    }

    /** The workspace tree: lazy listings plus one change watch per expanded folder. */
    /** Timeout for the attached-folder host calls: listing one folder. */
    const ATTACH_TIMEOUT = 15000

    /** Join a directory and a child name the way the Host reads it. */
    function joinFsPath(dir, name) {
      return `${String(dir).replace(/[\\/]+$/u, '')}/${name}`
    }

    /** Join a child to an attached local-folder path, keeping Windows separators. */
    function joinAttachedPath(dir, name) {
      const raw = String(dir)
      const base = raw.replace(/[\\/]+$/u, '')
      const windows = raw.includes('\\') || /^[A-Za-z]:(?:[\\/]|$)/u.test(raw)
      return `${base}${windows ? '\\' : '/'}${name}`
    }

    /** UTF-8 text as base64 for the terminal input bridge. */
    function base64OfText(value) {
      const bytes = new TextEncoder().encode(String(value))
      let binary = ''
      for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
      }
      return btoa(binary)
    }

    /** Keep only the fields the Host returns for one attached root. */
    function rootEntry(item) {
      return {
        id: item.id,
        alias: item.alias,
        path: item.path,
        writable: item.writable === true,
        available: item.available !== false,
      }
    }

    /** Native drag payload used to copy between the local and SSH trees. */
    const COPY_MIME_LOCAL = 'application/x-bpnd-copy-local'
    const COPY_MIME_SSH = 'application/x-bpnd-copy-ssh'

    function setCopyPayload(event, payload) {
      try {
        const mime = payload.kind === 'ssh' ? COPY_MIME_SSH : COPY_MIME_LOCAL
        event.dataTransfer?.setData(mime, JSON.stringify(payload))
      } catch { /* a native drag may be unavailable */ }
    }

    function readCopyPayload(event) {
      try {
        const types = Array.from(event.dataTransfer?.types ?? [])
        for (const mime of [COPY_MIME_SSH, COPY_MIME_LOCAL]) {
          if (!types.includes(mime)) continue
          const raw = event.dataTransfer.getData(mime)
          if (typeof raw !== 'string' || raw === '') continue
          const value = JSON.parse(raw)
          if (value === null || typeof value !== 'object') continue
          if (value.kind === 'local' && typeof value.path === 'string') return value
          if (value.kind === 'ssh' && typeof value.connectionId === 'string' && typeof value.path === 'string') return value
        }
      } catch { /* not our payload */ }
      return null
    }

    /** During dragover the browser may hide the data but still list its type. */
    function hasCopyType(event, kind) {
      try {
        const types = Array.from(event.dataTransfer?.types ?? [])
        return types.includes(kind === 'ssh' ? COPY_MIME_SSH : COPY_MIME_LOCAL)
      } catch {
        return false
      }
    }

    /** Document path of one remote SSH file. */
    function sshPathOf(connectionId, path) {
      return `ssh://${connectionId}/${path}`
    }

    /** Parse an SSH document path; null for a local path. */
    function parseSshPath(path) {
      const match = /^ssh:\/\/([^/]+)\/([\s\S]*)$/u.exec(String(path))
      return match === null ? null : { connectionId: match[1], path: match[2] }
    }

    /** Display name of an attached root: its real last segment, case preserved. */
    function displayNameOf(path) {
      const parts = String(path).split(/[\\/]+/u).filter((part) => part !== '')
      return parts.length > 0 ? parts[parts.length - 1] : String(path)
    }

    /** Whether two listings look the same (names and kinds). */
    function sameEntries(left, right) {
      if (left === undefined || right === undefined) return false
      if (left.length !== right.length) return false
      for (let index = 0; index < left.length; index += 1) {
        if (left[index].name !== right[index].name || left[index].kind !== right[index].kind) return false
      }
      return true
    }

    /** Reason key for a refused attach or list call. */
    function attachErrorKey(code) {
      switch (code) {
        case 'invalid-path': return 'attachInvalidPath'
        case 'not-found': return 'attachNotFound'
        case 'not-directory': return 'attachNotDirectory'
        case 'nested': return 'attachNested'
        case 'duplicate': return 'attachDuplicate'
        case 'duplicate-alias': return 'attachDuplicateAlias'
        case 'unavailable': return 'attachUnavailable'
        default: return 'attachFailed'
      }
    }

    /**
     * Attached folders under the workspace tree (M9). The Host keeps the list
     * per project in its profile store, validates it and mirrors the canonical
     * paths, so this component only renders and reads folders through the Host
     * command.
     */
    function AttachedFolders({ sessionId, remote, t, dark, iconTheme, attachSerial, onOpen, onReferenceDrag, renameDocs, forgetDocs }) {
      const [roots, setRoots] = useState([])
      const [expanded, setExpanded] = useState(() => new Set())
      const [children, setChildren] = useState(() => new Map())
      const [attaching, setAttaching] = useState(false)
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [hint, setHint] = useState('')
      const [rootMenu, setRootMenu] = useState(null)
      const rootMenuRef = useRef(null)
      const [detachDialog, setDetachDialog] = useState(null)
      const [creating, setCreating] = useState(null)
      const [renaming, setRenaming] = useState(null)
      const [deleteDialog, setDeleteDialog] = useState(null)
      const [clipboard, setClipboard] = useState(null)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      useEffect(() => {
        publishAttachedRoots(roots)
      }, [roots])

      // The Host owns the list in a profile file, so a restart and a new port
      // keep the attached folders. This call also refreshes writable grants.
      useEffect(() => {
        let cancelled = false
        void (async () => {
          const result = await runFileAction(remote, sessionId, { action: 'roots' }, ATTACH_TIMEOUT)
          if (cancelled || !alive.current || !result?.ok) return
          try {
            const data = JSON.parse(result.text)
            if (Array.isArray(data.roots)) setRoots(data.roots.map(rootEntry))
          } catch { /* keep the empty list */ }
        })()
        return () => { cancelled = true }
      }, [remote, sessionId])

      // Drop cached listings of folders that are no longer attached, so a
      // detached and re-attached folder is always read fresh.
      useEffect(() => {
        const paths = roots.map((root) => root.path)
        if (paths.length === 0) return
        for (const dir of [...children.keys()]) {
          if (!paths.some((path) => dir === path || dir.startsWith(`${path}/`) || dir.startsWith(`${path}\\`))) {
            setChildren((prev) => {
              const next = new Map(prev)
              next.delete(dir)
              return next
            })
          }
        }
      }, [roots, children])

      /** Persist the list through the Host and mirror what it accepted. */
      const persist = useCallback(async (list) => {
        const payload = list.map(({ id, alias, path, writable }) => ({ id, alias, path, writable }))
        const result = await runFileAction(remote, sessionId, { action: 'roots-sync', roots: payload }, ATTACH_TIMEOUT)
        if (!result?.ok) {
        setError(attachErrorKey(result?.code))
          return false
        }
        let data
        try {
          data = JSON.parse(result.text)
        } catch {
          data = null
        }
        if (data === null || !Array.isArray(data.roots)) {
          setError('attachFailed')
          return false
        }
        if (Array.isArray(data.errors) && data.errors.length > 0) {
          setError('attachNested')
        } else {
          setError('')
        }
        setRoots(data.roots.map(rootEntry))
        return true
      }, [remote, sessionId, t])

      const fetchDir = useCallback(async (dir) => {
        const result = await runFileAction(remote, sessionId, { action: 'list', path: dir }, ATTACH_TIMEOUT)
        if (!result?.ok) return undefined
        try {
          const data = JSON.parse(result.text)
          return Array.isArray(data.entries) ? data.entries : []
        } catch {
          return undefined
        }
      }, [remote, sessionId])

      const applyDir = useCallback((dir, entries) => {
        setChildren((prev) => {
          const before = prev.get(dir)
          if (before !== undefined && sameEntries(before, entries)) return prev
          const next = new Map(prev)
          next.set(dir, entries)
          return next
        })
      }, [])

      const loadDir = useCallback(async (dir) => {
        const entries = await fetchDir(dir)
        if (!alive.current) return
        if (entries === undefined) {
          setError('error')
          return
        }
        applyDir(dir, entries)
      }, [fetchDir, applyDir, t])

      // Attached roots are permanent top-level sections: always shown and
      // always expanded. Their direct children are the first collapsible level.
      useEffect(() => {
        for (const root of roots) void loadDir(root.path)
      }, [roots, loadDir])

      const toggle = (dir) => {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(dir)) next.delete(dir)
          else {
            next.add(dir)
            // Always re-read on expand: external folders have no change feed,
            // so the cached listing may be stale (new files, other programs).
            void loadDir(dir)
          }
          return next
        })
      }

      /** Drop cached listings under one root and re-read its visible head. */
      const refreshRoot = (root) => {
        setRootMenu(null)
        setChildren((prev) => {
          const next = new Map(prev)
          for (const dir of [...next.keys()]) {
            if (dir === root.path || dir.startsWith(`${root.path}/`) || dir.startsWith(`${root.path}\\`)) {
              next.delete(dir)
            }
          }
          return next
        })
        const dirs = new Set([root.path, ...expanded])
        for (const dir of dirs) {
          if (dir === root.path || dir.startsWith(`${root.path}/`) || dir.startsWith(`${root.path}\\`)) {
            void loadDir(dir)
          }
        }
      }

      // Live updates for attached folders: the HTTP bridge keeps these reads
      // out of the session log, so a short poll is cheap and silent. Skip it
      // entirely when the bridge is unavailable (the command fallback logs).
      useEffect(() => {
        const dirs = [...new Set([...roots.map((root) => root.path), ...expanded])].slice(0, 40)
        if (dirs.length === 0) return undefined
        let cancelled = false
        let timer
        const schedule = () => {
          if (!cancelled) timer = setTimeout(() => { void tick() }, 800)
        }
        const tick = async () => {
          if (cancelled) return
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            schedule()
            return
          }
          const token = await bridgeTokenValue()
          if (token === undefined) {
            schedule()
            return
          }
          for (const dir of dirs) {
            if (cancelled) return
            const entries = await bridgeAction(sessionId, { action: 'list', path: dir }, ATTACH_TIMEOUT)
            if (cancelled) return
            if (entries?.ok === true) {
              try {
                const data = JSON.parse(entries.text)
                if (Array.isArray(data.entries)) applyDir(dir, data.entries)
              } catch { /* keep the previous listing */ }
            }
          }
          schedule()
        }
        schedule()
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [roots, expanded, sessionId, applyDir])

      const attach = async (value) => {
        const path = String(value ?? draft).trim().replace(/^"(.*)"$/u, '$1')
        if (path === '') {
          setAttaching(false)
          return
        }
        setHint('')
        setError('')
        setBusy(true)
        const result = await runFileAction(remote, sessionId, { action: 'attach', path }, ATTACH_TIMEOUT)
        setBusy(false)
        if (!alive.current) return
        if (!result?.ok) {
        setError(attachErrorKey(result?.code))
          return
        }
        let entry
        try {
          entry = JSON.parse(result.text).root
        } catch {
          entry = undefined
        }
        if (entry === undefined) {
        setError('attachFailed')
          return
        }
        setDraft('')
        setAttaching(false)
        await persist([...roots, entry])
      }

      /** Ask the Host for its native folder chooser; fall back to the field. */
      const pickFolder = async () => {
        setError('')
        setHint('')
        setBusy(true)
        const result = await runFileAction(remote, sessionId, { action: 'pick' }, 130000)
        if (!alive.current) return
        setBusy(false)
        if (!result?.ok) {
          if (result?.code === 'pick-cancelled') return
          // Any other refusal (an old Host without the action, a browse-only
          // backend, or a broken dialog) leaves the manual field, never a dead end.
          setAttaching(true)
          const code = result?.code
          const unavailable = code === 'unsupported' || code === 'unavailable'
            || code === 'invalid-name' || code === 'invalid-request' || code === 'request-failed'
        setHint(unavailable ? 'attachPickerUnavailable' : 'attachPickerFailed')
          return
        }
        let path = null
        try {
          path = JSON.parse(result.text).path
        } catch {
          path = null
        }
        if (typeof path === 'string' && path !== '') await attach(path)
      }

      const detach = async (id) => {
        await persist(roots.filter((root) => root.id !== id))
      }

      /** Flip the write permission of one root and mirror it to the Host. */
      const toggleWritable = async (id) => {
        setRootMenu(null)
        const next = roots.map((root) => (
          root.id === id ? { ...root, writable: !root.writable } : root
        ))
        await persist(next)
      }

      const openAttachedMenu = (event, root, path, isDir, name, isRoot = false) => {
        event.preventDefault()
        event.stopPropagation()
        setRootMenu({
          rootId: root.id,
          id: root.id,
          alias: root.alias,
          name,
          path,
          isDir,
          isRoot,
          writable: root.writable === true,
          x: event.clientX,
          y: event.clientY,
        })
      }

      const startAttachedReferenceDrag = (event, path, isDir) => {
        event.stopPropagation()
        const token = attachedReferenceToken(path, isDir)
        event.dataTransfer.effectAllowed = 'copy'
        if (token !== null) event.dataTransfer.setData('text/plain', token)
        if (typeof onReferenceDrag === 'function') {
          onReferenceDrag([{ path, kind: isDir ? 'folder' : 'file' }])
        }
      }

      const startAttachedCreate = (root, kind, dir) => {
        setRootMenu(null)
        if (dir !== root.path) setExpanded((prev) => new Set(prev).add(dir))
        if (children.get(dir) === undefined) void loadDir(dir)
        setCreating({ rootId: root.id, dir, kind, busy: false, error: '' })
      }

      const submitAttachedCreate = async (name) => {
        if (creating === null || creating.busy) return
        const nextName = String(name ?? '').trim()
        if (nextName === '') {
          setCreating((prev) => prev === null ? prev : { ...prev, error: 'invalidName' })
          return
        }
        const current = creating
        setCreating((prev) => prev === null ? prev : { ...prev, busy: true, error: '' })
        const result = await runFileAction(remote, sessionId, {
          kind: current.kind,
          name: nextName,
          dir: current.dir,
        }, ATTACH_TIMEOUT)
        if (!result?.ok) {
          setCreating((prev) => prev === null ? prev : {
            ...prev,
            busy: false,
            error: createErrorKey(result?.code),
          })
          return
        }
        setCreating(null)
        await loadDir(current.dir)
      }

      const submitAttachedRename = async (name) => {
        if (renaming === null || renaming.busy) return
        const nextName = String(name ?? '').trim()
        if (nextName === '') {
          setRenaming((prev) => prev === null ? prev : { ...prev, error: 'invalidName' })
          return
        }
        const current = renaming
        setRenaming((prev) => prev === null ? prev : { ...prev, busy: true, error: '' })
        const result = await runFileAction(remote, sessionId, {
          action: 'rename',
          path: current.path,
          name: nextName,
        }, ATTACH_TIMEOUT)
        if (!result?.ok) {
          setRenaming((prev) => prev === null ? prev : {
            ...prev,
            busy: false,
            error: renameErrorKey(result?.code),
          })
          return
        }
        setRenaming(null)
        const cut = Math.max(current.path.lastIndexOf('/'), current.path.lastIndexOf('\\'))
        const renamed = cut > 0 ? joinAttachedPath(current.path.slice(0, cut), nextName) : current.path
        if (typeof renameDocs === 'function') renameDocs(current.path, renamed)
        const root = roots.find((entry) => entry.id === current.rootId)
        if (root !== undefined) refreshRoot(root)
      }

      const beginAttachedDelete = (root, menu) => {
        setRootMenu(null)
        setDeleteDialog({
          rootId: root.id,
          path: menu.path,
          name: menu.name,
          busy: false,
          error: '',
        })
      }

      const confirmAttachedDelete = async () => {
        if (deleteDialog === null || deleteDialog.busy) return
        const current = deleteDialog
        setDeleteDialog((prev) => prev === null ? prev : { ...prev, busy: true, error: '' })
        const result = await runFileAction(remote, sessionId, { action: 'delete', path: current.path }, ATTACH_TIMEOUT)
        if (!result?.ok) {
          setDeleteDialog((prev) => prev === null ? prev : {
            ...prev,
            busy: false,
            error: deleteErrorKey(result?.code),
          })
          return
        }
        setDeleteDialog(null)
        if (typeof forgetDocs === 'function') forgetDocs(current.path)
        const root = roots.find((entry) => entry.id === current.rootId)
        if (root !== undefined) refreshRoot(root)
      }

      const pasteAttached = async (root, dir) => {
        setRootMenu(null)
        if (clipboard === null || clipboard.rootId !== root.id || !root.writable) return
        const result = await runFileAction(remote, sessionId, {
          action: 'paste',
          mode: clipboard.mode,
          path: clipboard.path,
          dir,
          onExists: 'rename',
        }, ATTACH_TIMEOUT)
        if (!result?.ok) {
          setError(pasteErrorKey(result?.code))
          return
        }
        if (clipboard.mode === 'cut') setClipboard(null)
        refreshRoot(root)
        if (expanded.has(dir)) void loadDir(dir)
      }

      // The tree menu asks for a chooser by bumping this serial; the picker
      // itself lives here because the chosen folder is attached by this block.
      useEffect(() => {
        if (attachSerial > 0) void pickFolder()
      }, [attachSerial])

      // Right-click menu of one attached folder: only "detach", deliberately
      // not a permanent × button on the row.
      useEffect(() => {
        if (rootMenu === null) return undefined
        const onMouseDown = (event) => {
          if (rootMenuRef.current !== null && !rootMenuRef.current.contains(event.target)) setRootMenu(null)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setRootMenu(null)
        }
        document.addEventListener('mousedown', onMouseDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onMouseDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [rootMenu])
      useLayoutEffect(() => {
        if (rootMenu === null) return
        const node = rootMenuRef.current
        if (node === null) return
        const next = clampPopupToPanel(node, rootMenu.x, rootMenu.y)
        if (next.x !== rootMenu.x || next.y !== rootMenu.y) {
          setRootMenu((current) => current === null ? current : { ...current, ...next })
        }
      }, [rootMenu])

      // Detaching is confirmed first: the folder can be restored only by
      // attaching it again, so a stray click must not do it.
      useEffect(() => {
        if (detachDialog === null) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setDetachDialog(null)
        }
        document.addEventListener('keydown', onKeyDown)
        return () => { document.removeEventListener('keydown', onKeyDown) }
      }, [detachDialog])

      useEffect(() => {
        if (deleteDialog === null) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            setDeleteDialog((dialog) => dialog === null || dialog.busy ? dialog : null)
          }
        }
        document.addEventListener('keydown', onKeyDown)
        return () => { document.removeEventListener('keydown', onKeyDown) }
      }, [deleteDialog])

      // The workspace tree owns the theme rules: VS Code draws files with Seti
      // glyphs and folders without a glyph, the other themes draw both.
      // Attached rows follow the same rules so the two lists never diverge.
      const chevronFor = (isDir, isOpen) => {
        if (!isDir) {
          return iconTheme === ICON_THEME_VSCODE
            ? null
            : h('span', { className: 'bpnd-att-chev is-empty' })
        }
        return h('span', { className: 'bpnd-att-chev' }, h(Chevron, { open: isOpen, theme: iconTheme, dark }))
      }

      const iconFor = (name, isDir, dim = false) => {
        const node = isDir
          ? (iconTheme === ICON_THEME_VSCODE ? null : h(FolderIcon, { dim, theme: iconTheme, dark }))
          : h(PageIcon, { name, dim, theme: iconTheme, dark })
        return node === null ? null : h('span', { className: 'bpnd-att-icon' }, node)
      }

      const renderEntries = (root, dir, depth) => {
        const entries = children.get(dir)
        const indent = (level) => pxEm(10 + level * (iconTheme === ICON_THEME_VSCODE ? 11 : 14))
        const pendingCreate = creating !== null && creating.rootId === root.id && creating.dir === dir
        const createRow = pendingCreate ? h(CreateRow, {
          key: `attach-create:${root.id}:${dir}:${creating.kind}`,
          kind: creating.kind,
          depth,
          defaultName: uniqueEntryName(creating.kind === 'folder' ? t('newFolder') : t('newFile'), entries ?? []),
          busy: creating.busy,
          onCommit: (name) => { void submitAttachedCreate(name) },
          onCancel: () => { if (!creating.busy) setCreating(null) },
          theme: iconTheme,
          dark,
          rowClass: 'bpnd-att-row is-editing',
        }) : null
        if (entries === undefined) return createRow === null ? null : [createRow]
        const rows = []
        if (createRow !== null) rows.push(createRow)
        if (pendingCreate && creating.error !== '') {
          rows.push(h('div', {
            key: `attach-create-error:${root.id}:${dir}`,
            className: 'bpnd-att-note is-error',
            style: { paddingLeft: indent(depth) },
          }, uiText(t, creating.error)))
        }
        if (entries.length === 0 && createRow === null) {
          rows.push(h('div', {
            key: `${dir}::empty`,
            className: 'bpnd-att-note',
            style: { paddingLeft: indent(depth) },
          }, t('emptyFolder')))
        }
        for (const entry of entries) {
          const path = joinAttachedPath(dir, entry.name)
          const isDir = entry.kind === 'folder'
          const isOpen = expanded.has(path)
          const hidden = entry.name.startsWith('.')
          if (renaming !== null && renaming.rootId === root.id && renaming.path === path) {
            rows.push(h(CreateRow, {
              key: `attach-rename:${root.id}:${path}`,
              kind: isDir ? 'folder' : 'file',
              depth,
              defaultName: renaming.name,
              busy: renaming.busy,
              onCommit: (name) => { void submitAttachedRename(name) },
              onCancel: () => { if (!renaming.busy) setRenaming(null) },
              theme: iconTheme,
              dark,
              rowClass: 'bpnd-att-row is-editing',
            }))
            if (renaming.error !== '') {
              rows.push(h('div', {
                key: `attach-rename-error:${root.id}:${path}`,
                className: 'bpnd-att-note is-error',
                style: { paddingLeft: indent(depth) },
              }, uiText(t, renaming.error)))
            }
            continue
          }
          rows.push(h(React.Fragment, { key: path },
            h('div', {
              className: 'bpnd-att-row',
              style: { paddingLeft: indent(depth) },
              title: path,
              role: isDir ? 'treeitem' : undefined,
              'aria-expanded': isDir ? isOpen : undefined,
              draggable: true,
              onDragStart: (event) => startAttachedReferenceDrag(event, path, isDir),
              onClick: isDir ? () => toggle(path) : () => onOpen?.(path),
              onContextMenu: (event) => openAttachedMenu(event, root, path, isDir, entry.name, false),
            },
              iconTheme === ICON_THEME_VSCODE && depth > 0
                ? h('span', { className: 'bpnd-guides', 'aria-hidden': true },
                  Array.from({ length: depth }, (_, level) => h('span', {
                    key: level,
                    className: 'bpnd-guide-line',
                    style: { left: `${(10 + level * 11) / BASE_PX}em` },
                  })))
                : null,
              chevronFor(isDir, isOpen),
              iconFor(entry.name, isDir, hidden),
              h('span', {
                className: 'bpnd-att-name',
                style: hidden ? { opacity: hiddenEntryOpacity(iconTheme) } : undefined,
              }, entry.name),
            ),
            isDir && isOpen ? renderEntries(root, path, depth + 1) : null,
          ))
        }
        return rows
      }


      const hasContent = roots.length > 0 || attaching || error !== '' || hint !== ''
      if (!hasContent) return null

      return h('div', {
        className: 'bpnd-attached',
        onContextMenu: (event) => event.stopPropagation(),
        onMouseDown: (event) => event.stopPropagation(),
        onDragOver: (event) => event.stopPropagation(),
        onDragLeave: (event) => event.stopPropagation(),
        onDrop: (event) => event.stopPropagation(),
      },
        roots.map((root) => {
          return h('div', { key: root.id, className: 'bpnd-attached-root' },
            h('div', { className: 'bpnd-att-sep', role: 'separator' }),
            h('div', {
              className: 'bpnd-att-row is-root',
              style: { paddingLeft: pxEm(10), cursor: 'default' },
              title: root.path,
              role: 'treeitem',
              'aria-expanded': true,
              draggable: true,
              onDragStart: (event) => startAttachedReferenceDrag(event, root.path, true),
              onContextMenu: (event) => openAttachedMenu(event, root, root.path, true, displayNameOf(root.path), true),
            },
              h('span', { className: 'bpnd-att-icon' },
                h(AttachedFolderIcon, { theme: iconTheme, dark })),
              h('span', { className: 'bpnd-att-name' }, displayNameOf(root.path)),
              h('span', {
                className: 'bpnd-att-badge' + (root.writable ? ' is-writable' : ''),
                title: root.writable ? t('attachWritableHint') : t('attachReadOnlyHint'),
              }, root.writable ? t('attachWritable') : t('readOnly')),
              h('div', {
                className: 'bpnd-tool-btns',
                onClick: (event) => event.stopPropagation(),
              },
                h('button', {
                  type: 'button',
                  className: 'bpnd-menu-btn',
                  title: root.writable ? t('newFile') : t('readOnly'),
                  'aria-label': t('newFile'),
                  disabled: !root.writable,
                  onClick: (event) => {
                    event.stopPropagation()
                    startAttachedCreate(root, 'file', root.path)
                  },
                }, h(NewFileIcon)),
                h('button', {
                  type: 'button',
                  className: 'bpnd-menu-btn',
                  title: root.writable ? t('newFolder') : t('readOnly'),
                  'aria-label': t('newFolder'),
                  disabled: !root.writable,
                  onClick: (event) => {
                    event.stopPropagation()
                    startAttachedCreate(root, 'folder', root.path)
                  },
                }, h(NewFolderIcon)),
                h('button', {
                  type: 'button',
                  className: 'bpnd-menu-btn',
                  title: t('refresh'),
                  'aria-label': t('refresh'),
                  onClick: (event) => {
                    event.stopPropagation()
                    refreshRoot(root)
                  },
                }, h(RefreshIcon)),
                h('button', {
                  type: 'button',
                  className: 'bpnd-menu-btn',
                  title: t('collapseAll'),
                  'aria-label': t('collapseAll'),
                  onClick: (event) => {
                    event.stopPropagation()
                    setExpanded((prev) => {
                      const next = new Set(prev)
                      for (const path of [...next]) {
                        if (path !== root.path
                          && (path.startsWith(`${root.path}/`) || path.startsWith(`${root.path}\\`))) {
                          next.delete(path)
                        }
                      }
                      return next
                    })
                  },
                }, h(CollapseIcon)),
              ),
            ),
            renderEntries(root, root.path, 0),
            h('div', { className: 'bpnd-tail bpnd-att-tail' }),
          )
        }),
        attaching || error !== '' || hint !== '' ? h(React.Fragment, null,
          h('div', { className: 'bpnd-att-sep', role: 'separator' }),
          attaching ? h('div', { className: 'bpnd-att-form' },
            h('input', {
              className: 'bpnd-att-input',
              autoFocus: true,
              spellCheck: false,
              placeholder: t('attachPlaceholder'),
              value: draft,
              disabled: busy,
              onChange: (event) => setDraft(event.currentTarget.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void attach()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setDraft('')
                  setAttaching(false)
                }
              },
            }),
          ) : null,
          error === '' ? null : h('div', { className: 'bpnd-att-error' }, uiText(t, error)),
          hint === '' ? null : h('div', { className: 'bpnd-att-hint' }, uiText(t, hint)),
        ) : null,
        rootMenu === null ? null : (() => {
          const root = roots.find((entry) => entry.id === rootMenu.rootId)
          if (root === undefined) return null
          const writable = root.writable === true
          const isDir = rootMenu.isDir === true
          const canPaste = isDir && writable && clipboard !== null && clipboard.rootId === root.id
          const disabledTitle = writable ? undefined : t('readOnly')
          const copyItem = () => {
            setRootMenu(null)
            setClipboard({
              mode: 'copy',
              rootId: root.id,
              path: rootMenu.path,
              name: rootMenu.name,
            })
          }
          const cutItem = () => {
            setRootMenu(null)
            setClipboard({
              mode: 'cut',
              rootId: root.id,
              path: rootMenu.path,
              name: rootMenu.name,
            })
          }
          return h('div', {
            ref: rootMenuRef,
            className: 'bpnd-menu bpnd-ctx-menu',
            role: 'menu',
            style: { left: `${rootMenu.x}px`, top: `${rootMenu.y}px` },
          },
            isDir ? h(React.Fragment, null,
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                title: disabledTitle,
                disabled: !writable,
                onClick: () => {
                  if (writable) startAttachedCreate(root, 'file', rootMenu.path)
                },
              }, t('newFile')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                title: disabledTitle,
                disabled: !writable,
                onClick: () => {
                  if (writable) startAttachedCreate(root, 'folder', rootMenu.path)
                },
              }, t('newFolder')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                title: canPaste ? undefined : disabledTitle,
                disabled: !canPaste,
                onClick: () => { void pasteAttached(root, rootMenu.path) },
              }, t('paste')),
            ) : null,
            isDir && !rootMenu.isRoot ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
            !rootMenu.isRoot ? h(React.Fragment, null,
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: copyItem,
              }, t('copy')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                title: disabledTitle,
                disabled: !writable,
                onClick: cutItem,
              }, t('cut')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                title: disabledTitle,
                disabled: !writable,
                onClick: () => {
                  setRootMenu(null)
                  setRenaming({
                    rootId: root.id,
                    path: rootMenu.path,
                    name: rootMenu.name,
                    busy: false,
                    error: '',
                  })
                },
              }, t('rename')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                title: disabledTitle,
                disabled: !writable,
                onClick: () => beginAttachedDelete(root, rootMenu),
              }, t('delete')),
            ) : null,
            isDir && rootMenu.isRoot ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
            rootMenu.isRoot ? h(React.Fragment, null,
              h('button', {
                type: 'button', role: 'menuitemcheckbox',
                'aria-checked': writable,
                className: 'bpnd-menu-item',
                onClick: () => { void toggleWritable(rootMenu.id) },
              },
                h('span', null, t('attachAllowWrite')),
                h('span', { className: 'bpnd-menu-check bpnd-menu-check-after' }, writable ? '✓' : ''),
              ),
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const menuRoot = roots.find((entry) => entry.id === rootMenu.rootId)
                  if (menuRoot === undefined) setRootMenu(null)
                  else refreshRoot(menuRoot)
                },
              },
                t('refresh')),
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const menu = rootMenu
                  setRootMenu(null)
                  setDetachDialog({ id: menu.id, name: menu.name })
                },
              }, t('attachDetach')),
            ) : null,
          )
        })(),
        detachDialog === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('detachTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, detachDialog.name),
            h('div', { className: 'bpnd-dialog-warning' }, t('detachWarning')),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-danger',
                onClick: () => {
                  const id = detachDialog.id
                  setDetachDialog(null)
                  void detach(id)
                },
              }, t('detachConfirm')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn',
                onClick: () => setDetachDialog(null),
              }, t('cancel')),
            ),
          ),
        ),
        deleteDialog === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('deleteTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, deleteDialog.path),
            h('div', { className: 'bpnd-dialog-warning' }, t('sshEntryDeleteText')),
            deleteDialog.error === '' ? null : h('div', { className: 'bpnd-dialog-warning' }, uiText(t, deleteDialog.error)),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-danger',
                disabled: deleteDialog.busy,
                onClick: () => { void confirmAttachedDelete() },
              }, t('delete')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn',
                disabled: deleteDialog.busy,
                onClick: () => setDeleteDialog(null),
              }, t('cancel')),
            ),
          ),
        ),
      )
    }

    /**
     * One explicitly attached SSH root. The parent SshFolders owns the list of
     * workspace bindings; this component owns only one session tree.
     */
    function SshSession({ sessionId, remote, binding, connection, t, dark, iconTheme, showHidden, onShowHiddenChange, refreshSerial, onOpen, onCrossDrop, onOpenTerminal, onDetached, onDetach, onReferenceDrag, openDocsUnder, forgetDocs, renameDocs, restoreSsh, sshClipboard, onSshClipboard, onSshPaste }) {
      const restoredTree = useRef(null)
      const sshTreePersistReady = useRef(false)
      if (restoredTree.current === null) {
        const saved = restoreSsh !== undefined && restoreSsh !== null
          && restoreSsh[`sshTree:${binding.connectionId}`] !== undefined
          ? normalizeSshTreeState(restoreSsh[`sshTree:${binding.connectionId}`])
          : loadSshTreeState(sessionId, binding.connectionId)
        restoredTree.current = saved
      }
      const [expanded, setExpanded] = useState(() => new Set(restoredTree.current.expanded
        .map((path) => `${binding.connectionId}\u0000${path}`)))
      const [children, setChildren] = useState(() => new Map())
      const [rootPath, setRootPath] = useState(() => restoredTree.current.rootPath)
      const [homePath, setHomePath] = useState('')
      const [homePlatform, setHomePlatform] = useState('')
      const [windowsDrives, setWindowsDrives] = useState([])
      const [activePath, setActivePath] = useState('')
      const [error, setError] = useState('')
      const [detachOpen, setDetachOpen] = useState(false)
      const [dropTarget, setDropTarget] = useState(null)
      const [menu, setMenu] = useState(null)
      const sshMenuRef = useRef(null)
      const [edit, setEdit] = useState(null)
      const [removeTargets, setRemoveTargets] = useState(null)
      const [selected, setSelected] = useState(() => new Set())
      const [selectAnchor, setSelectAnchor] = useState('')
      const alive = useRef(true)
      /** True once the root listing of this mount has been requested. */
      const rootLoaded = useRef(false)
      /** Latest "reload every listed folder" closure for timers and the header. */
      const reloadRef = useRef(() => {})
      /** True while a background or manual tree reload is still running. */
      const reloadingRef = useRef(false)
      const id = binding.connectionId
      const connected = connection !== null && connection.state === 'connected'
      const connectionState = connection === null ? '' : connection.state
      const debugConnectionState = useRef(connectionState)
      debugConnectionState.current = connectionState
      useEffect(() => {
        clientDebugLog('ui.ssh-session.mount', {
          connectionId: binding.connectionId,
          connectionState: debugConnectionState.current,
        }, 'debug', true)
        return () => {
          clientDebugLog('ui.ssh-session.unmount', {
            connectionId: binding.connectionId,
            connectionState: debugConnectionState.current,
          }, 'debug', true)
        }
      }, [binding.connectionId])
      const sshStatusText = t(
        connectionState === 'connected' ? 'sshConnected'
          : connectionState === 'connecting' ? 'sshConnecting'
            : connectionState === 'reconnecting' ? 'sshReconnecting'
              : connectionState === 'auth-required' ? 'sshAuthRequired'
                : connectionState === 'hostkey' ? 'sshHostKeyNeeded'
                  : connectionState === 'error' ? 'sshError'
                    : 'sshIdle',
      )
      const sshStatusTone = connectionState === 'connected' ? 'on'
        : connectionState === 'connecting' || connectionState === 'reconnecting' ? 'busy'
          : connectionState === 'auth-required' || connectionState === 'hostkey' ? 'warn'
            : connectionState === 'error' ? 'err'
              : 'off'
      const canConnect = connection !== null && !connected
        && connectionState !== 'connecting' && connectionState !== 'reconnecting'
      const endpointKey = connection === null ? '' : `${connection.user}@${connection.host}:${connection.port}`
      /** Open the SSH connect dialog from this attached project session. */
      const connectNow = () => {
        if (!canConnect) return
        void requestSshConnect(id)
      }

      const keyOf = (id, path) => `${id}\u0000${path}`

      /** Rows currently rendered, in visual order; the basis of range selection. */
      const visibleRows = useCallback(() => {
        const values = []
        const walk = (dir) => {
          const entries = children.get(keyOf(id, dir))
          if (entries === undefined) return
          for (const entry of entries) {
            if (!visibleTreeEntry(entry, showHidden)) continue
            const path = joinFsPath(dir, entry.name)
            const isDir = entry.kind === 'folder'
            values.push({ path, isDir })
            if (isDir && expanded.has(keyOf(id, path))) walk(path)
          }
        }
        walk(rootPath || binding.root || '')
        return values
      }, [binding, children, expanded, id, rootPath, showHidden])

      /** Open the delete dialog for a set of remote paths. */
      const requestDelete = (paths, fallbackIsDir) => {
        const rows = new Map(visibleRows().map((row) => [row.path, row.isDir]))
        setRemoveTargets(paths.map((path) => ({
          path,
          isDir: rows.get(path) === true || (paths.length === 1 && fallbackIsDir === true),
        })))
      }

      /** The selected rows as clipboard items, or the one row in fallback. */
      const clipboardItems = (fallbackPath, fallbackIsDir) => {
        const rows = new Map(visibleRows().map((row) => [row.path, row.isDir]))
        const paths = selected.has(fallbackPath)
          ? outermostPaths([...selected])
          : [fallbackPath]
        return paths.map((path) => ({
          path,
          itemKind: rows.get(path) === true || (paths.length === 1 && fallbackIsDir === true) ? 'dir' : 'file',
        }))
      }

      const copyRows = (mode, fallbackPath, fallbackIsDir) => {
        if (typeof onSshClipboard !== 'function') return
        onSshClipboard(mode, id, clipboardItems(fallbackPath, fallbackIsDir))
      }

      /** Where Ctrl+V drops: the selected folder, else the parent of the selection. */
      const pasteDest = () => {
        const rows = visibleRows()
        if (selected.size === 1) {
          const only = [...selected][0]
          if (rows.some((row) => row.path === only && row.isDir)) return only
        }
        const first = selected.size > 0 ? [...selected][0] : activePath
        return first === '' ? rootTarget : parentDirOf(first)
      }

      const pasteRows = (destDir) => {
        if (sshClipboard === null || typeof onSshPaste !== 'function') return
        onSshPaste(id, destDir)
      }

      /** Same-session drops move; a cross-area drop or Ctrl always copies. */
      const transferRows = (payload, destDir, copy) => {
        if (payload === null) return
        const items = Array.isArray(payload.items) && payload.items.length > 0
          ? payload.items
          : [{ path: payload.path, itemKind: payload.itemKind }]
        if (payload.kind !== 'ssh' || payload.connectionId !== id || copy === true) {
          if (typeof onCrossDrop === 'function') {
            onCrossDrop({ ...payload, items }, { kind: 'ssh', connectionId: id, path: destDir })
          }
          return
        }
        void moveWithin(items, destDir)
      }

      /** Move rows inside this session with one rename per item. */
      const moveWithin = async (items, destDir) => {
        setError('')
        for (const item of items) {
          if (parentDirOf(item.path) === destDir) continue
          if (destDir === item.path || destDir.startsWith(`${item.path}/`)) {
            setError('moveInvalid')
            return
          }
          const dest = joinFsPath(destDir, item.path.split('/').at(-1) ?? '')
          const result = await sshBridge('fs', { id, sub: 'rename', from: item.path, to: dest }, sessionId)
          if (!result?.ok) {
            const code = result?.code
            setError({ key: 'sshActionFailed', suffix: code === undefined ? '' : ` (${code})` })
            return
          }
          if (typeof renameDocs === 'function') renameDocs(sshPathOf(id, item.path), sshPathOf(id, dest))
          setSelected((prev) => {
            if (!prev.has(item.path)) return prev
            const next = new Set(prev)
            next.delete(item.path)
            next.add(dest)
            return next
          })
        }
        const dirs = new Set([destDir])
        for (const item of items) dirs.add(parentDirOf(item.path))
        for (const dir of dirs) reloadDir(dir)
      }

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      useEffect(() => {
        if (menu === null) return undefined
        const close = () => setMenu(null)
        const onKey = (event) => { if (event.key === 'Escape') setMenu(null) }
        document.addEventListener('click', close)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('click', close)
          document.removeEventListener('keydown', onKey)
        }
      }, [menu])

      useEffect(() => {
        if (removeTargets === null) return undefined
        const onKey = (event) => { if (event.key === 'Escape') setRemoveTargets(null) }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [removeTargets])

      useEffect(() => {
        if (!detachOpen) return undefined
        const onKey = (event) => { if (event.key === 'Escape') setDetachOpen(false) }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [detachOpen])

      useLayoutEffect(() => {
        if (menu === null) return
        const node = sshMenuRef.current
        if (node === null) return
        const next = clampPopupToPanel(node, menu.x, menu.y)
        if (next.x !== menu.x || next.y !== menu.y) {
          setMenu((current) => current === null ? current : { ...current, ...next })
        }
      }, [menu])

      // Replacing the bound connection must not leave the previous tree behind.
      const previousBinding = useRef(binding.connectionId)
      useEffect(() => {
        if (previousBinding.current === binding.connectionId) return
        previousBinding.current = binding.connectionId
        rootLoaded.current = false
        setExpanded(new Set())
        setChildren(new Map())
        setRootPath('')
        setHomePath('')
        setHomePlatform('')
        setWindowsDrives([])
        setActivePath('')
      }, [binding.connectionId])

      // Editing the profile's user, host or port must not leave the old
      // remote tree behind: reload the root when the connection comes back.
      const previousEndpoint = useRef(endpointKey)
      useEffect(() => {
        const previous = previousEndpoint.current
        if (previous === endpointKey) return
        previousEndpoint.current = endpointKey
        // The profile loads asynchronously: keep a tree restored from the
        // saved state until the endpoint of a known profile really changes,
        // including a password login under another account.
        if (previous === '' || endpointKey === '') return
        rootLoaded.current = false
        setExpanded(new Set())
        setChildren(new Map())
        setRootPath('')
        setHomePath('')
        setHomePlatform('')
        setActivePath('')
        setError('')
      }, [endpointKey])

      const load = useCallback(async (id, path, asRoot, silent = false) => {
        const result = await sshBridge('fs', { id, sub: 'list', path }, sessionId)
        if (!alive.current) return
        const rootOfSession = rootPath || binding.root || ''
        const isRoot = path === '' || path === rootOfSession
        // A listed folder that disappeared remotely is dropped from the tree
        // instead of leaving a permanent error; the next poll shows the truth.
        const dropStale = () => {
          if (isRoot) return
          const base = keyOf(id, path)
          const matches = (key) => key === base || key.startsWith(`${base}/`) || key.startsWith(`${base}\\`)
          setChildren((prev) => {
            let changed = false
            const next = new Map(prev)
            for (const key of next.keys()) {
              if (matches(key)) { next.delete(key); changed = true }
            }
            return changed ? next : prev
          })
          setExpanded((prev) => {
            let changed = false
            const next = new Set(prev)
            for (const key of next) {
              if (matches(key)) { next.delete(key); changed = true }
            }
            return changed ? next : prev
          })
        }
        if (!result?.ok) {
          if (result?.code === 'not-found') {
            dropStale()
            if (isRoot && !silent) setError('error')
            return
          }
          if (!silent) setError('error')
          return
        }
        let data
        try {
          data = JSON.parse(result.text)
        } catch {
          if (!silent) setError('error')
          return
        }
        setError('')
        // The root request is '' (or the saved root), but the Host resolves it
        // to the real home/drive path. Store and render the listing under that
        // resolved path, otherwise the root looks empty.
        const resolved = typeof data.path === 'string' && data.path !== '' ? data.path : path
        setChildren((prev) => new Map(prev).set(keyOf(id, resolved), Array.isArray(data.entries) ? data.entries : []))
        if (typeof data.home === 'string' && data.home !== '') setHomePath(data.home)
        if (typeof data.platform === 'string' && data.platform !== '') setHomePlatform(data.platform)
        if (asRoot === true) {
          rootLoaded.current = true
          setRootPath(resolved)
        }
      }, [binding, rootPath, sessionId])

      // Resolve the remote home early, so the root is already a valid drop
      // target even before the user expands the tree.
      useEffect(() => {
        if (binding === null || !connected || rootLoaded.current) return
        void load(id, rootPath !== '' ? rootPath : (binding.root || ''), true)
      }, [binding, connected, id, rootPath])

      useEffect(() => {
        if (binding === null || !connected || homePath !== '') return
        void (async () => {
          const result = await sshBridge('fs', { id, sub: 'home' }, sessionId)
          if (!alive.current || !result?.ok) return
          try {
            const data = JSON.parse(result.text)
            if (typeof data.home === 'string' && data.home !== '') setHomePath(data.home)
            if (typeof data.platform === 'string' && data.platform !== '') setHomePlatform(data.platform)
            if (typeof data.home === 'string' && data.home !== '' && rootPath === '') setRootPath(data.home)
          } catch { /* the list below still resolves it */ }
        })()
      }, [binding, connected, homePath, id, rootPath, sessionId])

      // A Windows host can expose any mounted local disk, not just the disk
      // that holds the home folder. The list is fetched once per connection;
      // network drives and empty optical/removable media stay hidden.
      useEffect(() => {
        if (binding === null || !connected || homePlatform !== 'windows') {
          setWindowsDrives([])
          return undefined
        }
        let cancelled = false
        void (async () => {
          const result = await sshBridge('fs', { id, sub: 'drives' }, sessionId)
          if (cancelled || !result?.ok) return
          try {
            const data = JSON.parse(result.text)
            const next = Array.isArray(data.drives)
              ? data.drives.filter((drive) => typeof drive === 'string' && /^[A-Za-z]:\/$/u.test(drive))
              : []
            if (!cancelled) setWindowsDrives(next)
          } catch { /* keep the current list */ }
        })()
        return () => { cancelled = true }
      }, [binding, connected, homePlatform, id, sessionId])

      // Restore expanded folders: once the root is listed, fetch every folder
      // that was open before the page refresh.
      useEffect(() => {
        if (!connected || !rootLoaded.current) return
        for (const key of expanded) {
          if (!key.startsWith(`${id}\u0000`)) continue
          const path = key.slice(id.length + 1)
          if (path === '' || path === rootPath || children.has(key)) continue
          void load(id, path, false, true)
        }
      }, [children, connected, expanded, id, load, rootPath])

      // Remember expanded folders and the chosen root across a refresh.
      useEffect(() => {
        const paths = [...expanded]
          .filter((key) => key.startsWith(`${id}\u0000`))
          .map((key) => key.slice(id.length + 1))
        const value = { rootPath, expanded: paths }
        writeStoreSlot(`bpnd-ide.sshTree.v1:${workspaceStorageKey(sessionId)}:${id}`, value)
        if (!sshTreePersistReady.current) {
          sshTreePersistReady.current = true
          return undefined
        }
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { [`sshTree:${id}`]: value },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          // Switching DSH sessions must not drop the last state change.
          persist()
        }
      }, [expanded, id, remote, rootPath, sessionId])

      /**
       * Reload every folder the tree has already listed. Background polls are
       * silent and sequential: a transient SFTP failure must not flash a red
       * error, and a burst of channels must not make the server reject one.
       */
      const reloadListed = useCallback(async (silent = false) => {
        if (silent && reloadingRef.current) return
        reloadingRef.current = true
        const paths = new Set([rootPath || binding.root || ''])
        for (const key of children.keys()) {
          const sep = key.indexOf('\u0000')
          if (sep >= 0) paths.add(key.slice(sep + 1))
        }
        try {
          for (const path of paths) {
            if (!alive.current) break
            await load(id, path, false, silent)
          }
        } finally {
          reloadingRef.current = false
        }
      }, [binding, children, id, load, rootPath])
      reloadRef.current = reloadListed

      // A copy changes the tree behind our back; reload every folder we have
      // already listed so the new entries appear without a manual refresh.
      useEffect(() => {
        if (!connected) return
        void reloadRef.current(true)
      }, [refreshSerial, connected])

      // SFTP has no change feed: poll the folders already listed, so a file the
      // agent or another tool drops on the server appears on its own. A hidden
      // page skips the round trip; coming back to the page reloads at once.
      useEffect(() => {
        if (!connected) return undefined
        const tick = () => {
          if (document.visibilityState === 'hidden' || reloadingRef.current) return
          void reloadRef.current(true)
        }
        const timer = window.setInterval(tick, 5000)
        const onVisible = () => {
          if (document.visibilityState === 'visible' && !reloadingRef.current) void reloadRef.current(true)
        }
        document.addEventListener('visibilitychange', onVisible)
        window.addEventListener('focus', onVisible)
        return () => {
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
          window.removeEventListener('focus', onVisible)
        }
      }, [connected])

      const toggle = (id, path) => {
        const key = keyOf(id, path)
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(key)) next.delete(key)
          else {
            next.add(key)
            void load(id, path)
          }
          return next
        })
      }

      const parentDirOf = (path) => {
        const index = String(path).lastIndexOf('/')
        if (index < 0) return ''
        return index === 0 ? '/' : String(path).slice(0, index)
      }

      const reloadDir = (dir) => {
        if (dir !== '') void load(id, dir)
        else void load(id, rootPath || binding.root || '')
      }

      const submitEdit = async (value) => {
        if (edit === null || edit.busy) return
        const name = String(value ?? edit.name ?? '').trim()
        if (name === '' || name === '.' || name === '..' || /[\\/\u0000]/u.test(name)) {
          setEdit((prev) => prev === null ? prev : { ...prev, error: 'invalidName' })
          return
        }
        const source = edit.path
        const previousMode = edit.mode
        const dir = edit.mode === 'rename' ? parentDirOf(source) : edit.dir
        const target = joinFsPath(dir, name)
        const request = edit.mode === 'rename'
          ? { id, sub: 'rename', from: source, to: target }
          : { id, sub: edit.mode === 'file' ? 'create' : 'mkdir', path: target }
        setEdit((prev) => prev === null ? prev : { ...prev, busy: true, error: '' })
        const result = await sshBridge('fs', request, sessionId)
        if (!result?.ok) {
          const code = result?.code
          const message = code === 'exists' ? 'nameExists' : code === 'protected' ? 'readOnly' : 'sshActionFailed'
          setEdit((prev) => prev === null ? prev : { ...prev, busy: false, error: message })
          return
        }
        setEdit(null)
        if (previousMode === 'rename' && typeof renameDocs === 'function') {
          renameDocs(sshPathOf(id, source), sshPathOf(id, target))
        }
        if (previousMode === 'file' && typeof onOpen === 'function') {
          onOpen(sshPathOf(id, target))
        }
        setActivePath('')
        setExpanded((prev) => {
          const next = new Set(prev)
          next.add(keyOf(id, dir))
          return next
        })
        reloadDir(dir)
      }

      const deleteTargets = async () => {
        if (removeTargets === null || removeTargets.length === 0) return
        const targets = removeTargets
        setRemoveTargets(null)
        for (const target of targets) {
          const result = await sshBridge('fs', { id, sub: 'delete', path: target.path }, sessionId)
          if (!result?.ok) {
            const code = result?.code
            setError(code === 'protected'
              ? 'readOnly'
              : { key: 'sshActionFailed', suffix: code === undefined ? '' : ` (${code})` })
            return
          }
          if (typeof forgetDocs === 'function') forgetDocs(sshPathOf(id, target.path))
          setSelected((prev) => {
            if (!prev.has(target.path)) return prev
            const next = new Set(prev)
            next.delete(target.path)
            return next
          })
          reloadDir(parentDirOf(target.path))
        }
        setActivePath('')
      }

      const openMenu = (event, target) => {
        event.preventDefault()
        event.stopPropagation()
        setMenu({
          x: event.clientX,
          y: event.clientY,
          path: target.path,
          isDir: target.isDir,
          isRoot: target.isRoot === true,
        })
      }

      const startCreating = (mode, dir) => {
        setMenu(null)
        setExpanded((prev) => {
          const next = new Set(prev)
          next.add(keyOf(id, dir))
          return next
        })
        if (children.get(keyOf(id, dir)) === undefined) void load(id, dir)
        setEdit({ mode, dir, path: '', name: '', busy: false, error: '' })
      }

      const detach = async () => {
        if (typeof onDetach !== 'function') return
        const startedAt = debugNow()
        clientDebugLog('ui.ssh.detach.click', {
          connectionId: binding.connectionId,
          connectionState,
          connected,
          expandedFolders: expanded.size,
          loadedFolders: children.size,
        }, 'info', true)
        let detached
        try {
          detached = await onDetach(binding.connectionId)
        } catch (error) {
          clientDebugLog('ui.ssh.detach.request-error', {
            connectionId: binding.connectionId,
            durationMs: debugRound(debugNow() - startedAt),
            error,
          }, 'error', true)
          throw error
        }
        clientDebugLog('ui.ssh.detach.host-return', {
          connectionId: binding.connectionId,
          durationMs: debugRound(debugNow() - startedAt),
          detached: detached === true,
        }, 'info', true)
        if (detached !== true) {
        setError('sshDetachFailed')
          return
        }
        setDetachOpen(false)
        setExpanded(new Set())
        setChildren(new Map())
        setSelected(new Set())
        setSelectAnchor('')
        setRootPath('')
        setError('')
        if (typeof onDetached === 'function') onDetached(binding.connectionId)
        clientDebugLog('ui.ssh.detach.state-reset', {
          connectionId: binding.connectionId,
          totalMs: debugRound(debugNow() - startedAt),
        }, 'info', true)
      }

      const chevronFor = (isDir, isOpen) => {
        if (!isDir) {
          return iconTheme === ICON_THEME_VSCODE
            ? null
            : h('span', { className: 'bpnd-att-chev is-empty' })
        }
        return h('span', { className: 'bpnd-att-chev' }, h(Chevron, { open: isOpen, theme: iconTheme, dark }))
      }

      const iconFor = (name, isDir, dim = false) => {
        const node = isDir
          ? (iconTheme === ICON_THEME_VSCODE ? null : h(FolderIcon, { dim, theme: iconTheme, dark }))
          : h(PageIcon, { name, dim, theme: iconTheme, dark })
        return node === null ? null : h('span', { className: 'bpnd-att-icon' }, node)
      }

      const renderEntries = (id, dir, depth) => {
        const entries = children.get(keyOf(id, dir))
        const indent = (level) => pxEm(10 + level * (iconTheme === ICON_THEME_VSCODE ? 11 : 14))
        const pendingCreate = edit !== null && edit.mode !== 'rename' && edit.dir === dir
        const createRow = pendingCreate ? h(CreateRow, {
          key: `create:${id}:${dir}:${edit.mode}`,
          kind: edit.mode,
          depth,
          defaultName: uniqueEntryName(edit.mode === 'folder' ? t('newFolder') : t('newFile'), entries ?? []),
          busy: edit.busy,
          onCommit: (name) => {
            setEdit((prev) => prev === null ? prev : { ...prev, name })
            void submitEdit(name)
          },
          onCancel: () => { if (!edit.busy) setEdit(null) },
          theme: iconTheme,
          dark,
          rowClass: 'bpnd-att-row is-editing',
        }) : null
        if (entries === undefined) return createRow === null ? null : [createRow]
        const visibleEntries = entries.filter((entry) => visibleTreeEntry(entry, showHidden))
        if (visibleEntries.length === 0 && createRow === null) {
          return h('div', {
            key: `${id}::${dir}::empty`,
            className: 'bpnd-att-note',
            style: { paddingLeft: indent(depth) },
          }, t('emptyFolder'))
        }
        const rows = []
        if (createRow !== null) rows.push(createRow)
        if (pendingCreate && edit.error !== '') {
          rows.push(h('div', {
            key: `create-error:${id}:${dir}`,
            className: 'bpnd-att-note is-error',
            style: { paddingLeft: indent(depth) },
          }, uiText(t, edit.error)))
        }
        for (const entry of visibleEntries) {
          const path = joinFsPath(dir, entry.name)
          const isDir = entry.kind === 'folder'
          const isOpen = expanded.has(keyOf(id, path))
          const hidden = entry.name.startsWith('.')
          if (edit !== null && edit.mode === 'rename' && edit.path === path) {
            rows.push(h(CreateRow, {
              key: `rename:${id}:${path}`,
              kind: isDir ? 'folder' : 'file',
              depth,
              defaultName: edit.name !== '' ? edit.name : entry.name,
              busy: edit.busy,
              onCommit: (name) => {
                setEdit((prev) => prev === null ? prev : { ...prev, name })
                void submitEdit(name)
              },
              onCancel: () => { if (!edit.busy) setEdit(null) },
              theme: iconTheme,
              dark,
              rowClass: 'bpnd-att-row is-editing',
            }))
            if (edit.error !== '') {
              rows.push(h('div', {
                key: `rename-error:${id}:${path}`,
                className: 'bpnd-att-note is-error',
                style: { paddingLeft: indent(depth) },
              }, uiText(t, edit.error)))
            }
            continue
          }
          rows.push(h(React.Fragment, { key: `${id}:${path}` },
            h('div', {
              className: 'bpnd-att-row'
                + (dropTarget === path ? ' is-copy-target' : '')
                + (selected.has(path) ? ' is-selected' : ''),
              style: {
                paddingLeft: indent(depth),
                ...(dropTarget === path ? { background: 'rgba(76, 141, 255, 0.16)' } : null),
              },
              title: path,
              role: isDir ? 'treeitem' : undefined,
              'aria-expanded': isDir ? isOpen : undefined,
              'aria-selected': selected.has(path),
              tabIndex: 0,
              onKeyDown: (event) => {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
                  event.preventDefault()
                  setSelected(new Set(visibleRows().map((row) => row.path)))
                  return
                }
                if (event.key === 'Escape') {
                  setSelected(new Set())
                  setSelectAnchor('')
                  return
                }
                if (event.ctrlKey || event.metaKey) {
                  const key = event.key.toLowerCase()
                  if (key === 'c' || key === 'x') {
                    event.preventDefault()
                    copyRows(key === 'x' ? 'cut' : 'copy', path, isDir)
                    return
                  }
                  if (key === 'v') {
                    event.preventDefault()
                    pasteRows(pasteDest())
                    return
                  }
                }
                if (event.key !== 'Delete') return
                event.preventDefault()
                event.stopPropagation()
                const paths = selected.has(path) ? outermostPaths([...selected]) : [path]
                requestDelete(paths, isDir)
              },
              draggable: true,
              onDragStart: (event) => {
                event.dataTransfer.effectAllowed = 'copy'
                const rows = visibleRows()
                const chosen = selected.has(path) && selected.size > 1
                  ? rows.filter((row) => selected.has(row.path))
                  : [{ path, isDir }]
                const outer = new Set(outermostPaths(chosen.map((row) => row.path)))
                const items = chosen.filter((row) => outer.has(row.path))
                // The resource address is what a composer without the bridge
                // drops natively, and the form the chat can open and link.
                event.dataTransfer.setData('text/plain', items.map((row) => sshAddressOf(id, row.path)).join(' '))
                setCopyPayload(event, {
                  kind: 'ssh',
                  connectionId: id,
                  path,
                  itemKind: isDir ? 'dir' : 'file',
                  items: items.map((row) => ({ path: row.path, itemKind: row.isDir ? 'dir' : 'file' })),
                })
                if (typeof onReferenceDrag === 'function') {
                  onReferenceDrag(items.map((row) => ({
                    path: sshPathOf(id, row.path),
                    kind: row.isDir ? 'folder' : 'file',
                  })))
                }
              },
              onDragOver: isDir
                ? (event) => {
                  // The blank right part of a row belongs to the SSH root, not
                  // to this folder; only the row content is the folder target.
                  if (event.target === event.currentTarget) return
                  event.stopPropagation()
                  const payload = readCopyPayload(event)
                  if (payload === null && !hasCopyType(event, 'local')) return
                  const items = payload === null ? [] : (Array.isArray(payload.items) ? payload.items : [{ path: payload.path }])
                  if (items.some((item) => path === item.path || path.startsWith(`${item.path}/`))) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = payload?.kind === 'ssh' && payload.connectionId === id
                    && !event.ctrlKey && !event.metaKey ? 'move' : 'copy'
                  if (dropTarget !== path) setDropTarget(path)
                }
                : undefined,
              onDragLeave: isDir
                ? () => { if (dropTarget === path) setDropTarget(null) }
                : undefined,
              onDrop: isDir
                ? (event) => {
                  if (event.target === event.currentTarget) return
                  event.stopPropagation()
                  const payload = readCopyPayload(event)
                  if (payload === null) return
                  const items = Array.isArray(payload.items) ? payload.items : [{ path: payload.path }]
                  if (items.some((item) => path === item.path || path.startsWith(`${item.path}/`))) return
                  event.preventDefault()
                  setDropTarget(null)
                  transferRows(payload, path, event.ctrlKey || event.metaKey)
                }
                : undefined,
              onContextMenu: (event) => openMenu(event, { path, isDir, isRoot: false }),
              onClick: (event) => {
                setActivePath(path)
                if (event.ctrlKey || event.metaKey) {
                  setSelected((prev) => {
                    const next = new Set(prev)
                    if (next.has(path)) next.delete(path)
                    else next.add(path)
                    return next
                  })
                  setSelectAnchor(path)
                  return
                }
                if (event.shiftKey && selectAnchor !== '') {
                  const rows = visibleRows().map((row) => row.path)
                  const from = rows.indexOf(selectAnchor)
                  const to = rows.indexOf(path)
                  if (from >= 0 && to >= 0) {
                    const [lo, hi] = from <= to ? [from, to] : [to, from]
                    setSelected(new Set(rows.slice(lo, hi + 1)))
                    return
                  }
                }
                setSelected(new Set([path]))
                setSelectAnchor(path)
                if (isDir) toggle(id, path)
                else if (typeof onOpen === 'function') onOpen(sshPathOf(id, path))
              },
            },
              iconTheme === ICON_THEME_VSCODE && depth > 0
                ? h('span', { className: 'bpnd-guides', 'aria-hidden': true },
                  Array.from({ length: depth }, (_, level) => {
                    const lit = activeLevel >= 0 && level === activeLevel
                      && activeParentPath !== '' && path.startsWith(`${activeParentPath}/`)
                    return h('span', {
                      className: lit ? 'bpnd-guide-line is-active' : 'bpnd-guide-line',
                      style: { left: `${(10 + level * 11) / BASE_PX}em` },
                    })
                  }))
                : null,
              chevronFor(isDir, isOpen),
              iconFor(entry.name, isDir, hidden),
              h('span', {
                className: 'bpnd-att-name',
                style: hidden ? { opacity: hiddenEntryOpacity(iconTheme) } : undefined,
              }, entry.name),
            ),
            isDir && isOpen ? renderEntries(id, path, depth + 1) : null,
          ))
        }
        return rows
      }

      const rootTarget = rootPath || binding.root || ''
      const rootLabel = rootTarget === '' ? '~' : rootTarget
      const key = keyOf(id, rootTarget)
      const isOpen = connected && expanded.has(key)
      const title = connection === null
        ? t('sshMissingConnection')
        : connection.title
      const sshUri = connection === null ? binding.connectionId : sshConnectionUrl(connection)
      const note = connection === null
        ? t('sshMissingConnection')
        : connected
          ? ''
          : connection.state === 'auth-required'
            ? t('sshAuthRequired')
            : connection.state === 'reconnecting'
              ? t('sshReconnecting')
              : t('sshIdle')
      const windowsRoot = homePlatform === 'windows'
      const rootText = (value) => String(value).replace(/\/+$/u, '')
      const sameRoot = (left, right) => {
        if (left === '' || right === '') return false
        const first = rootText(left)
        const second = rootText(right)
        return windowsRoot ? first.toLowerCase() === second.toLowerCase() : first === second
      }
      const switchRoot = (target) => {
        if (!connected || target === '' || sameRoot(rootPath, target)) return
        setRootPath(target)
        setActivePath('')
        setDropTarget(null)
        setSelected(new Set())
        setSelectAnchor('')
        setChildren(new Map())
        setExpanded(new Set([keyOf(id, target)]))
        void load(id, target, true)
      }
      const toggleRoot = () => {
        if (!connected || homePath === '' || windowsRoot) return
        switchRoot(sameRoot(rootPath, homePath) ? '/' : homePath)
      }
      const windowsRootOptions = windowsRoot
        ? [
          ...(homePath === '' ? [] : [{ key: homePath, path: homePath, label: t('sshRootHome') }]),
          ...windowsDrives.map((drive) => ({ key: drive, path: drive, label: rootText(drive) })),
        ]
        : []
      const renderWindowsRootOptions = () => windowsRootOptions.map((option) => {
        const current = sameRoot(rootPath, option.path)
        return h('button', {
          key: option.key,
          type: 'button',
          role: 'menuitemradio',
          'aria-checked': current,
          className: 'bpnd-menu-item',
          onClick: (event) => {
            event.stopPropagation()
            setMenu(null)
            switchRoot(option.path)
          },
        }, h('span', { className: 'bpnd-menu-check' }, current ? '✓' : ''), h('span', null, option.label))
      })
      const openRootMenu = (event) => {
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        setMenu({ x: rect.left, y: rect.bottom + 2, drivePicker: true })
      }
      const activeRelative = activePath !== '' && rootTarget !== ''
        && (activePath === rootTarget || activePath.startsWith(rootTarget.endsWith('/') ? rootTarget : `${rootTarget}/`))
        ? activePath.slice(rootTarget.length).replace(/^\/+/u, '')
        : ''
      const activeParts = activeRelative.split('/').filter(Boolean)
      const activeParentPath = activePath === '' ? '' : activePath.slice(0, activePath.lastIndexOf('/'))
      const activeLevel = activeParts.length >= 2 ? activeParts.length - 1 : -1

      const canDropOnRoot = (event) => {
        if (!connected || rootTarget === '') return false
        const payload = readCopyPayload(event)
        if (payload === null && !hasCopyType(event, 'local') && !hasCopyType(event, 'ssh')) return false
        const items = payload === null ? [] : (Array.isArray(payload.items) ? payload.items : [{ path: payload.path }])
        if (items.some((item) => rootTarget === item.path || rootTarget.startsWith(`${item.path}/`))) return false
        return true
      }

      /** Open tabs a delete of the staged targets would close. */
      const removeDocs = removeTargets !== null && typeof openDocsUnder === 'function'
        ? openDocsUnder(removeTargets.map((target) => sshPathOf(id, target.path)))
        : []

      return h('div', {
        className: 'bpnd-attached bpnd-attached-ssh' + (isOpen && connected ? ' is-open' : ''),
        onContextMenu: (event) => event.stopPropagation(),
        onMouseDown: (event) => event.stopPropagation(),
        onDragOver: (event) => {
          event.stopPropagation()
          if (!canDropOnRoot(event)) return
          event.preventDefault()
          const payload = readCopyPayload(event)
          event.dataTransfer.dropEffect = payload?.kind === 'ssh' && payload.connectionId === id
            && !event.ctrlKey && !event.metaKey ? 'move' : 'copy'
          if (dropTarget !== rootTarget) setDropTarget(rootTarget)
        },
        onDragLeave: (event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
          if (dropTarget === rootTarget) setDropTarget(null)
        },
        onDrop: (event) => {
          event.stopPropagation()
          const payload = readCopyPayload(event)
          if (payload === null || !canDropOnRoot(event)) return
          event.preventDefault()
          setDropTarget(null)
          transferRows(payload, rootTarget, event.ctrlKey || event.metaKey)
        },
      },
        h('div', { className: 'bpnd-att-sep', role: 'separator' }),
        h('div', {
          className: 'bpnd-toolbar bpnd-att-ssh-head',
          title: sshUri,
          onContextMenu: (event) => {
            event.preventDefault()
            event.stopPropagation()
            setMenu({ x: event.clientX, y: event.clientY, header: true })
          },
        },
          h('div', {
            className: 'bpnd-ssh-head-main' + (connected ? ' is-draggable' : ''),
            draggable: connected,
            onDragStart: connected
              ? (event) => {
                event.dataTransfer.effectAllowed = 'copy'
                const name = title === '' ? binding.connectionId : title
                rememberSshConnectionTitle(id, name)
                event.dataTransfer.setData('text/plain', sshConnectionToken(id))
                if (typeof onReferenceDrag === 'function') {
                  onReferenceDrag([{ kind: 'connection', connectionId: id, title: name }])
                }
              }
              : undefined,
          },
            h('span', {
              className: `bpnd-att-ssh-state is-${sshStatusTone}`,
              role: 'img',
              title: sshStatusText,
              'aria-label': sshStatusText,
            }),
            h('span', {
              className: 'bpnd-root',
              title: sshUri,
            }, title),
          ),
          h('div', { className: 'bpnd-tool-btns' },
            connected && homePath !== '' && homePlatform !== ''
              && (!windowsRoot || windowsDrives.length > 0) ? h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-root-toggle',
              title: windowsRoot
                ? t('sshRootDrives')
                : `${t('sshRootSwitchTo')} ${sameRoot(rootPath, homePath) ? '/' : homePath}`,
              'aria-label': windowsRoot
                ? t('sshRootDrives')
                : `${t('sshRootSwitchTo')} ${sameRoot(rootPath, homePath) ? '/' : homePath}`,
              onClick: (event) => {
                if (windowsRoot) {
                  openRootMenu(event)
                  return
                }
                event.stopPropagation()
                void toggleRoot()
              },
            }, windowsRoot
              ? (sameRoot(rootPath, homePath)
                ? '~'
                : (/^([A-Za-z]:)/u.exec(rootPath)?.[1] ?? '~'))
              : (sameRoot(rootPath, homePath) ? '~' : '/')) : null,
            connected ? h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-new-file',
              title: t('newFile'),
              'aria-label': t('newFile'),
              onClick: (event) => {
                event.stopPropagation()
                startCreating('file', rootTarget)
              },
            }, h(NewFileIcon)) : null,
            connected ? h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-new-folder',
              title: t('newFolder'),
              'aria-label': t('newFolder'),
              onClick: (event) => {
                event.stopPropagation()
                startCreating('folder', rootTarget)
              },
            }, h(NewFolderIcon)) : null,
            connected ? h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-refresh',
              title: t('refresh'),
              'aria-label': t('refresh'),
              onClick: (event) => {
                event.stopPropagation()
                reloadRef.current()
              },
            }, h(RefreshIcon)) : null,
            canConnect ? h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-connect',
              title: t('sshConnect'),
              'aria-label': `${t('sshConnect')} ${connection.title}`,
              onClick: (event) => {
                event.stopPropagation()
                connectNow()
              },
            }, h(ConnectIcon)) : null,
            connected && typeof onOpenTerminal === 'function' ? h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-terminal',
              title: t('sshOpenTerminal'),
              'aria-label': `${t('sshOpenTerminal')} ${title}`,
              onClick: (event) => {
                event.stopPropagation()
                onOpenTerminal({ id, title: connection?.title ?? title })
              },
            }, h(TerminalWindowIcon)) : null,
            h('button', {
              type: 'button',
              className: 'bpnd-menu-btn bpnd-att-detach',
              title: t('sshDetach'),
              'aria-label': t('sshDetach'),
              onClick: (event) => {
                event.stopPropagation()
                setDetachOpen(true)
              },
            }, '\u00d7'),
          ),
        ),
        h('div', {
          className: 'bpnd-att-row is-root' + (isOpen ? ' is-open' : '')
            + (dropTarget === rootTarget && rootTarget !== '' ? ' is-copy-target' : ''),
          style: {
            paddingLeft: pxEm(10),
            ...(dropTarget === rootTarget && rootTarget !== '' ? { background: 'rgba(76, 141, 255, 0.16)' } : null),
          },
          title: rootTarget === '' ? binding.connectionId : rootTarget,
          role: 'treeitem',
          'aria-expanded': connected ? isOpen : undefined,
          draggable: connected && rootTarget !== '',
          onDragStart: connected && rootTarget !== ''
            ? (event) => {
              event.dataTransfer.effectAllowed = 'copy'
              const reference = sshPathOf(id, rootTarget)
              event.dataTransfer.setData('text/plain', sshAddressOf(id, rootTarget))
              setCopyPayload(event, {
                kind: 'ssh',
                connectionId: id,
                path: rootTarget,
                itemKind: 'dir',
                items: [{ path: rootTarget, itemKind: 'dir' }],
              })
              if (typeof onReferenceDrag === 'function') {
                onReferenceDrag([{ path: reference, kind: 'folder' }])
              }
            }
            : undefined,
          onDragOver: connected && rootTarget !== ''
            ? (event) => {
              event.stopPropagation()
              const payload = readCopyPayload(event)
              if (payload === null && !hasCopyType(event, 'local')) return
              const items = payload === null ? [] : (Array.isArray(payload.items) ? payload.items : [{ path: payload.path }])
              if (items.some((item) => rootTarget === item.path || rootTarget.startsWith(`${item.path}/`))) return
              event.preventDefault()
              event.dataTransfer.dropEffect = payload?.kind === 'ssh' && payload.connectionId === id
                && !event.ctrlKey && !event.metaKey ? 'move' : 'copy'
              if (dropTarget !== rootTarget) setDropTarget(rootTarget)
            }
            : undefined,
          onDragLeave: connected && rootTarget !== ''
            ? () => { if (dropTarget === rootTarget) setDropTarget(null) }
            : undefined,
          onDrop: connected && rootTarget !== ''
            ? (event) => {
              event.stopPropagation()
              const payload = readCopyPayload(event)
              if (payload === null) return
              const items = Array.isArray(payload.items) ? payload.items : [{ path: payload.path }]
              if (items.some((item) => rootTarget === item.path || rootTarget.startsWith(`${item.path}/`))) return
              event.preventDefault()
              setDropTarget(null)
              transferRows(payload, rootTarget, event.ctrlKey || event.metaKey)
            }
            : undefined,
          onContextMenu: connected
            ? (event) => openMenu(event, { path: rootTarget, isDir: true, isRoot: true })
            : undefined,
          // A disconnected root is not a reconnect button: only the explicit
          // plug button in the header may start a connection.
          onClick: connected
            ? () => { setActivePath(''); setSelected(new Set()); setSelectAnchor(''); toggle(id, rootTarget) }
            : undefined,
        },
          connected ? chevronFor(true, isOpen) : h('span', { className: 'bpnd-att-chev is-empty' }),
          iconFor(rootLabel, true),
          h('span', { className: 'bpnd-att-name' }, rootLabel),
        ),
        note === '' ? null : h('div', { className: 'bpnd-att-note' }, note),
        isOpen ? renderEntries(id, rootTarget, 1) : null,
        error === '' ? null : h('div', { className: 'bpnd-att-error' }, uiText(t, error)),
        connected ? h('div', {
          // One empty row closes every session tree, collapsed or open, just
          // like the local tree; the block itself is the drop target, so this
          // is the comfortable place to land a drag.
          className: 'bpnd-tail bpnd-att-tail' + (dropTarget === rootTarget ? ' is-drop-copy' : ''),
        }) : null,
        menu === null ? null : h('div', {
          ref: sshMenuRef,
          className: 'bpnd-menu bpnd-ctx-menu bpnd-ssh-ctx',
          role: 'menu',
          style: { position: 'fixed', left: `${menu.x}px`, top: `${menu.y}px`, zIndex: 10000 },
          onClick: (event) => event.stopPropagation(),
        },
          menu.drivePicker ? h(React.Fragment, null,
            h('div', { className: 'bpnd-menu-title' }, t('sshRootDrives')),
            ...renderWindowsRootOptions()
          ) : menu.header ? h(React.Fragment, null,
            connected && homePlatform === 'windows'
              ? h(React.Fragment, null, ...renderWindowsRootOptions())
              : connected && homePlatform === 'posix' ? h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenu(null)
                  void toggleRoot()
                },
              }, `${t('sshRootSwitchTo')} ${sameRoot(rootPath, homePath) ? '/' : homePath}`) : null,
            connected ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
            connected && typeof onOpenTerminal === 'function' ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                onOpenTerminal({ id, title: connection?.title ?? title })
              },
            }, t('sshOpenTerminal')) : null,
            connected && typeof onOpenTerminal === 'function'
              ? h('div', { className: 'bpnd-menu-sep', role: 'separator' })
              : null,
            connected ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                reloadRef.current()
              },
            }, t('refresh')) : null,
            connected ? h('button', {
              type: 'button', role: 'menuitemcheckbox', 'aria-checked': showHidden,
              className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                onShowHiddenChange?.(!showHidden)
              },
            },
              h('span', null, t('hiddenEntries')),
              h('span', { className: 'bpnd-menu-check bpnd-menu-check-after' }, showHidden ? '✓' : ''),
            ) : null,
            connected ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                setDetachOpen(true)
              },
            }, t('sshDetach')),
          ) : h(React.Fragment, null,
            menu.isDir ? h(React.Fragment, null,
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  startCreating('file', menu.path)
                },
              }, t('newFile')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  startCreating('folder', menu.path)
                },
              }, t('newFolder')),
            ) : null,
            menu.isRoot ? h(React.Fragment, null,
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              connected && homePlatform === 'windows'
                ? h(React.Fragment, null, ...renderWindowsRootOptions())
                : connected && homePlatform === 'posix' ? h('button', {
                  type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                  onClick: () => {
                    setMenu(null)
                    void toggleRoot()
                  },
                }, `${t('sshRootSwitchTo')} ${sameRoot(rootPath, homePath) ? '/' : homePath}`) : null,
              connected ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
              connected && typeof onOpenTerminal === 'function' ? h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenu(null)
                  onOpenTerminal({ id, title: connection?.title ?? title })
                },
              }, t('sshOpenTerminal')) : null,
              connected && typeof onOpenTerminal === 'function'
                ? h('div', { className: 'bpnd-menu-sep', role: 'separator' })
                : null,
              connected ? h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenu(null)
                  reloadRef.current()
                },
              }, t('refresh')) : null,
              connected ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenu(null)
                  setDetachOpen(true)
                },
              }, t('sshDetach')),
            ) : null,
            menu.isDir && !menu.isRoot ? h('div', { className: 'bpnd-menu-sep', role: 'separator' }) : null,
            (menu.isDir || menu.isRoot) && sshClipboard !== null && sshClipboard !== undefined
              ? h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenu(null)
                  pasteRows(menu.isRoot ? rootTarget : menu.path)
                },
              }, t('paste'))
              : null,
            !menu.isRoot ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                copyRows('copy', menu.path, menu.isDir)
              },
            }, t('copy')) : null,
            !menu.isRoot ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                copyRows('cut', menu.path, menu.isDir)
              },
            }, t('cut')) : null,
            !menu.isRoot ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                const name = menu.path.split('/').at(-1) ?? ''
                setEdit({ mode: 'rename', path: menu.path, dir: parentDirOf(menu.path), name, busy: false, error: '' })
              },
            }, t('rename')) : null,
            !menu.isRoot ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setMenu(null)
                const paths = selected.has(menu.path) ? outermostPaths([...selected]) : [menu.path]
                requestDelete(paths, menu.isDir)
              },
            }, t('delete')) : null,
          ),
        ),
        removeTargets === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, removeTargets.length > 1
              ? `${t('sshEntryDeleteTitle')} (${removeTargets.length})`
              : t('sshEntryDeleteTitle')),
            removeTargets.length === 1
              ? h('div', { className: 'bpnd-dialog-sub' }, removeTargets[0].path)
              : h('div', { className: 'bpnd-dialog-list' }, removeTargets.map((target) => h('div', { key: target.path }, target.path))),
            h('div', { className: 'bpnd-dialog-sub' }, t('sshEntryDeleteText')),
            removeDocs.length === 0 ? null : h('div', { className: 'bpnd-dialog-warning' }, t('deleteOpenTabs')),
            removeDocs.length === 0 ? null : h('div', { className: 'bpnd-dialog-list' },
              removeDocs.map((doc) => h('div', { key: doc.path }, `${doc.path}${doc.dirty ? ' •' : ''}`))),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn is-danger',
                onClick: () => { void deleteTargets() },
              }, removeDocs.length > 0 ? t('deleteCloseTabs') : t('delete')),
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                onClick: () => setRemoveTargets(null),
              }, t('cancel')),
            ),
          ),
        ),
        detachOpen ? h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('sshDetachTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, t('sshDetachText')),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn is-danger',
                onClick: () => { void detach() },
              }, t('sshDetachConfirm')),
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                onClick: () => setDetachOpen(false),
              }, t('cancel')),
            ),
          ),
        ) : null,
      )
    }

    /**
     * All SSH roots attached to this workspace. The binding file holds a list;
     * each session renders its own header, root and tree.
     */
    function SshFolders({ sessionId, remote, t, dark, iconTheme, treeHidden, onSshShowHiddenChange, onTreesChange, sshAttachSerial, refreshSerial, onOpen, onCrossDrop, onOpenTerminal, onReferenceDrag, openDocsUnder, forgetDocs, renameDocs, restoreSsh, sshClipboard, onSshClipboard, onSshPaste }) {
      const [bindings, setBindings] = useState([])
      const [connections, setConnections] = useState([])
      const [loaded, setLoaded] = useState(false)
      const alive = useRef(true)

      const refresh = useCallback(async () => {
        // The project comes from the Session: without one `list` would be the
        // global manager list, so the panel must not ask.
        if (typeof sessionId !== 'string' || sessionId === '') return
        const listed = await sshBridge('list', undefined, sessionId)
        if (!alive.current) return
        const nextConnections = listed?.ok === true && Array.isArray(listed.connections) ? listed.connections : []
        for (const item of nextConnections) {
          if (typeof item?.id === 'string' && typeof item.title === 'string' && item.title !== '') {
            rememberSshConnectionTitle(item.id, item.title)
          }
        }
        setConnections(nextConnections)
        const result = await runFileAction(remote, sessionId, { action: 'ssh-binding', op: 'get' }, 10000)
        if (!alive.current) return
        if (!result?.ok) return
        let ssh = []
        try {
          const value = JSON.parse(result.text)
          ssh = Array.isArray(value?.ssh) ? value.ssh : []
        } catch {
          ssh = []
        }
        setBindings(ssh)
        setLoaded(true)
      }, [remote, sessionId])

      useEffect(() => {
        alive.current = true
        let cancelled = false
        let timer
        const tick = async () => {
          if (cancelled) return
          await refresh()
          if (!cancelled) timer = setTimeout(tick, 3000)
        }
        void tick()
        return () => {
          cancelled = true
          alive.current = false
          clearTimeout(timer)
        }
      }, [refresh, sshAttachSerial])

      useEffect(() => {
        if (!loaded || typeof onTreesChange !== 'function') return
        const trees = bindings.map((binding) => {
          const connection = connections.find((item) => item.id === binding.connectionId) ?? null
          const title = typeof connection?.title === 'string' && connection.title !== ''
            ? connection.title
            : sshConnectionLabelOf(binding.connectionId)
          return { id: binding.connectionId, title, endpoint: sshEndpointKeyOf(connection) }
        })
        onTreesChange({ loaded: true, trees })
      }, [loaded, bindings, connections, onTreesChange])

      if (bindings.length === 0) return null
      return h(React.Fragment, null,
        bindings.map((binding) => {
          const connection = connections.find((item) => item.id === binding.connectionId) ?? null
          const endpoint = sshEndpointKeyOf(connection)
          return h(SshSession, {
            sessionId,
            remote,
            key: binding.connectionId,
            binding,
            connection,
            t,
            dark,
            iconTheme,
            showHidden: resolveSshShowHidden(treeHidden, binding.connectionId, endpoint),
            onShowHiddenChange: (next) => onSshShowHiddenChange?.(binding.connectionId, endpoint, next),
            refreshSerial,
            onOpen,
            onCrossDrop,
            onOpenTerminal,
            onReferenceDrag,
            openDocsUnder,
            forgetDocs,
            renameDocs,
            restoreSsh,
            sshClipboard,
            onSshClipboard,
            onSshPaste,
            onDetach: async (connectionId) => {
              const result = await runFileAction(remote, sessionId, {
                action: 'ssh-binding',
                op: 'clear',
                connectionId,
              }, 10000)
              return result?.ok === true
            },
            onDetached: (connectionId) => {
              setBindings((prev) => prev.filter((item) => item.connectionId !== connectionId))
            },
          })
        }),
      )
    }

    const MCP_AUTH_LABELS = {
      none: 'mcpAuthNone',
      bearer: 'mcpAuthBearer',
      apikey: 'mcpAuthApiKey',
      basic: 'mcpAuthBasic',
      oauth: 'mcpAuthOAuth',
    }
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

    function mcpErrorText(t, code) {
      return t(MCP_ERROR_KEYS[code] ?? 'mcpError')
    }

    async function mcpCall(remote, sessionId, payload, timeoutMs = 20000) {
      const result = await runFileAction(remote, sessionId, { action: 'mcp', ...payload }, timeoutMs)
      if (result?.ok !== true) return { ok: false, error: typeof result?.code === 'string' ? result.code : 'request-failed' }
      try {
        return JSON.parse(result.text)
      } catch {
        return { ok: false, error: 'invalid-response' }
      }
    }

    function mcpStatusKey(status) {
      switch (status?.state) {
        case 'connected': return 'mcpStatusConnected'
        case 'waiting-authorization': return 'mcpStatusWaitingAuth'
        case 'waiting-credentials': return 'mcpStatusWaitingCred'
        case 'connecting': return 'mcpStatusConnecting'
        case 'reconnecting': return 'mcpStatusReconnecting'
        case 'failed': return 'mcpStatusFailed'
        case 'closed': return 'mcpStatusClosed'
        default: return 'mcpStatusInactive'
      }
    }

    function mcpStatusText(t, status) {
      return t(mcpStatusKey(status)).replace('{count}', String(status?.toolCount ?? 0))
    }

    function mcpStatusClass(status) {
      if (status?.state === 'connected') return 'is-on'
      if (status?.state === 'connecting' || status?.state === 'reconnecting') return 'is-busy'
      if (status?.state === 'waiting-authorization' || status?.state === 'waiting-credentials') return 'is-warn'
      if (status?.state === 'failed' || status?.state === 'closed') return 'is-err'
      return ''
    }

    function mcpStatusDetail(server) {
      if (typeof server?.activationError === 'string' && server.activationError !== '') return server.activationError
      if (typeof server?.status?.lastError === 'string' && server.status.lastError !== '') return server.status.lastError
      return ''
    }

    function mcpAuthActive(authorization) {
      return ['starting', 'waiting-browser', 'exchanging', 'committing'].includes(authorization?.phase)
    }

    function McpServerDialog({ sessionId, remote, t, initial, onCancel, onSaved }) {
      const [name, setName] = useState(initial?.name ?? '')
      const [url, setUrl] = useState(initial?.url ?? '')
      const [authType, setAuthType] = useState(initial?.auth?.type ?? 'none')
      const [headerName, setHeaderName] = useState(initial?.auth?.header ?? 'X-API-Key')
      const [scope, setScope] = useState(initial?.auth?.scope ?? '')
      const [token, setToken] = useState('')
      const [username, setUsername] = useState('')
      const [password, setPassword] = useState('')
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      const submit = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        const server = { name: name.trim(), url: url.trim(), authType }
        if (initial?.id !== undefined) server.id = initial.id
        if (authType === 'apikey') server.headerName = headerName.trim()
        if (authType === 'oauth') server.scope = scope.trim()
        const payload = { op: 'save', server }
        if (authType === 'bearer' || authType === 'apikey') {
          if (token !== '') payload.secret = token
        } else if (authType === 'basic') {
          if (username !== '' || password !== '') {
            payload.username = username
            payload.password = password
          }
        }
        const result = await mcpCall(remote, sessionId, payload, 45000)
        if (result?.ok !== true) {
          setError(mcpErrorText(t, result?.error))
          setBusy(false)
          return
        }
        await onSaved()
      }

      const field = (labelKey, input) => h('label', { className: 'bpnd-mcp-field' },
        h('span', { className: 'bpnd-mcp-label' }, t(labelKey)),
        input)

      const keepHint = initial?.id === undefined ? undefined : t('mcpSecretKeep')

      return h(DialogLayer, null,
        h('div', { className: 'bpnd-dialog bpnd-mcp-dialog', role: 'dialog', 'aria-modal': 'true' },
          h('div', { className: 'bpnd-dialog-title' }, t(initial?.id === undefined ? 'mcpAddTitle' : 'mcpEditTitle')),
          field('mcpFieldName', h('input', {
            className: 'bpnd-dialog-input', type: 'text', value: name, maxLength: 32, autoFocus: true,
            onChange: (event) => setName(event.target.value),
          })),
          h('div', { className: 'bpnd-dialog-sub' }, t('mcpFieldNameHint')),
          field('mcpFieldUrl', h('input', {
            className: 'bpnd-dialog-input', type: 'url', value: url, maxLength: 4096,
            onChange: (event) => setUrl(event.target.value),
          })),
          field('mcpFieldAuth', h('select', {
            className: 'bpnd-dialog-input', value: authType,
            onChange: (event) => setAuthType(event.target.value),
          }, Object.keys(MCP_AUTH_LABELS).map((type) => h('option', { key: type, value: type }, t(MCP_AUTH_LABELS[type]))))),
          authType === 'apikey' ? field('mcpFieldHeader', h('input', {
            className: 'bpnd-dialog-input', type: 'text', value: headerName, maxLength: 128,
            onChange: (event) => setHeaderName(event.target.value),
          })) : null,
          authType === 'bearer' || authType === 'apikey' ? field('mcpFieldToken', h('input', {
            className: 'bpnd-dialog-input', type: 'password', value: token, autoComplete: 'off',
            placeholder: keepHint,
            onChange: (event) => setToken(event.target.value),
          })) : null,
          authType === 'basic' ? h(React.Fragment, null,
            field('mcpFieldUsername', h('input', {
              className: 'bpnd-dialog-input', type: 'text', value: username, autoComplete: 'off',
              onChange: (event) => setUsername(event.target.value),
            })),
            field('mcpFieldPassword', h('input', {
              className: 'bpnd-dialog-input', type: 'password', value: password, autoComplete: 'off',
              placeholder: keepHint,
              onChange: (event) => setPassword(event.target.value),
            }))) : null,
          authType === 'oauth' ? h(React.Fragment, null,
            field('mcpFieldScope', h('input', {
              className: 'bpnd-dialog-input', type: 'text', value: scope, maxLength: 512,
              onChange: (event) => setScope(event.target.value),
            })),
            h('div', { className: 'bpnd-dialog-sub' }, t('mcpOAuthHint'))) : null,
          error === '' ? null : h('div', { className: 'bpnd-dialog-error' }, error),
          h('div', { className: 'bpnd-dialog-actions' },
            h('button', { type: 'button', className: 'bpnd-dialog-btn', disabled: busy, onClick: onCancel }, t('mcpCancel')),
            h('button', { type: 'button', className: 'bpnd-dialog-btn is-primary', disabled: busy, onClick: () => { void submit() } }, t('mcpSave'))),
        ))
    }

    function McpPanel({ sessionId, remote, t }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')
      const [dialog, setDialog] = useState(null)
      const alive = useRef(true)

      const refresh = useCallback(async () => {
        if (typeof sessionId !== 'string' || sessionId === '') return
        const result = await mcpCall(remote, sessionId, { op: 'list' })
        if (!alive.current) return
        if (result?.ok === true) {
          setData(result)
          setError('')
        } else {
          setError(mcpErrorText(t, result?.error))
        }
      }, [remote, sessionId, t])

      useEffect(() => {
        alive.current = true
        let cancelled = false
        let timer
        const tick = async () => {
          if (cancelled) return
          await refresh()
          if (!cancelled) timer = setTimeout(tick, 2000)
        }
        void tick()
        return () => {
          cancelled = true
          alive.current = false
          clearTimeout(timer)
        }
      }, [refresh])

      const act = async (server, op, extra = {}) => {
        setBusy(server.id)
        setError('')
        const result = await mcpCall(remote, sessionId, { op, serverId: server.id, ...extra }, 45000)
        if (!alive.current) return
        const actionError = result?.ok === true ? '' : mcpErrorText(t, result?.error)
        if (actionError !== '') setError(actionError)
        await refresh()
        if (!alive.current) return
        if (actionError !== '') setError(actionError)
        setBusy('')
        if (result?.ok === true && op === 'authorize') setTimeout(() => { void refresh() }, 700)
      }

      const remove = async (server) => {
        setBusy(server.id)
        setError('')
        const result = await mcpCall(remote, sessionId, { op: 'delete', serverId: server.id }, 45000)
        if (!alive.current) return
        if (result?.ok !== true) setError(mcpErrorText(t, result?.error))
        else setDialog(null)
        await refresh()
        if (alive.current) setBusy('')
      }

      const servers = Array.isArray(data?.servers) ? data.servers : []
      const attachments = Array.isArray(data?.attachments) ? data.attachments : []
      return h('div', {
        className: 'bpnd-mcp-panel',
        onContextMenu: (event) => event.stopPropagation(),
        onMouseDown: (event) => event.stopPropagation(),
      },
        h('div', { className: 'bpnd-mcp-toolbar' },
          h('span', { className: 'bpnd-mcp-heading' }, t('mcpTitle')),
          h('button', {
            type: 'button', className: 'bpnd-dialog-btn bpnd-mcp-tool',
            onClick: () => setDialog({ mode: 'add' }),
          }, t('mcpAdd')),
          h('button', {
            type: 'button', className: 'bpnd-dialog-btn bpnd-mcp-tool',
            title: t('refresh'), 'aria-label': t('refresh'),
            onClick: () => { void refresh() },
          }, h(RefreshIcon))),
        h('div', { className: 'bpnd-mcp-hint' }, t('mcpAttachHint')),
        error === '' ? null : h('div', { className: 'bpnd-mcp-error' }, error),
        data === null ? h('div', { className: 'bpnd-mcp-empty' }, t('loading'))
          : servers.length === 0 ? h('div', { className: 'bpnd-mcp-empty' }, t('mcpEmpty'))
            : h('div', { className: 'bpnd-mcp-list' }, servers.map((server) => {
              const attached = attachments.includes(server.id)
              const authorization = server.authorization
              const authUrl = typeof authorization?.authorizationUrl === 'string' ? authorization.authorizationUrl : ''
              const working = busy === server.id
              return h('div', { className: 'bpnd-mcp-card', key: server.id },
                h('div', { className: 'bpnd-mcp-card-head' },
                  h('span', { className: 'bpnd-mcp-card-name', title: server.name }, server.name),
                  h('span', { className: 'bpnd-mcp-badge' }, t(MCP_AUTH_LABELS[server.auth?.type] ?? 'mcpAuthNone'))),
                h('div', { className: 'bpnd-mcp-url', title: server.url }, server.url),
                attached ? h('div', { className: 'bpnd-mcp-status' },
                  h('span', {
                    className: 'bpnd-att-ssh-state ' + mcpStatusClass(server.status),
                    role: 'img',
                    title: mcpStatusText(t, server.status),
                    'aria-label': mcpStatusText(t, server.status),
                  }),
                  h('span', null, mcpStatusText(t, server.status))) : null,
                attached && server.auth?.type === 'oauth' && authUrl !== ''
                  ? h('a', { className: 'bpnd-mcp-link', href: authUrl, target: '_blank', rel: 'noopener noreferrer' }, t('mcpOpenAuth'))
                  : attached && server.auth?.type === 'oauth' && !mcpAuthActive(authorization)
                    ? h('button', {
                      type: 'button', className: 'bpnd-mcp-link bpnd-mcp-link-button',
                      disabled: working, onClick: () => { void act(server, 'authorize') },
                    }, t('mcpOAuthStart'))
                    : null,
                h('div', { className: 'bpnd-mcp-actions' },
                  h('button', {
                    type: 'button', className: 'bpnd-dialog-btn',
                    disabled: working,
                    onClick: () => { void act(server, attached ? 'detach' : 'attach') },
                  }, t(attached ? 'mcpDetach' : 'mcpAttach')),
                  h('button', {
                    type: 'button', className: 'bpnd-dialog-btn', disabled: working,
                    onClick: () => setDialog({ mode: 'edit', server }),
                  }, t('mcpEdit')),
                  h('button', {
                    type: 'button', className: 'bpnd-dialog-btn', disabled: working,
                    onClick: () => setDialog({ mode: 'delete', server }),
                  }, t('mcpDelete'))))
            })),
        dialog?.mode === 'add' || dialog?.mode === 'edit'
          ? h(McpServerDialog, {
            sessionId, remote, t,
            initial: dialog.mode === 'edit' ? dialog.server : undefined,
            onCancel: () => setDialog(null),
            onSaved: async () => { setDialog(null); await refresh() },
          })
          : null,
        dialog?.mode === 'delete' ? h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('mcpDeleteTitle')),
            h('div', { className: 'bpnd-dialog-sub' },
              t('mcpDeleteText').replace('{name}', dialog.server.name)),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn',
                onClick: () => setDialog(null),
              }, t('mcpCancel')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-danger', disabled: busy === dialog.server.id,
                onClick: () => { void remove(dialog.server) },
              }, t('mcpDelete'))))) : null,
      )
    }

    function ResourceConnectionArea({ sessionId, remote, t, sshProps }) {
      const [tab, setTab] = useState('ssh')
      return h(React.Fragment, null,
        h('div', { className: 'bpnd-connection-tabs', role: 'tablist' },
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': tab === 'ssh',
            className: 'bpnd-connection-tab' + (tab === 'ssh' ? ' is-active' : ''),
            onClick: () => setTab('ssh'),
          }, t('sshTitle')),
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': tab === 'mcp',
            className: 'bpnd-connection-tab' + (tab === 'mcp' ? ' is-active' : ''),
            onClick: () => setTab('mcp'),
          }, t('mcpTab'))),
        tab === 'mcp'
          ? h(McpPanel, { sessionId, remote, t })
          : h(SshFolders, sshProps))
    }

    function McpChatBar({ sessionId, remote, t }) {
      const [data, setData] = useState(null)
      const [open, setOpen] = useState(false)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const alive = useRef(true)

      const refresh = useCallback(async () => {
        if (typeof sessionId !== 'string' || sessionId === '') return
        const result = await mcpCall(remote, sessionId, { op: 'list' })
        if (!alive.current) return
        if (result?.ok === true) {
          setData(result)
          setError('')
        } else {
          setError(mcpErrorText(t, result?.error))
        }
      }, [remote, sessionId, t])

      useEffect(() => {
        alive.current = true
        let cancelled = false
        let timer
        const tick = async () => {
          if (cancelled) return
          await refresh()
          if (!cancelled) timer = setTimeout(tick, 4000)
        }
        void tick()
        return () => {
          cancelled = true
          alive.current = false
          clearTimeout(timer)
        }
      }, [refresh])

      const act = async (server, op, extra = {}) => {
        setBusy(server.id)
        setError('')
        const result = await mcpCall(remote, sessionId, { op, serverId: server.id, ...extra }, 45000)
        if (!alive.current) return
        const actionError = result?.ok === true ? '' : mcpErrorText(t, result?.error)
        if (actionError !== '') setError(actionError)
        await refresh()
        if (!alive.current) return
        if (actionError !== '') setError(actionError)
        setBusy('')
        if (result?.ok === true && op === 'authorize') setTimeout(() => { void refresh() }, 700)
      }

      if (data === null) return null
      const servers = Array.isArray(data.servers) ? data.servers : []
      if (servers.length === 0) return null
      const attachments = Array.isArray(data.attachments) ? data.attachments : []
      const priorities = Array.isArray(data.priorities) ? data.priorities : []
      const attachedServers = servers.filter((server) => attachments.includes(server.id))
      const visibleAttached = attachedServers.slice(0, 2)
      const hiddenAttached = attachedServers.length - visibleAttached.length
      return h('div', {
        className: 'bpnd-mcp-chat-host',
        onContextMenu: (event) => event.stopPropagation(),
      },
        h('div', { className: 'bpnd-mcp-chat' },
          h('div', { className: 'bpnd-mcp-chat-bar' },
            h('button', {
              type: 'button', className: 'bpnd-dialog-btn bpnd-mcp-chat-toggle',
              'aria-expanded': open,
              onClick: () => setOpen((value) => !value),
            }, t('mcpChat') + (attachedServers.length === 0 ? '' : ` · ${attachedServers.length}`)),
            attachedServers.length === 0
              ? null
              : visibleAttached.map((server) => {
                const priorityOn = priorities.includes(server.id)
                const working = busy === server.id
                return h('span', { className: 'bpnd-mcp-chip', key: server.id },
                  h('span', {
                    className: 'bpnd-att-ssh-state ' + mcpStatusClass(server.status),
                    role: 'img',
                    title: mcpStatusText(t, server.status) + (mcpStatusDetail(server) === '' ? '' : `: ${mcpStatusDetail(server)}`),
                    'aria-label': mcpStatusText(t, server.status),
                  }),
                  h('span', { className: 'bpnd-mcp-chip-name' }, server.name),
                  h('button', {
                    type: 'button', className: 'bpnd-mcp-priority-star' + (priorityOn ? ' is-on' : ''),
                    title: t(priorityOn ? 'mcpPriorityTitleOn' : 'mcpPriorityTitleOff'),
                    'aria-label': t('mcpPreferLabel'),
                    'aria-pressed': priorityOn, disabled: working,
                    onClick: () => { void act(server, 'priority', { enabled: !priorityOn }) },
                  }, h('span', { 'aria-hidden': 'true' }, priorityOn ? '★' : '☆')),
                  h('button', {
                    type: 'button', className: 'bpnd-mcp-detach',
                    title: t('mcpDetach'), 'aria-label': t('mcpDetach'),
                    disabled: working,
                    onClick: () => { void act(server, 'detach') },
                  }, h('span', { 'aria-hidden': 'true' }, '×')))
              }),
            hiddenAttached > 0 ? h('button', {
              type: 'button', className: 'bpnd-mcp-chat-more',
              title: t('mcpShowAll'), 'aria-label': t('mcpShowAll'),
              onClick: () => setOpen(true),
            }, `+${hiddenAttached}`) : null,
          ),
          open ? h('div', { className: 'bpnd-mcp-chat-list' },
            servers.map((server) => {
              const attached = attachments.includes(server.id)
              const authorization = server.authorization
              const authUrl = typeof authorization?.authorizationUrl === 'string' ? authorization.authorizationUrl : ''
              const working = busy === server.id
              const priorityOn = priorities.includes(server.id)
              return h('div', { className: 'bpnd-mcp-chat-row', key: server.id },
                h('button', {
                  type: 'button', className: 'bpnd-mcp-chat-choice' + (attached ? ' is-on' : ''),
                  title: t(attached ? 'mcpDetach' : 'mcpAttach'),
                  'aria-pressed': attached, disabled: working,
                  onClick: () => { void act(server, attached ? 'detach' : 'attach') },
                },
                  h('span', { className: 'bpnd-mcp-chat-mark', 'aria-hidden': 'true' }, attached ? '✓' : ''),
                  h('span', { className: 'bpnd-mcp-chat-name' }, server.name),
                  h('span', { className: 'bpnd-mcp-chat-auth' }, t(MCP_AUTH_LABELS[server.auth?.type] ?? 'mcpAuthNone'))),
                attached ? h('button', {
                  type: 'button', className: 'bpnd-mcp-priority-star' + (priorityOn ? ' is-on' : ''),
                  title: t(priorityOn ? 'mcpPriorityTitleOn' : 'mcpPriorityTitleOff'),
                  'aria-pressed': priorityOn, disabled: working,
                  onClick: () => { void act(server, 'priority', { enabled: !priorityOn }) },
                }, h('span', { 'aria-hidden': 'true' }, priorityOn ? '★' : '☆')) : null,
                attached && server.auth?.type === 'oauth' && authUrl !== ''
                  ? h('a', { className: 'bpnd-mcp-link', href: authUrl, target: '_blank', rel: 'noopener noreferrer' }, t('mcpOpenAuth'))
                  : attached && server.auth?.type === 'oauth' && !mcpAuthActive(authorization)
                    ? h('button', {
                      type: 'button', className: 'bpnd-mcp-link bpnd-mcp-link-button',
                      disabled: working, onClick: () => { void act(server, 'authorize') },
                    }, t('mcpOAuthStart'))
                    : null,
                attached && mcpStatusDetail(server) !== ''
                  ? h('div', { className: 'bpnd-mcp-chat-detail' }, mcpStatusDetail(server))
                  : null)
            })) : null,
          error === '' ? null : h('div', { className: 'bpnd-mcp-error' }, error)),
      )
    }

    function Tree({ sessionId, remote, workspacePath, restoreTree, onOpen, onContextMenu, t, showHidden, refreshSerial, expandRequest, activePath, revealRequest, renaming, creating, clipboard, selected, selectionAnchor, onSelectionChange, onSelectionKind, onRenameCommit, onRenameCancel, onCreateCommit, onCreateCancel, onCreateFile, onCreateFolder, onWatchFailed, onMove, onCopy, onReferenceDrag, onCrossDrop, iconTheme, treeZoom, dark, footer }) {
      const restoredExpanded = useRef(null)
      if (restoredExpanded.current === null) {
        restoredExpanded.current = Array.isArray(restoreTree?.expanded)
          ? restoreTree.expanded.filter((path) => typeof path === 'string' && path !== '' && !path.startsWith('/') && !path.split('/').includes('..'))
          : loadLocalTreeState(sessionId)
      }
      const [expanded, setExpanded] = useState(() => new Set(['', ...restoredExpanded.current]))
      const treePersistReady = useRef(false)
      const [nodes, setNodes] = useState(() => new Map())
      const [dragging, setDragging] = useState(null)
      const [dropDir, setDropDir] = useState(null)
      const [dropCopy, setDropCopy] = useState(false)
      const [marquee, setMarquee] = useState(null)
      const treeRef = useRef(null)
      const marqueeCleanup = useRef(null)
      const suppressClick = useRef(false)
      const alive = useRef(true)
      const nodesRef = useRef(nodes)
      const watches = useRef(new Map())
      const timers = useRef(new Map())
      const expandHandled = useRef(0)
      const lastActive = useRef(activePath ?? '')
      const revealHandled = useRef(0)
      const [sizes, setSizes] = useState(() => new Map())
      const sizesRef = useRef(sizes)
      const sizeRequests = useRef(new Set())

      useEffect(() => { sizesRef.current = sizes }, [sizes])
      useEffect(() => {
        setSizes(new Map())
        sizesRef.current = new Map()
        sizeRequests.current.clear()
      }, [refreshSerial])

      // The guide line of the folder that holds the primary selection stays lit;
      // every other line fades in only while the pointer is over the tree.
      const primaryPath = selectionAnchor != null && selected.has(selectionAnchor)
        ? selectionAnchor
        : (selected.size > 0 ? selected.values().next().value : null)
      const activeParentPath = primaryPath === null ? '' : primaryPath.split('/').slice(0, -1).join('/')
      const activeLevel = primaryPath === null ? -1 : primaryPath.split('/').length - 2

      useEffect(() => { nodesRef.current = nodes }, [nodes])

      useEffect(() => () => {
        alive.current = false
        for (const controller of watches.current.values()) controller.abort()
        watches.current.clear()
        for (const timer of timers.current.values()) clearTimeout(timer)
        timers.current.clear()
      }, [])

      useEffect(() => () => {
        marqueeCleanup.current?.()
      }, [])

      const load = useCallback(async (path, silent) => {
        const current = nodesRef.current.get(path)
        if (!silent || current === undefined || current.status !== 'ready') {
          setNodes((prev) => new Map(prev).set(path, { status: 'loading' }))
        }
        const read = async () => {
          try {
            // The remote rejects an empty path; `.` resolves to the workspace root.
            const result = await remote.workspaceFiles.list(sessionId, path === '' ? '.' : path)
            if (result && result.ok === true) {
              return { status: 'ready', entries: sorted(result.value.entries ?? []), truncated: result.value.truncated === true }
            }
            return {
              status: 'error',
              code: result?.error?.code,
              error: result?.error?.message ?? t('error'),
            }
          } catch (error) {
            return { status: 'error', error: String(error?.message ?? error) }
          }
        }
        let next = await read()
        // A folder that was deleted and created again moments ago can still be
        // missing in the Host resolve cache; retry briefly before reporting it.
        for (let attempt = 0; attempt < 2 && next.status === 'error' && next.code === 'workspace-file/not-found'; attempt += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 150 * (attempt + 1)) })
          if (!alive.current) return
          next = await read()
        }
        if (!alive.current) return
        if (next.status === 'error' && next.code === 'workspace-file/not-found') {
          next = { status: 'error', error: 'notFound' }
        }
        setNodes((prev) => new Map(prev).set(path, next))
      }, [remote, sessionId, t])

      const loadRef = useRef(load)
      useEffect(() => { loadRef.current = load }, [load])

      /** Fetch one file size for its hover tooltip, at most once per refresh. */
      const loadSize = useCallback(async (path) => {
        if (sizesRef.current.has(path) || sizeRequests.current.has(path)) return
        const stat = remote?.workspaceFiles?.stat
        if (typeof stat !== 'function') return
        sizeRequests.current.add(path)
        try {
          const result = await stat(sessionId, path)
          if (!alive.current || !result) return
          const value = result.ok === true ? result.value : result
          const size = value?.size ?? value?.stat?.size ?? value?.entry?.size
          if (typeof size !== 'number' || !Number.isFinite(size)) return
          setSizes((current) => {
            if (current.get(path) === size) return current
            const next = new Map(current)
            next.set(path, size)
            return next
          })
        } catch {
          // A missing stat is not an error worth surfacing in the tree.
        } finally {
          sizeRequests.current.delete(path)
        }
      }, [remote, sessionId])

      /** Coalesce bursts of change frames into one re-read per folder. */
      const schedule = useCallback((path) => {
        const pending = timers.current.get(path)
        if (pending !== undefined) clearTimeout(pending)
        timers.current.set(path, setTimeout(() => {
          timers.current.delete(path)
          void loadRef.current(path, true)
        }, 150))
      }, [])

      /**
       * Follow one folder's direct entries. The Host may close a change stream at
       * any time (watch failure, folder gone, restart), so the loop reopens it with
       * a backoff instead of letting live updates die until the next reload. The
       * map keeps this controller, so collapsing the folder still aborts the loop.
       */
      const watch = useCallback((path) => {
        if (typeof remote.workspaceFiles?.changes !== 'function') return
        if (watches.current.has(path)) return
        const controller = new AbortController()
        watches.current.set(path, controller)
        const target = path === '' ? '.' : path
        void (async () => {
          let failures = 0
          let failureReported = false
          while (alive.current && !controller.signal.aborted) {
            let received = false
            try {
              for await (const frame of remote.workspaceFiles.changes(sessionId, target, controller.signal)) {
                if (!alive.current || controller.signal.aborted) return
                if (frame && frame.kind === 'change') {
                  received = true
                  failures = 0
                  if (failureReported) {
                    failureReported = false
                    onWatchFailed?.(false)
                  }
                  schedule(path)
                }
              }
            } catch (error) {
              if (controller.signal.aborted || !alive.current) return
              if (!failureReported) {
                failureReported = true
                onWatchFailed?.(true)
              }
              console.warn('[bpnd-ide] change watch ended for', target, error)
            }
            if (controller.signal.aborted || !alive.current) return
            // A normal end means the Host closed the feed; wait before reopening.
            if (!received) failures += 1
            const delay = Math.min(5000, 400 * Math.max(1, failures))
            await new Promise((resolve) => { setTimeout(resolve, delay) })
          }
        })().finally(() => {
          if (watches.current.get(path) === controller) watches.current.delete(path)
        })
      }, [remote, sessionId, schedule, onWatchFailed])

      /** Stop watching one folder; the root stays watched for the tree's lifetime. */
      const unwatch = useCallback((path) => {
        if (path === '') return
        const controller = watches.current.get(path)
        if (controller !== undefined) {
          controller.abort()
          watches.current.delete(path)
        }
      }, [])

      useEffect(() => {
        watch('')
        void load('', false)
        for (const path of restoredExpanded.current) {
          void load(path, false)
          watch(path)
        }
      }, [watch, load])

      // Expanded local folders survive a page refresh.
      useEffect(() => {
        const value = { expanded: [...expanded].filter((path) => path !== '') }
        writeStoreSlot(`bpnd-ide.tree.v1:${workspaceStorageKey(sessionId)}`, value)
        if (!treePersistReady.current) {
          treePersistReady.current = true
          return undefined
        }
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { localTree: value },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          // Switching DSH sessions must not drop the last state change.
          persist()
        }
      }, [expanded, remote, sessionId])

      const toggle = useCallback((path) => {
        if (expanded.has(path)) {
          unwatch(path)
          setExpanded((prev) => {
            const next = new Set(prev)
            next.delete(path)
            return next
          })
          return
        }
        setExpanded((prev) => new Set(prev).add(path))
        if (!nodesRef.current.has(path)) void load(path, false)
        watch(path)
      }, [expanded, load, watch, unwatch])

      const refresh = useCallback(() => {
        for (const path of ['', ...expanded]) {
          void load(path, true)
          watch(path)
        }
      }, [expanded, load, watch])

      // The header menu's Refresh is an action on this tree: the serial is a
      // one-way trigger, and the ref keeps the latest closure without making the
      // effect re-run when folders are expanded.
      const refreshRef = useRef(refresh)
      useEffect(() => { refreshRef.current = refresh }, [refresh])
      useEffect(() => {
        if (refreshSerial === 0) return
        refreshRef.current()
      }, [refreshSerial])

      // A safety net for the change feed: the Host stream can end silently, and
      // then the tree stayed frozen until a manual refresh. Re-reading the
      // folders already listed is cheap, so poll them while the page is visible
      // and refresh at once when the page becomes visible again.
      useEffect(() => {
        const tick = () => {
          if (document.visibilityState === 'hidden') return
          refreshRef.current()
        }
        const timer = window.setInterval(tick, 5000)
        const onVisible = () => {
          if (document.visibilityState === 'visible') refreshRef.current()
        }
        document.addEventListener('visibilitychange', onVisible)
        window.addEventListener('focus', onVisible)
        return () => {
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
          window.removeEventListener('focus', onVisible)
        }
      }, [])

      // Expand the folder a create action targeted, so its new child is visible.
      useEffect(() => {
        if (expandRequest === null || expandRequest === undefined) return
        if (expandRequest.serial === expandHandled.current) return
        expandHandled.current = expandRequest.serial
        const path = expandRequest.path
        if (path === '') return
        setExpanded((prev) => {
          if (prev.has(path)) return prev
          const next = new Set(prev)
          next.add(path)
          return next
        })
        void load(path, true)
        watch(path)
      }, [expandRequest, load, watch])

      const dragStart = (event, path, isDir) => {
        const inSelection = selected.has(path)
        const chosen = inSelection
          ? visible.filter((item) => selected.has(item.path))
          : [{ path, kind: isDir ? 'folder' : 'file' }]
        const outer = new Set(outermostPaths(chosen.map((item) => item.path)))
        const items = chosen.filter((item) => outer.has(item.path))
        const dragItems = items.length > 0 ? items : [{ path, kind: isDir ? 'folder' : 'file' }]
        if (!inSelection) onSelectionChange([path], path)
        event.dataTransfer.effectAllowed = 'copyMove'
        event.dataTransfer.setData('text/plain', dragItems.map((item) => referenceToken(item.path, item.kind === 'folder')).join(' '))
        setCopyPayload(event, {
          kind: 'local',
          path,
          itemKind: isDir ? 'dir' : 'file',
          items: dragItems.map((item) => ({ path: item.path, itemKind: item.kind === 'folder' ? 'dir' : 'file' })),
        })
        onReferenceDrag?.(dragItems)
        setDragging({ items: dragItems, source: path })
      }

      const dragEnd = () => {
        setDragging(null)
        setDropDir(null)
        setDropCopy(false)
      }

      const canDrop = (dir, copy) => {
        if (dragging === null || dragging.items.length === 0) return false
        for (const item of dragging.items) {
          if (dir === item.path) return false
          if (item.kind === 'folder' && dir.startsWith(`${item.path}/`)) return false
        }
        // Moving every selected item into its current parent is a no-op;
        // a Ctrl-copy there creates copies and is allowed.
        if (!copy && dragging.items.every((item) => parentOf(item.path) === dir)) return false
        return true
      }

      const overDir = (dir, copy, event) => {
        const payload = readCopyPayload(event)
        if ((payload !== null && payload.kind === 'ssh') || hasCopyType(event, 'ssh')) {
          if (dropDir !== dir) setDropDir(dir)
          if (!dropCopy) setDropCopy(true)
          return 'copy'
        }
        if (!canDrop(dir, copy)) return false
        if (dropDir !== dir) setDropDir(dir)
        if (dropCopy !== copy) setDropCopy(copy)
        return copy ? 'copy' : 'move'
      }

      const leaveDir = (dir) => {
        if (dropDir === dir) {
          setDropDir(null)
          setDropCopy(false)
        }
      }

      const dropInto = (dir, copy, event) => {
        const payload = readCopyPayload(event)
        if (payload !== null && payload.kind === 'ssh') {
          setDragging(null)
          setDropDir(null)
          setDropCopy(false)
          if (typeof onCrossDrop === 'function') onCrossDrop(payload, { kind: 'local', path: dir })
          return
        }
        if (dragging === null || !canDrop(dir, copy)) {
          dragEnd()
          return
        }
        const items = dragging.items.map((item) => item.path)
        setDragging(null)
        setDropDir(null)
        setDropCopy(false)
        if (copy) onCopy(items, dir)
        else onMove(items, dir)
      }

      const visible = []

      const selectRow = (path, event) => {
        if (event.shiftKey) {
          const from = visible.findIndex((item) => item.path === selectionAnchor)
          const to = visible.findIndex((item) => item.path === path)
          if (from >= 0 && to >= 0) {
            const [lo, hi] = from < to ? [from, to] : [to, from]
            onSelectionChange(visible.slice(lo, hi + 1).map((item) => item.path), selectionAnchor)
            return
          }
          onSelectionChange([path], path)
          return
        }
        if (event.ctrlKey || event.metaKey) {
          const next = new Set(selected)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          onSelectionChange([...next], path)
          return
        }
        onSelectionChange([path], path)
      }

      const selectContext = (path) => {
        if (!selected.has(path)) onSelectionChange([path], path)
      }

      const rows = []
      const note = (key, path, depth, text, error) => rows.push(h('div', {
        key: `${path}:${key}`, className: 'bpnd-note' + (error ? ' is-error' : ''),
        style: { paddingLeft: `${(10 + depth * (iconTheme === ICON_THEME_VSCODE ? 11 : 14)) / BASE_PX}em` },
      }, text))

      const walk = (path, depth) => {
        const node = nodes.get(path)
        if (!node) return
        if (node.status === 'loading') { note('loading', path, depth, t('loading')); return }
        if (node.status === 'error') { note('error', path, depth, uiText(t, node.error), true); return }
        if (node.status !== 'ready') return
        const pendingCreate = creating !== null && creating.dir === path
        if (pendingCreate) {
          rows.push(h(CreateRow, {
            key: `create:${path}:${creating.kind}`,
            kind: creating.kind,
            depth,
            defaultName: uniqueEntryName(
              creating.kind === 'folder' ? t('newFolder') : t('newFile'),
              node.entries,
            ),
            busy: creating.busy,
            onCommit: onCreateCommit,
            onCancel: onCreateCancel,
            theme: iconTheme,
            dark,
          }))
        }
        const items = node.entries.filter((entry) => visibleTreeEntry(entry, showHidden))
        if (items.length === 0 && path !== '' && !pendingCreate) { note('empty', path, depth, t('emptyFolder')); return }
        for (const entry of items) {
          const childPath = path === '' ? entry.name : `${path}/${entry.name}`
          visible.push({ path: childPath, kind: entry.type === 'directory' ? 'folder' : 'file' })
          rows.push(h(Row, {
            key: childPath,
            node: entry,
            path: childPath,
            depth,
            expanded,
            onToggle: toggle,
            onOpen,
            onContextMenu,
            editing: renaming?.path === childPath,
            busy: renaming?.path === childPath ? renaming.busy : false,
            onRenameCommit,
            onRenameCancel,
            isSelected: selected.has(childPath),
            onSelect: (event) => selectRow(childPath, event),
            onSelectContext: () => selectContext(childPath),
            dragging: dragging?.items.some((item) => item.path === childPath) === true,
            dropTarget: dropDir === childPath,
            dropCopy: dropDir === childPath && dropCopy,
            cut: clipboard?.mode === 'cut' && clipboard.items.some((item) => item.path === childPath) === true,
            size: typeof entry.size === 'number' ? entry.size : sizes.get(childPath),
            onHover: typeof entry.size === 'number' ? undefined : loadSize,
            onDragStartRow: (event) => dragStart(event, childPath, entry.type === 'directory'),
            onDragEndRow: dragEnd,
            onDragOverDir: (event) => overDir(childPath, event.ctrlKey, event),
            onDragLeaveDir: () => leaveDir(childPath),
            onDropDir: (event) => dropInto(childPath, event.ctrlKey, event),
            theme: iconTheme,
            dark,
            activeLevel,
            activePath: activeParentPath,
          }))
          if (entry.type === 'directory' && expanded.has(childPath)) walk(childPath, depth + 1)
        }
        if (node.truncated) note('cut', path, depth, t('truncated'))
      }
      walk('', 0)

      const rootDragOver = (event) => {
        if (event.target instanceof Element && event.target.closest('.bpnd-row') !== null) return
        const effect = overDir('', event.ctrlKey, event)
        if (effect !== 'move' && effect !== 'copy') return
        event.preventDefault()
        event.dataTransfer.dropEffect = effect
      }

      const rootDragLeave = (event) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        leaveDir('')
      }

      const rootDrop = (event) => {
        if (event.target instanceof Element && event.target.closest('.bpnd-row') !== null) return
        if (hasCopyType(event, 'ssh')) {
          event.preventDefault()
          dropInto('', true, event)
          return
        }
        const copy = event.ctrlKey === true
        if (!canDrop('', copy)) return
        event.preventDefault()
        dropInto('', copy, event)
      }

      // A one-row tail closes the list: it is a plain, comfortable target for
      // dropping a remote entry onto this area's root.
      const tailDragOver = (event) => {
        event.stopPropagation()
        const effect = overDir('', event.ctrlKey, event)
        if (effect !== 'move' && effect !== 'copy') return
        event.preventDefault()
        event.dataTransfer.dropEffect = effect
      }

      const tailDragLeave = () => leaveDir('')

      const tailDrop = (event) => {
        event.stopPropagation()
        if (hasCopyType(event, 'ssh')) {
          event.preventDefault()
          dropInto('', true, event)
          return
        }
        const copy = event.ctrlKey === true
        if (!canDrop('', copy)) return
        event.preventDefault()
        dropInto('', copy, event)
      }

      const startMarquee = (event) => {
        if (event.button !== 0) return
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest('.bpnd-row-drag, button, input, .bpnd-toolbar, .bpnd-chev') !== null) return
        const scroller = target.closest('.bpnd-rows')
        if (scroller === null) return
        const rect = scroller.getBoundingClientRect()
        if (event.clientX > rect.left + scroller.clientWidth || event.clientY > rect.top + scroller.clientHeight) return
        event.preventDefault()
        marqueeCleanup.current?.()
        const startX = event.clientX
        const startY = event.clientY
        const additive = event.ctrlKey || event.metaKey
        const base = additive ? new Set(selected) : new Set()
        let moved = false

        const collect = (x1, y1, x2, y2) => {
          const root = treeRef.current
          if (root === null) return []
          const minX = Math.min(x1, x2)
          const maxX = Math.max(x1, x2)
          const minY = Math.min(y1, y2)
          const maxY = Math.max(y1, y2)
          const hits = []
          for (const row of root.querySelectorAll('.bpnd-row[data-path]')) {
            const box = row.getBoundingClientRect()
            if (box.right < minX || box.left > maxX || box.bottom < minY || box.top > maxY) continue
            const path = row.getAttribute('data-path')
            if (path !== null) hits.push(path)
          }
          return hits
        }

        const cleanup = () => {
          document.removeEventListener('mousemove', onMove)
          document.removeEventListener('mouseup', onUp)
          if (marqueeCleanup.current === cleanup) marqueeCleanup.current = null
        }

        const onMove = (move) => {
          if (!moved) {
            if (Math.abs(move.clientX - startX) <= 3 && Math.abs(move.clientY - startY) <= 3) return
            moved = true
            // Only a real marquee drag consumes the following click; a plain
            // click on the empty part of a row still opens the row.
            suppressClick.current = true
          }
          setMarquee({ x1: startX, y1: startY, x2: move.clientX, y2: move.clientY })
          const hits = collect(startX, startY, move.clientX, move.clientY)
          const next = additive ? new Set([...base, ...hits]) : new Set(hits)
          if (next.size === 0 && !additive) onSelectionChange([], '')
          else onSelectionChange([...next], hits[0] ?? (additive ? selectionAnchor : ''))
        }

        const onUp = () => {
          cleanup()
          setMarquee(null)
          if (moved || additive) return
          // A plain click on the empty area restores the active document's row
          // (or its nearest visible ancestor); with no open documents it clears.
          const current = activePath ?? ''
          if (current === '') {
            if (selected.size > 0 || selectionAnchor !== '') onSelectionChange([], '')
            return
          }
          const target = visibleTarget(current)
          if (target !== undefined) {
            onSelectionChange([target], target)
            scrollPathIntoView(target)
          }
        }

        marqueeCleanup.current = cleanup
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
      }

      const onClickCapture = (event) => {
        if (!suppressClick.current) return
        suppressClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }

      /** The rendered row for one workspace path, if it is currently visible. */
      const findRow = useCallback((path) => {
        const root = treeRef.current
        if (root === null) return undefined
        for (const row of root.querySelectorAll('.bpnd-row[data-path]')) {
          if (row.getAttribute('data-path') === path) return row
        }
        return undefined
      }, [])

      const scrollPathIntoView = useCallback((path) => {
        const row = findRow(path)
        if (row !== undefined) row.scrollIntoView({ block: 'nearest' })
      }, [findRow])

      /** The file itself when visible, otherwise its nearest visible ancestor. */
      const visibleTarget = useCallback((path) => {
        if (findRow(path) !== undefined) return path
        let current = path
        while (current.includes('/')) {
          current = current.slice(0, current.lastIndexOf('/'))
          if (findRow(current) !== undefined) return current
        }
        return undefined
      }, [findRow])

      // Tell the panel whether the selection anchor is a file or a folder, so
      // the header create buttons can choose the destination directory.
      useEffect(() => {
        const anchor = selectionAnchor ?? ''
        if (anchor === '') {
          onSelectionKind?.(null)
          return
        }
        const kind = findRow(anchor)?.getAttribute('data-kind')
        onSelectionKind?.(kind === 'folder' || kind === 'file' ? kind : null)
      }, [selectionAnchor, selected, findRow, onSelectionKind])

      // The tree selection follows the active tab; a file inside a collapsed
      // folder shows its nearest visible folder instead.
      useEffect(() => {
        const current = activePath ?? ''
        const previous = lastActive.current
        lastActive.current = current
        if (current === '') {
          if (previous !== '') onSelectionChange([], '')
          return
        }
        // An explicit reveal selects the file itself, even before its row is
        // rendered; the nearest visible folder must not replace that selection.
        if (revealRequest !== null && revealRequest !== undefined && revealRequest.path === current) {
          onSelectionChange([current], current)
          if (findRow(current) !== undefined) scrollPathIntoView(current)
          return
        }
        const target = visibleTarget(current)
        if (target !== undefined) {
          onSelectionChange([target], target)
          scrollPathIntoView(target)
        }
      }, [activePath, findRow, onSelectionChange, revealRequest, scrollPathIntoView, visibleTarget])

      // Double-clicking a document tab expands the whole folder chain, loads it
      // and reveals the file row (or its nearest visible folder if it is hidden).
      useEffect(() => {
        if (revealRequest === null || revealRequest === undefined) return undefined
        if (revealRequest.serial === revealHandled.current) return undefined
        revealHandled.current = revealRequest.serial
        const path = revealRequest.path
        const parts = path.split('/')
        const folders = []
        for (let index = 1; index < parts.length; index += 1) folders.push(parts.slice(0, index).join('/'))
        let cancelled = false
        // Select immediately; the row is rendered once the load finishes, so
        // waiting for `findRow` before touching selection leaves the folder
        // selected for as long as the listing takes.
        onSelectionChange([path], path)
        const selectFile = (attempt) => {
          if (cancelled || !alive.current) return
          if (findRow(path) !== undefined) {
            onSelectionChange([path], path)
            scrollPathIntoView(path)
            return
          }
          if (attempt >= 60) {
            const parent = visibleTarget(path)
            if (parent !== undefined) {
              onSelectionChange([parent], parent)
              scrollPathIntoView(parent)
            }
            return
          }
          setTimeout(() => selectFile(attempt + 1), attempt < 20 ? 50 : 100)
        }
        setExpanded((prev) => {
          const next = new Set(prev)
          for (const folder of folders) next.add(folder)
          return next
        })
        void (async () => {
          for (const folder of folders) {
            if (cancelled || !alive.current) return
            if (!nodesRef.current.has(folder)) await loadRef.current(folder, false)
            if (cancelled || !alive.current) return
            watch(folder)
          }
          if (!cancelled) selectFile(0)
        })()
        return () => { cancelled = true }
      }, [revealRequest, findRow, visibleTarget, scrollPathIntoView, onSelectionChange, watch])

      return h('div', {
        ref: treeRef,
        className: 'bpnd-tree'
          + (iconTheme === ICON_THEME_VSCODE || isContrastTheme(iconTheme) ? ' is-plain' : '')
          + (dropDir === '' ? ' is-drop-root' : '')
          + (dropDir === '' && dropCopy ? ' is-drop-root-copy' : ''),
        onDragOver: rootDragOver,
        onDragLeave: rootDragLeave,
        onDrop: rootDrop,
        onMouseDown: startMarquee,
        onMouseDownCapture: () => { suppressClick.current = false },
        onClickCapture,
      },
        h('div', { className: 'bpnd-toolbar' },
          h('span', {
            className: 'bpnd-root',
            title: workspacePath === undefined || workspacePath === '' ? undefined : workspacePath,
          }, workspaceNameOf(workspacePath ?? '') === '' ? 'workspace' : workspaceNameOf(workspacePath)),
          h('div', { className: 'bpnd-tool-btns' },
            h('button', {
              type: 'button', className: 'bpnd-menu-btn', title: t('newFile'), 'aria-label': t('newFile'),
              onClick: () => onCreateFile?.(),
            }, h(NewFileIcon)),
            h('button', {
              type: 'button', className: 'bpnd-menu-btn', title: t('newFolder'), 'aria-label': t('newFolder'),
              onClick: () => onCreateFolder?.(),
            }, h(NewFolderIcon)),
            h('button', {
              type: 'button', className: 'bpnd-menu-btn', title: t('refresh'), 'aria-label': t('refresh'),
              onClick: () => refresh(),
            }, h(RefreshIcon)),
            h('button', {
              type: 'button', className: 'bpnd-menu-btn', title: t('collapseAll'), 'aria-label': t('collapseAll'),
              onClick: () => {
                for (const path of [...watches.current.keys()]) unwatch(path)
                setExpanded(new Set(['']))
              },
            }, h(CollapseIcon)),
          ),
        ),
        // Contrast themes tint the list — icons and file names — with their
        // single ink on the dark scheme, so the text matches the artwork.
        h('div', {
          className: 'bpnd-rows',
          role: 'tree',
          style: { fontSize: `${BASE_PX * treeZoom * BASE_SCALE}px` },
        },
          h('div', { className: 'bpnd-local-block' },
            rows,
            h('div', {
              key: 'bpnd-tail',
              className: 'bpnd-tail'
                + (dropDir === '' ? (dropCopy ? ' is-drop-copy' : ' is-drop') : ''),
              onDragOver: tailDragOver,
              onDragLeave: tailDragLeave,
              onDrop: tailDrop,
            }),
          ),
          footer === undefined ? null : h(React.Fragment, { key: 'bpnd-attached' }, footer),
        ),
        marquee === null ? null : h('div', {
          className: 'bpnd-marquee',
          style: {
            left: `${Math.min(marquee.x1, marquee.x2)}px`,
            top: `${Math.min(marquee.y1, marquee.y2)}px`,
            width: `${Math.abs(marquee.x2 - marquee.x1)}px`,
            height: `${Math.abs(marquee.y2 - marquee.y1)}px`,
          },
        }),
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

    /** One settings-menu row: the zoom name and its controls stay on one line. */
    function ZoomMenuRow({ label, zoom, setZoom, t }) {
      return h('div', { className: 'bpnd-menu-zoom-row' },
        h('span', { className: 'bpnd-menu-zoom-label' }, label),
        h('div', { className: 'bpnd-menu-zoom' }, h(ZoomControls, { zoom, setZoom, t })),
      )
    }

    /** Resolve a split-node path (indices from the layout root). */
    function nodeAtPath(root, path) {
      let node = root
      for (const index of path) {
        if (node === null || node === undefined || node.type !== 'split') return undefined
        node = node.children[index]
      }
      return node
    }

    /** Replace the sizes of the split node at `path`, cloning along the way. */
    function updateNodeSizes(root, path, sizes) {
      if (path.length === 0) return { ...root, sizes }
      const [head, ...rest] = path
      const children = [...root.children]
      children[head] = updateNodeSizes(children[head], rest, sizes)
      return { ...root, children }
    }

    /**
     * Replace a leaf with a two-child split (right/down). A split that already
     * runs in the same direction gets the new leaf as a sibling, so repeated
     * right splits stay a simple row rather than a chain of nested pairs.
     */
    function splitLayout(root, targetGroupId, newGroupId, direction) {
      if (root.type === 'leaf') {
        if (root.groupId !== targetGroupId) return null
        return {
          type: 'split',
          direction,
          children: [root, { type: 'leaf', groupId: newGroupId }],
          sizes: [1, 1],
        }
      }
      if (root.direction === direction) {
        const index = root.children.findIndex((child) => child.type === 'leaf' && child.groupId === targetGroupId)
        if (index >= 0) {
          const children = [...root.children]
          children.splice(index + 1, 0, { type: 'leaf', groupId: newGroupId })
          const sizes = [...root.sizes]
          sizes.splice(index + 1, 0, 1)
          return { ...root, children, sizes }
        }
      }
      for (let index = 0; index < root.children.length; index += 1) {
        const next = splitLayout(root.children[index], targetGroupId, newGroupId, direction)
        if (next !== null) {
          const children = [...root.children]
          children[index] = next
          return { ...root, children }
        }
      }
      return null
    }

    /** Remove a leaf; a split with one child collapses into that child. */
    function removeGroupFromLayout(root, groupId) {
      if (root.type === 'leaf') return root.groupId === groupId ? null : root
      const children = []
      const sizes = []
      for (let index = 0; index < root.children.length; index += 1) {
        const next = removeGroupFromLayout(root.children[index], groupId)
        if (next !== null) {
          children.push(next)
          sizes.push(root.sizes[index])
        }
      }
      if (children.length === 0) return null
      if (children.length === 1) return children[0]
      return { ...root, children, sizes }
    }

    /** Count split lines by orientation across the whole layout tree. */
    function countSplits(node) {
      if (node.type === 'leaf') return { vertical: 0, horizontal: 0 }
      let vertical = node.direction === 'row' ? node.children.length - 1 : 0
      let horizontal = node.direction === 'column' ? node.children.length - 1 : 0
      for (const child of node.children) {
        const nested = countSplits(child)
        vertical += nested.vertical
        horizontal += nested.horizontal
      }
      return { vertical, horizontal }
    }

    /**
     * xterm palette per scheme. The light theme keeps the stock Tango colours
     * except for ANSI green and yellow. Remote prompts commonly emit bold green
     * (`01;32`), which xterm maps to the neon bright green (#8ae234) — too loud
     * on white. PowerShell paints command names with ANSI yellow; its stock
     * bright yellow is even harder to read on a white canvas, so both yellow
     * slots use the sampled green #3fb950 there.
     *
     * The dark scheme uses a slightly lighter green (#52c062) for both ANSI
     * yellow slots. The last two extended ANSI slots (254/255) are reserved for
     * the Windows cmd/PowerShell prompts; the rest of the palette stays stock.
     */
    function terminalTheme(dark) {
      const extendedAnsi = new Array(240)
      // Colour 254: cmd prompt — the same ink as panel headers.
      // Colour 255: PowerShell prompt — the active-tab accent colour.
      extendedAnsi[238] = dark ? '#f9fafb' : '#0f1115'
      extendedAnsi[239] = dark ? '#7aaaff' : '#4176e6'
      return dark
        ? {
          background: '#1f1f1f', foreground: '#d4d4d4', cursor: '#d4d4d4',
          yellow: '#52c062', brightYellow: '#52c062',
          extendedAnsi,
        }
        : {
          background: '#ffffff', foreground: '#333333', cursor: '#333333',
          green: '#166b2d', brightGreen: '#1a7f37',
          yellow: '#3fb950', brightYellow: '#3fb950',
          extendedAnsi,
        }
    }

    /**
     * Style the default Windows cmd/PowerShell prompt on the client.
     * cmd.exe prints the prompt without ANSI colour, unlike the usual Unix
     * shell prompt. Only a complete prompt at the start of a line is wrapped;
     * command echo and program output remain untouched. ANSI control sequences
     * emitted before the first prompt are passed through while the line is
     * still considered empty. A partially received prompt is kept for the next
     * output chunk, and flushed unchanged after a short pause so a custom
     * non-prompt line cannot be held back forever.
     */
    function createWindowsPromptStyler() {
      // 254/255 are reserved prompt colours in terminalTheme(): cmd matches
      // the panel-header ink, PowerShell matches the active-tab accent.
      const CMD_PROMPT_COLOR = '\x1b[1;38;5;254m'
      const PS_PROMPT_COLOR = '\x1b[1;38;5;255m'
      const RESET_COLOR = '\x1b[0m'
      let decoder = new TextDecoder('utf-8')
      let lineStart = true
      let pending = ''
      let escape = null
      let cmdGapColumn = 0

      const allowedPathChars = (text) => {
        if (text.length > 512) return false
        for (const char of text) {
          if (char === '\r' || char === '\n' || char === '>' || char === '<'
            || char === '|' || char === '\x1b') return false
        }
        return true
      }

      const isDrivePrefix = (text, allowEmpty = false) => {
        if (text === '') return allowEmpty
        if (!/[A-Za-z]/u.test(text[0])) return false
        if (text.length === 1) return true
        if (text[1] !== ':') return false
        if (text.length === 2) return true
        if (text[2] !== '\\') return false
        return allowedPathChars(text.slice(3))
      }

      const isPromptPrefix = (text) => {
        if (text === '') return true
        if (text === 'P' || text === 'PS' || text === 'PS ') return true
        if (text.startsWith('PS ')) return isDrivePrefix(text.slice(3))
        return isDrivePrefix(text)
      }

      const isCompletePrompt = (text) => {
        const path = text.startsWith('PS ') ? text.slice(3) : text
        if (!path.endsWith('>')) return false
        const body = path.slice(0, -1)
        return body.length >= 3 && body[2] === '\\'
          && /^[A-Za-z]:\\/u.test(body) && allowedPathChars(body.slice(3))
      }

      return {
        push(bytes) {
          const text = decoder.decode(bytes, { stream: true })
          let output = ''
          for (let index = 0; index < text.length; index += 1) {
            const char = text[index]
            if (escape !== null) {
              if (escape.kind === 'csi') {
                const code = char.charCodeAt(0)
                if (code >= 0x40 && code <= 0x7e) {
                  const body = escape.text.slice(2)
                  let sequence = escape.text + char
                  if ((char === 'H' || char === 'f' || char === 'G')
                    && (body === '' || body[0] !== '?' && body[0] !== '>' && body[0] !== '=' && body[0] !== '!')) {
                    if (char === 'G') {
                      let col = Number.parseInt(body, 10) || 1
                      if (cmdGapColumn > 0 && col >= cmdGapColumn) col += 1
                      sequence = `\x1b[${col}G`
                      lineStart = col === 1
                    } else {
                      const parts = body.split(';')
                      const row = Number.parseInt(parts[0], 10) || 1
                      let col = Number.parseInt(parts[1], 10) || 1
                      if (cmdGapColumn > 0 && col >= cmdGapColumn) col += 1
                      sequence = `\x1b[${row};${col}${char}`
                      lineStart = col === 1
                    }
                  }
                  output += sequence
                  escape = null
                } else {
                  escape.text += char
                }
                continue
              }
              if (escape.kind === 'osc') {
                escape.text += char
                if (char === '\x07' || escape.text.endsWith('\x1b\\')) {
                  output += escape.text
                  escape = null
                }
                continue
              }
              escape.text += char
              if (char === '[') {
                escape.kind = 'csi'
                continue
              }
              if (char === ']') {
                escape.kind = 'osc'
                continue
              }
              if (char >= '0' && char <= '~') {
                output += escape.text
                escape = null
              }
              continue
            }
            if (char === '\x1b') {
              if (pending !== '') {
                output += pending
                pending = ''
                lineStart = false
              }
              escape = { kind: 'esc', text: '\x1b' }
              continue
            }
            if (!lineStart) {
              output += char
              if (char === '\n' || char === '\r') lineStart = true
              continue
            }
            if (pending === '') {
              if (char === '\n' || char === '\r') {
                output += char
                continue
              }
              pending = char
              if (!isPromptPrefix(pending)) {
                output += pending
                pending = ''
                lineStart = false
              }
              continue
            }
            if (char === '>') {
              const candidate = pending + char
              if (isCompletePrompt(candidate)) {
                const isPowerShell = candidate.startsWith('PS ')
                output += (isPowerShell ? PS_PROMPT_COLOR : CMD_PROMPT_COLOR) + candidate + RESET_COLOR
                if (isPowerShell) {
                  cmdGapColumn = 0
                } else {
                  // cmd.exe's own prompt ends at `>`, while PowerShell already
                  // prints a trailing space. Add the missing cell after the cmd
                  // prompt; the matching absolute cursor positions are shifted
                  // right below so ConPTY's echo writes after the gap.
                  output += ' '
                  cmdGapColumn = candidate.length + 1
                }
              } else {
                output += candidate
              }
              pending = ''
              lineStart = false
              continue
            }
            const candidate = pending + char
            if (isPromptPrefix(candidate)) {
              pending = candidate
              continue
            }
            output += pending + char
            pending = ''
            lineStart = char === '\n' || char === '\r'
          }
          return output
        },
        hasPending() {
          return pending !== ''
        },
        flushPending() {
          const text = pending
          pending = ''
          if (text !== '') lineStart = false
          return text
        },
        /** The user submitted/cancelled the current cmd line; its extra cell is gone. */
        endInputLine() {
          cmdGapColumn = 0
        },
        reset() {
          decoder = new TextDecoder('utf-8')
          lineStart = true
          pending = ''
          escape = null
          cmdGapColumn = 0
        },
      }
    }

    /**
     * One SSH shell tab: xterm.js in the browser, a PTY-backed shell channel on
     * the Host. Output is polled in small windows so the existing request bridge
     * works without a second streaming endpoint.
     */
    function TerminalPane({ connectionId, initialTerminalId, onTerminalId, onGone, sessionId, t, dark, active, fontSize }) {
      const hostRef = useRef(null)
      const termRef = useRef(null)
      const fitRef = useRef(null)
      const onTerminalIdRef = useRef(onTerminalId)
      onTerminalIdRef.current = onTerminalId
      const onGoneRef = useRef(onGone)
      onGoneRef.current = onGone
      const scrollAnimationRef = useRef(null)
      useEffect(() => {
        clientDebugLog('ui.terminal.mount', {
          connectionId,
          initialTerminalId: typeof initialTerminalId === 'string' ? initialTerminalId : undefined,
          active: active === true,
        }, 'debug', true)
        return () => {
          clientDebugLog('ui.terminal.unmount', { connectionId }, 'debug', true)
        }
      }, [connectionId])
      const [scrollControls, setScrollControls] = useState({
        scrollable: false,
        atTop: true,
        atBottom: true,
      })
      const syncScrollControls = () => {
        const terminal = termRef.current
        if (terminal === null) return
        const next = terminalScrollControlsState(terminal.buffer.active)
        setScrollControls((prev) => (sameScrollControlsState(prev, next) ? prev : next))
      }
      const cancelScrollAnimation = () => {
        if (scrollAnimationRef.current === null) return
        cancelAnimationFrame(scrollAnimationRef.current)
        scrollAnimationRef.current = null
      }

      useEffect(() => {
        const host = hostRef.current
        if (host === null) return undefined
        const terminal = new Terminal({
          cursorBlink: true,
          fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
          fontSize,
          scrollback: 4000,
          // Following is governed by the viewport position alone: typing,
          // including Ctrl+C, must not pull a reader who scrolled up down.
          scrollOnUserInput: false,
          theme: terminalTheme(dark),
        })
        const fit = new FitAddon()
        terminal.loadAddon(fit)
        terminal.open(host)
        // xterm 6 can leave its helper textarea dirty after a native paste,
        // duplicating every following keystroke. Route paste events through
        // the terminal API so the textarea is reset properly.
        const onPaste = (event) => {
          event.preventDefault()
          event.stopPropagation()
          const clipboard = event.clipboardData
          const text = clipboard && typeof clipboard.getData === 'function' ? clipboard.getData('text') : ''
          if (typeof text === 'string' && text !== '') terminal.paste(text)
        }
        host.addEventListener('paste', onPaste, true)
        const onUserScrollInput = () => cancelScrollAnimation()
        host.addEventListener('wheel', onUserScrollInput, { passive: true })
        host.addEventListener('pointerdown', onUserScrollInput)
        host.addEventListener('touchstart', onUserScrollInput, { passive: true })
        host.addEventListener('keydown', onUserScrollInput)
        termRef.current = terminal
        fitRef.current = fit
        syncScrollControls()
        let disposed = false
        let followOutput = true
        const scrollDisposable = terminal.onScroll(() => {
          const buffer = terminal.buffer.active
          if (buffer.type === 'normal') followOutput = isTerminalAtBottom(buffer)
          syncScrollControls()
        })
        const writeParsedDisposable = terminal.onWriteParsed(() => {
          if (disposed) return
          const buffer = terminal.buffer.active
          if (followOutput && buffer.type === 'normal' && !isTerminalAtBottom(buffer)) {
            terminal.scrollToBottom()
          }
          syncScrollControls()
        })
        let terminalId
        let cursor = 0
        let timer
        let retryTimer
        let waitingShown = false
        const promptStyler = createWindowsPromptStyler()
        let promptFlushTimer
        const writeTerminalOutput = (bytes) => {
          clearTimeout(promptFlushTimer)
          promptFlushTimer = undefined
          const output = promptStyler.push(bytes)
          if (output !== '') terminal.write(output)
          if (promptStyler.hasPending()) {
            promptFlushTimer = setTimeout(() => {
              promptFlushTimer = undefined
              const rest = promptStyler.flushPending()
              if (rest !== '' && !disposed) terminal.write(rest)
            }, 160)
          }
        }
        const fitNow = () => {
          // A hidden window or an inactive tab has no layout box; fitting there
          // would shrink the live PTY to minimum columns/rows.
          if (host.clientWidth === 0 || host.clientHeight === 0) return
          try { fit.fit() } catch { /* hidden pane */ }
        }
        const frame = requestAnimationFrame(fitNow)
        const observer = typeof ResizeObserver === 'function'
          ? new ResizeObserver(() => fitNow())
          : undefined
        observer?.observe(host)

        const poll = async () => {
          if (disposed || terminalId === undefined) return
          const result = await sshBridge('terminal-read', { terminalId, cursor }, sessionId)
          if (disposed) return
          if (!result?.ok) {
            terminal.write(`\r\n${t('terminalClosed')}\r\n`)
            // A shell of another project or one closed with its session must
            // leave no tab behind in this project.
            if (result?.code === 'not-found' || result?.code === 'not-attached'
              || result?.code === 'workspace-required') {
              if (typeof onGoneRef.current === 'function') onGoneRef.current()
            }
            return
          }
          let data
          try { data = JSON.parse(result.text) } catch { return }
          if (data.reset === true) {
            clearTimeout(promptFlushTimer)
            promptFlushTimer = undefined
            promptStyler.reset()
            terminal.reset()
            syncScrollControls()
          }
          for (const chunk of Array.isArray(data.chunks) ? data.chunks : []) {
            try {
              const raw = atob(chunk.data)
              const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0))
              writeTerminalOutput(bytes)
            } catch { /* malformed chunk */ }
          }
          cursor = typeof data.cursor === 'number' ? data.cursor : cursor
          if (data.closed === true) {
            terminal.write(`\r\n${t('terminalClosed')}\r\n`)
            return
          }
          timer = setTimeout(() => { void poll() }, 80)
        }

        const open = async () => {
          const result = await sshBridge('terminal-open', {
            id: connectionId,
            cols: terminal.cols,
            rows: terminal.rows,
          }, sessionId)
          if (disposed) return
          if (result?.code === 'not-attached' || result?.code === 'attached-elsewhere'
            || result?.code === 'workspace-required' || result?.code === 'not-found'
            || result?.code === 'forbidden') {
            if (typeof onGoneRef.current === 'function') onGoneRef.current()
            return
          }
          let opened
          if (result?.ok) {
            try { opened = JSON.parse(result.text).terminalId } catch { opened = undefined }
          }
          if (typeof opened !== 'string') {
            // A refreshed page may restore tabs before the connection is back:
            // keep waiting quietly and open the shell once it reconnects.
            if (!disposed) {
              if (!waitingShown) {
                waitingShown = true
                terminal.write(`\r\n${t('terminalWaiting')}\r\n`)
              }
              if (retryTimer === undefined) {
                retryTimer = setTimeout(() => {
                  retryTimer = undefined
                  if (!disposed) void open()
                }, 2500)
              }
            }
            return
          }
          // The tab can be closed while the shell is still opening: close the
          // PTY on the host instead of leaving an unseen session behind.
          if (disposed) {
            void sshBridge('terminal-close', { terminalId: opened }, sessionId)
            return
          }
          terminalId = opened
          if (typeof onTerminalIdRef.current === 'function') onTerminalIdRef.current(opened)
          void poll()
        }

        const inputDisposable = terminal.onData((data) => {
          if (terminalId === undefined) return
          if (data.includes('\r') || data.includes('\n') || data.includes('\x03')) {
            promptStyler.endInputLine()
          }
          void sshBridge('terminal-input', { terminalId, data: base64OfText(data) }, sessionId)
        })
        const resizeDisposable = terminal.onResize(({ cols, rows }) => {
          syncScrollControls()
          if (terminalId === undefined) return
          void sshBridge('terminal-resize', { terminalId, cols, rows }, sessionId)
        })
        // A refreshed page reattaches to the shell that is still alive on the
        // host; only a missing one (DSH restarted, shell exited) is reopened.
        const start = async () => {
          // Fit before opening: a new PTY must start with the pane's real row
          // count. Growing xterm from its default 24 rows afterwards keeps
          // the old buffer anchored at the bottom and leaves blank rows at
          // the top of the terminal.
          fitNow()
          if (typeof initialTerminalId === 'string' && initialTerminalId !== '') {
            const probe = await sshBridge('terminal-read', { terminalId: initialTerminalId, cursor: 0 }, sessionId)
            if (disposed) return
            if (probe?.code === 'not-attached' || probe?.code === 'workspace-required') {
              if (typeof onGoneRef.current === 'function') onGoneRef.current()
              return
            }
            if (probe?.ok) {
              let probeData
              try { probeData = JSON.parse(probe.text) } catch { probeData = undefined }
              if (probeData?.closed !== true) {
                terminalId = initialTerminalId
                void sshBridge('terminal-resize', {
                  terminalId,
                  cols: terminal.cols,
                  rows: terminal.rows,
                }, sessionId)
                void poll()
                return
              }
            }
          }
          await open()
        }
        void start()

        return () => {
          disposed = true
          clearTimeout(timer)
          clearTimeout(retryTimer)
          clearTimeout(promptFlushTimer)
          cancelAnimationFrame(frame)
          cancelScrollAnimation()
          observer?.disconnect()
          host.removeEventListener('paste', onPaste, true)
          host.removeEventListener('wheel', onUserScrollInput)
          host.removeEventListener('pointerdown', onUserScrollInput)
          host.removeEventListener('touchstart', onUserScrollInput)
          host.removeEventListener('keydown', onUserScrollInput)
          scrollDisposable.dispose()
          writeParsedDisposable.dispose()
          inputDisposable.dispose()
          resizeDisposable.dispose()
          termRef.current = null
          fitRef.current = null
          terminal.dispose()
        }
      }, [connectionId, t, sessionId])

      useEffect(() => {
        if (termRef.current !== null) {
          termRef.current.options.theme = terminalTheme(dark)
        }
      }, [dark])

      useEffect(() => {
        const terminal = termRef.current
        if (terminal === null) return undefined
        terminal.options.fontSize = fontSize
        const frame = requestAnimationFrame(() => {
          const host = hostRef.current
          if (host === null || host.clientWidth === 0 || host.clientHeight === 0) return
          try { fitRef.current?.fit() } catch { /* hidden pane */ }
        })
        return () => cancelAnimationFrame(frame)
      }, [fontSize])

      useEffect(() => {
        if (!active) return
        const frame = requestAnimationFrame(() => {
          const host = hostRef.current
          if (host === null || host.clientWidth === 0 || host.clientHeight === 0) return
          try { fitRef.current?.fit() } catch { /* hidden pane */ }
        })
        return () => cancelAnimationFrame(frame)
      }, [active])

      const jumpTerminal = (toBottom) => {
        const terminal = termRef.current
        if (terminal === null) return
        cancelScrollAnimation()
        const from = terminal.buffer.active.viewportY
        const target = toBottom ? terminal.buffer.active.baseY : 0
        const distance = Math.abs(target - from)
        if (distance === 0) {
          syncScrollControls()
          return
        }
        if (distance <= 1 || prefersReducedMotion()) {
          if (toBottom) terminal.scrollToBottom()
          else terminal.scrollToTop()
          syncScrollControls()
          return
        }
        const duration = scrollAnimationDuration(distance * 16)
        let start
        const tick = (time) => {
          if (termRef.current !== terminal) {
            scrollAnimationRef.current = null
            return
          }
          if (start === undefined) start = time
          const progress = Math.min(1, (time - start) / duration)
          const currentTarget = toBottom ? terminal.buffer.active.baseY : 0
          const next = Math.round(scrollAnimationOffset(from, currentTarget, progress))
          const delta = next - terminal.buffer.active.viewportY
          if (delta !== 0) terminal.scrollLines(delta)
          syncScrollControls()
          if (progress < 1) {
            scrollAnimationRef.current = requestAnimationFrame(tick)
            return
          }
          scrollAnimationRef.current = null
        }
        scrollAnimationRef.current = requestAnimationFrame(tick)
      }

      return h('div', { className: 'bpnd-term-wrap' },
        h('div', { className: 'bpnd-term-host', ref: hostRef }),
        h(ScrollJumpButtons, {
          t,
          state: scrollControls,
          onTop: () => jumpTerminal(false),
          onBottom: () => jumpTerminal(true),
        }),
      )
    }

    /**
     * Shared state of the lower dock and its placement. IdePanel lives in the
     * right sidebar while the dock is rendered from conversation.composer.dock;
     * both read the same visibility flags and placement through this store.
     */
    const dockUi = {
      terminalsOpen: false,
      terminalPaneCollapsed: false,
      agentLogOpen: false,
      agentPaneCollapsed: false,
      terminalPlacement: 'ide',
      agentPlacement: 'ide',
      actions: {},
      listeners: new Set(),
    }
    function subscribeDockUi(listener) {
      dockUi.listeners.add(listener)
      return () => dockUi.listeners.delete(listener)
    }
    function useDockUiValue(key) {
      return useSyncExternalStore(subscribeDockUi, () => dockUi[key])
    }
    function setDockUi(patch) {
      let changed = false
      for (const [key, value] of Object.entries(patch)) {
        if (dockUi[key] === value) continue
        dockUi[key] = value
        changed = true
      }
      if (!changed) return
      for (const listener of [...dockUi.listeners]) listener()
    }
    function normalizeDockPlacement(raw) {
      if (raw === 'chat') return { terminal: 'chat', agent: 'chat' }
      if (raw !== null && typeof raw === 'object') {
        return {
          terminal: raw.terminal === 'chat' ? 'chat' : 'ide',
          agent: raw.agent === 'chat' ? 'chat' : 'ide',
        }
      }
      return { terminal: 'ide', agent: 'ide' }
    }

    /**
     * A new Session has an IDE tab before conversation.composer.dock gives the
     * chat slot a ChatDock. The IDE page then hosts a fallback ChatDock so its
     * SSH tree can still open terminals. These registries make sure only one
     * copy is used and route the action to a copy that is currently mounted.
     */
    const primaryChatDockSessions = new Map()
    const primaryChatDockListeners = new Set()
    function setPrimaryChatDockMounted(sessionId, delta) {
      const count = Math.max(0, (primaryChatDockSessions.get(sessionId) ?? 0) + delta)
      if (count === 0) primaryChatDockSessions.delete(sessionId)
      else primaryChatDockSessions.set(sessionId, count)
      for (const listener of [...primaryChatDockListeners]) listener()
    }
    function subscribePrimaryChatDocks(listener) {
      primaryChatDockListeners.add(listener)
      return () => primaryChatDockListeners.delete(listener)
    }
    function usePrimaryChatDockMounted(sessionId) {
      return useSyncExternalStore(
        subscribePrimaryChatDocks,
        () => (primaryChatDockSessions.get(sessionId) ?? 0) > 0,
      )
    }
    const terminalDockOpeners = new Map()
    let terminalDockOpenerSeq = 0
    function registerTerminalDockOpener(sessionId, opener) {
      const entry = { id: (terminalDockOpenerSeq += 1), opener }
      let entries = terminalDockOpeners.get(sessionId)
      if (entries === undefined) {
        entries = new Set()
        terminalDockOpeners.set(sessionId, entries)
      }
      entries.add(entry)
      return () => {
        entries.delete(entry)
        if (entries.size === 0) terminalDockOpeners.delete(sessionId)
      }
    }
    function requestOpenTerminal(sessionId, connection) {
      if (typeof sessionId !== 'string' || sessionId === '') return false
      const entries = terminalDockOpeners.get(sessionId)
      if (entries === undefined || entries.size === 0) return false
      let latest = null
      for (const entry of entries) {
        if (latest === null || entry.id > latest.id) latest = entry
      }
      latest.opener(connection)
      return true
    }

    /**
     * Per-project hidden-entry switches for the local tree and each SSH tree.
     * `sshById` follows a connection through edits and project re-attachment;
     * `sshByEndpoint` lets a recreated global connection inherit its old value.
     */
    function normalizeTreeHidden(raw, seedLocal) {
      const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
      const sshById = {}
      const sshByEndpoint = {}
      if (value !== null) {
        if (value.sshById !== null && typeof value.sshById === 'object' && !Array.isArray(value.sshById)) {
          for (const [id, hidden] of Object.entries(value.sshById)) {
            if (typeof hidden === 'boolean') sshById[id] = hidden
          }
        }
        if (value.sshByEndpoint !== null && typeof value.sshByEndpoint === 'object' && !Array.isArray(value.sshByEndpoint)) {
          for (const [endpoint, hidden] of Object.entries(value.sshByEndpoint)) {
            if (typeof hidden === 'boolean') sshByEndpoint[endpoint] = hidden
          }
        }
      }
      return {
        local: value !== null && typeof value.local === 'boolean' ? value.local : seedLocal === true,
        sshById,
        sshByEndpoint,
        sshSeeded: value !== null && value.sshSeeded === true,
      }
    }

    /** Stable endpoint fallback for a recreated SSH connection (never its title). */
    function sshEndpointKeyOf(connection) {
      if (connection === null || connection === undefined || typeof connection !== 'object') return ''
      const user = typeof connection.user === 'string' ? connection.user.trim() : ''
      const host = typeof connection.host === 'string' ? connection.host.trim().toLowerCase() : ''
      if (user === '' || host === '') return ''
      const portNumber = Number(connection.port)
      const port = Number.isInteger(portNumber) && portNumber > 0 ? portNumber : 22
      return `${user}@${host}:${port}`
    }

    function resolveSshShowHidden(state, connectionId, endpoint) {
      if (state === null || state === undefined) return false
      if (typeof state.sshById?.[connectionId] === 'boolean') return state.sshById[connectionId]
      if (endpoint !== '' && typeof state.sshByEndpoint?.[endpoint] === 'boolean') return state.sshByEndpoint[endpoint]
      return false
    }

    function sameSshTreeList(left, right) {
      if (left.length !== right.length) return false
      for (let index = 0; index < left.length; index += 1) {
        const a = left[index]
        const b = right[index]
        if (a.id !== b.id || a.title !== b.title || a.endpoint !== b.endpoint) return false
      }
      return true
    }

    function setDockWidgetPlacement(widget, next) {
      setDockUi({ [widget === 'terminal' ? 'terminalPlacement' : 'agentPlacement']: next === 'chat' ? 'chat' : 'ide' })
    }
    function toggleDockTerminals() {
      setDockUi({
        terminalPaneCollapsed: false,
        terminalsOpen: !dockUi.terminalsOpen,
      })
    }
    function toggleDockAgents() {
      setDockUi({
        agentPaneCollapsed: false,
        agentLogOpen: !dockUi.agentLogOpen,
      })
    }

    /** DOM target that IdePanel provides inside the editor column. */
    const dockIdeTargets = new Map()
    const dockTargetListeners = new Set()
    function setDockIdeTarget(sessionId, kind, node) {
      const current = dockIdeTargets.get(sessionId) ?? { terminal: null, agent: null }
      const value = node ?? null
      if ((current[kind] ?? null) === value) return
      const next = { ...current, [kind]: value }
      if (next.terminal === null && next.agent === null) dockIdeTargets.delete(sessionId)
      else dockIdeTargets.set(sessionId, next)
      for (const listener of [...dockTargetListeners]) listener()
    }
    function subscribeDockTargets(listener) {
      dockTargetListeners.add(listener)
      return () => dockTargetListeners.delete(listener)
    }

    /**
     * The terminal and Agent commands docks. It owns their state while it is
     * mounted in conversation.composer.dock and portals each widget into
     * the IDE editor column or into its own place below the prompt and its
     * status bar. Moving
     * the dock changes only the portal target; the pane state stays here and a
     * terminal reattaches to the same Host PTY through its terminalId.
     */
    function ChatDock({ sessionId, remote, t, primary = false }) {
      const dark = useDarkTheme()
      const openTerminalRef = useRef(null)
      useLayoutEffect(() => {
        if (!primary || typeof sessionId !== 'string' || sessionId === '') return undefined
        setPrimaryChatDockMounted(sessionId, 1)
        return () => setPrimaryChatDockMounted(sessionId, -1)
      }, [primary, sessionId])
      useLayoutEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        return registerTerminalDockOpener(sessionId, (connection) => openTerminalRef.current?.(connection))
      }, [sessionId])
      const zoom = useSettingsValue('zoom')
      const contentZoom = useSettingsValue('contentZoom')
      const terminalContentZoom = useSettingsValue('terminalContentZoom')
      const agentContentZoom = useSettingsValue('agentContentZoom')
      const menuZoom = useSettingsValue('menuZoom')
      const terminalFontSize = Math.max(6, Math.round(12 * zoom * terminalContentZoom * 10) / 10)
      const workspaceKey = workspaceStorageKey(sessionId)
      const localSlots = useRef(null)
      if (localSlots.current === null) {
        localSlots.current = {
          terminals: readStoreSlot(`bpnd-ide.terminals.v1:${workspaceKey}`) === null,
          agentView: readStoreSlot(`bpnd-ide.agentView.v1:${workspaceKey}`) === null,
          placement: readStoreSlot(`bpnd-ide.dockPlacement.v1:${workspaceKey}`) === null,
        }
      }
      const terminalsOpen = useDockUiValue('terminalsOpen')
      const terminalPaneCollapsed = useDockUiValue('terminalPaneCollapsed')
      const agentLogOpen = useDockUiValue('agentLogOpen')
      const agentPaneCollapsed = useDockUiValue('agentPaneCollapsed')
      const terminalPlacement = useDockUiValue('terminalPlacement')
      const agentPlacement = useDockUiValue('agentPlacement')
      const setTerminalPlacement = (next) => setDockWidgetPlacement('terminal', next)
      const setAgentPlacement = (next) => setDockWidgetPlacement('agent', next)
      const setTerminalsOpen = (value) => setDockUi({
        terminalsOpen: typeof value === 'function' ? value(dockUi.terminalsOpen) : value,
      })
      const setTerminalPaneCollapsed = (value) => setDockUi({
        terminalPaneCollapsed: typeof value === 'function' ? value(dockUi.terminalPaneCollapsed) : value,
      })
      const setAgentLogOpen = (value) => setDockUi({
        agentLogOpen: typeof value === 'function' ? value(dockUi.agentLogOpen) : value,
      })
      const setAgentPaneCollapsed = (value) => setDockUi({
        agentPaneCollapsed: typeof value === 'function' ? value(dockUi.agentPaneCollapsed) : value,
      })
      const [workspacePath, setWorkspacePath] = useState(() => {
        const cwd = sessionsService?.list?.getSnapshot?.()?.byId?.[sessionId]?.cwd
        return typeof cwd === 'string' ? cwd : ''
      })
      const agentRootRef = useRef(null)
      const [terminalChatHost, setTerminalChatHost] = useState(null)
      const [agentChatHost, setAgentChatHost] = useState(null)
      const terminalChatRef = useCallback((node) => setTerminalChatHost(node), [])
      const agentChatRef = useCallback((node) => setAgentChatHost(node), [])
      const ideTargets = useSyncExternalStore(subscribeDockTargets, () => dockIdeTargets.get(sessionId) ?? null)
      const terminalIdeTarget = ideTargets?.terminal ?? null
      const agentIdeTarget = ideTargets?.agent ?? null
      const restoredTerminals = useRef(null)
      if (restoredTerminals.current === null) {
        restoredTerminals.current = loadTerminalState(sessionId)
      }
      const [terminalState, setTerminalState] = useState(() => restoredTerminals.current)
      const terminalStateRef = useRef(terminalState)
      terminalStateRef.current = terminalState
      const terminals = terminalState.items
      const terminalsPersistReady = useRef(false)
      useEffect(() => {
        clientDebugLog('ui.chatdock.mount', {
          sessionId,
          terminals: terminalStateRef.current.items.length,
          workspaceKey,
        }, 'debug', true)
        return () => {
          clientDebugLog('ui.chatdock.unmount', {
            sessionId,
            terminals: terminalStateRef.current.items.length,
          }, 'debug', true)
        }
      }, [sessionId])
      useEffect(() => {
        clientDebugLog('ui.chatdock.terminals', {
          count: terminalState.items.length,
          keys: terminalState.items.slice(0, 16).map((item) => item.key),
          connectionIds: terminalState.items.slice(0, 16).map((item) => item.connectionId),
          hasTerminalIds: terminalState.items.slice(0, 16).map((item) => typeof item.terminalId === 'string' && item.terminalId !== ''),
          active: terminalState.groupActive[terminalState.activeGroupId] ?? '',
        }, 'debug', true)
      }, [terminalState])
      // Hiding the terminal window must keep the panes mounted: unmounting a
      // TerminalPane closes its PTY on the host. The window starts open when
      // terminals are restored, as it did before the toggle existed.
      // Same three states as the Agent commands pane: hidden, a one-line
      // strip (collapsed) and expanded. The xterm slots stay mounted in all
      // three so a live shell is never closed by hiding the window.
      const [terminalHeight, setTerminalHeight] = useState(230)
      const [terminalResizing, setTerminalResizing] = useState(false)
      const activeTerminalGroupId = terminalState.groups.some((group) => group.id === terminalState.activeGroupId)
        ? terminalState.activeGroupId
        : (terminalState.groups[0]?.id ?? 'tg0')
      const activeTerminal = terminalState.groupActive[activeTerminalGroupId] ?? ''
      const activeTerminalIndex = terminals.findIndex((term) => term.key === activeTerminal)
      const terminalSeq = useRef(restoredTerminals.current.items.reduce((max, item) => {
        const number = Number(String(item.key).replace(/^term-/u, ''))
        return Number.isFinite(number) && number > max ? number : max
      }, 0))
      const terminalGroupSeq = useRef(restoredTerminals.current.groups.reduce((max, group) => {
        const number = Number(String(group.id).replace(/^tg/u, ''))
        return Number.isFinite(number) && number > max ? number : max
      }, -1))
      const commitTerminalState = (next) => {
        terminalStateRef.current = next
        setTerminalState(next)
      }
      // Terminal tabs survive a page refresh; the host terminal id lets a live
      // shell be reattached instead of spawning a new one.
      useEffect(() => {
        const value = {
          active: terminalState.groupActive[terminalState.activeGroupId] ?? '',
          items: terminalState.items.map((term) => ({
            key: term.key,
            connectionId: term.connectionId,
            title: term.title,
            group: term.group,
            ...(typeof term.terminalId === 'string' && term.terminalId !== '' ? { terminalId: term.terminalId } : null),
          })),
          groups: terminalState.groups.map((group) => ({ id: group.id })),
          layout: terminalState.layout,
          groupActive: terminalState.groupActive,
          activeGroupId: terminalState.activeGroupId,
        }
        writeStoreSlot(`bpnd-ide.terminals.v1:${workspaceStorageKey(sessionId)}`, value)
        if (!terminalsPersistReady.current) {
          terminalsPersistReady.current = true
          return undefined
        }
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { terminals: value },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          // Switching DSH sessions must not drop the last state change.
          persist()
        }
      }, [remote, terminalState, sessionId])
      const [agentLog, setAgentLog] = useState([])
      const [agentLogTitles, setAgentLogTitles] = useState({})
      // Terminal tabs use the same connection titles as the Agent commands
      // tabs. One tab keeps the bare title; more than one on the same SSH
      // connection adds (2), (3), ... in the order of the open tabs.
      const terminalLabels = useMemo(() => {
        const totals = new Map()
        for (const term of terminals) {
          totals.set(term.connectionId, (totals.get(term.connectionId) ?? 0) + 1)
        }
        const ranks = new Map()
        const labels = new Map()
        for (const term of terminals) {
          const rank = (ranks.get(term.connectionId) ?? 0) + 1
          ranks.set(term.connectionId, rank)
          const title = agentLogTitles[term.connectionId] ?? term.title ?? t('terminalTitle')
          const base = String(title).trim() || t('terminalTitle')
          labels.set(term.key, (totals.get(term.connectionId) ?? 0) > 1 && rank > 1
            ? `${base} (${rank})`
            : base)
        }
        return labels
      }, [terminals, agentLogTitles, t])
      const activeTerminalLabel = activeTerminalIndex >= 0
        ? (terminalLabels.get(terminals[activeTerminalIndex].key) ?? t('terminalTitle'))
        : ''
      const agentLogAutoOpened = useRef(false)
      const previousAgentSession = useRef(sessionId)
      const previousAgentWorkspace = useRef(workspaceStorageKey(sessionId))
      // The pane has three states: hidden (closed), a one-line strip
      // (collapsed) and expanded. Commands keep their own folded outputs.
      const restoredAgentView = useRef(null)
      if (restoredAgentView.current === null) {
        const rawAgentView = readStoreSlot(`bpnd-ide.agentView.v1:${workspaceStorageKey(sessionId)}`)
        restoredAgentView.current = normalizeAgentView(rawAgentView)
      }
      const [agentView, setAgentView] = useState(() => restoredAgentView.current)
      const agentViewRef = useRef(agentView)
      agentViewRef.current = agentView
      const agentViewPersistReady = useRef(false)
      const agentGroupSeq = useRef(restoredAgentView.current.groups.reduce((max, group) => {
        const number = Number(String(group.id).replace(/^ag/u, ''))
        return Number.isFinite(number) && number > max ? number : max
      }, -1))
      const commitAgentView = (next) => {
        agentViewRef.current = next
        setAgentView(next)
      }
      const [agentFolded, setAgentFolded] = useState(() => new Set())
      const [agentScrollControls, setAgentScrollControls] = useState({})
      const [agentTabMenu, setAgentTabMenu] = useState(null)
      const [agentLogEnabled, setAgentLogEnabled] = useState(null)
      const [agentLogSafe, setAgentLogSafe] = useState(true)
      const [agentLogSafeSaving, setAgentLogSafeSaving] = useState(false)
      const [agentLogToggleMenu, setAgentLogToggleMenu] = useState(null)
      const [agentLogNotice, setAgentLogNotice] = useState(false)
      const [agentLogSaving, setAgentLogSaving] = useState(false)
      const [agentLogPrompt, setAgentLogPrompt] = useState(null)
      const [agentLogImport, setAgentLogImport] = useState(null)
      const [agentHeight, setAgentHeight] = useState(210)
      const [agentResizing, setAgentResizing] = useState(false)
      const [agentDragKey, setAgentDragKey] = useState('')
      const agentDragRef = useRef('')
      const [agentDropGroup, setAgentDropGroup] = useState('')
      const [agentLayoutResizing, setAgentLayoutResizing] = useState(false)
      const [agentLayoutDirection, setAgentLayoutDirection] = useState('row')
      const agentLayoutDrag = useRef(null)
      const [terminalDragKey, setTerminalDragKey] = useState('')
      const terminalDragRef = useRef('')
      const [terminalDropGroup, setTerminalDropGroup] = useState('')
      const [terminalTabMenu, setTerminalTabMenu] = useState(null)
      const [terminalLayoutResizing, setTerminalLayoutResizing] = useState(false)
      const [terminalLayoutDirection, setTerminalLayoutDirection] = useState('row')
      const terminalLayoutDrag = useRef(null)
      const agentListRefs = useRef(new Map())
      const agentLogMenuRef = useRef(null)
      const agentStickBottom = useRef(new Map())
      const agentScrollAnimations = useRef(new Map())
      const agentTabsId = useRef(null)
      if (agentTabsId.current === null) agentTabsId.current = `bpnd-agent-log-${Math.random().toString(36).slice(2)}`

      // Commands the agent runs on this project's attached SSH sessions refresh
      // while the panel is visible; the first entry opens the pane on its own.
      // The host scopes the log by the Session id; when the project changes the
      // old tabs, outputs and auto-open state are dropped before refetching.
      useEffect(() => {
        if (previousAgentSession.current !== sessionId) {
          previousAgentSession.current = sessionId
          const nextWorkspace = workspaceStorageKey(sessionId)
          // Terminal tabs are workspace-scoped. A reused panel switching chats
          // in the same project keeps them; only a different project resets
          // the local view.
          if (previousAgentWorkspace.current !== nextWorkspace) {
            previousAgentWorkspace.current = nextWorkspace
            commitTerminalState(normalizeTerminalState(undefined))
            commitAgentView(normalizeAgentView(undefined))
            setTerminalsOpen(false)
          }
        }
        setAgentLog([])
        setAgentLogTitles({})
        setAgentLogEnabled(null)
        setAgentLogSafe(true)
        setAgentLogSafeSaving(false)
        setAgentLogToggleMenu(null)
        setAgentLogNotice(false)
        setAgentFolded(new Set())
        setAgentTabMenu(null)
        setAgentLogPrompt(null)
        setAgentLogImport(null)
        setAgentLogSaving(false)
        setAgentLogOpen(false)
        agentLogAutoOpened.current = false
        let cancelled = false
        const load = async () => {
          if (document.visibilityState === 'hidden') return
          if (typeof sessionId !== 'string' || sessionId === '') return
          const [result, listed, logging] = await Promise.all([
            sshBridge('exec-log', {}, sessionId),
            sshBridge('list', undefined, sessionId),
            sshBridge('agent-log', { op: 'get' }, sessionId),
          ])
          if (cancelled) return
          if (logging?.ok === true) {
            let value
            try { value = JSON.parse(logging.text) } catch { value = undefined }
            if (value !== null && typeof value === 'object' && typeof value.enabled === 'boolean') {
              setAgentLogEnabled(value.enabled)
            }
            if (value !== null && typeof value === 'object' && typeof value.safe === 'boolean') {
              setAgentLogSafe(value.safe)
            }
            if (value !== null && typeof value === 'object' && typeof value.notice === 'boolean') {
              setAgentLogNotice(value.notice)
            }
          }
          if (listed?.ok && Array.isArray(listed.connections)) {
            const titles = {}
            for (const connection of listed.connections) {
              if (connection !== null && typeof connection.id === 'string') {
                titles[connection.id] = connection.title ?? connection.id
              }
            }
            setAgentLogTitles(titles)
          }
          if (!result?.ok) return
          let value
          try { value = JSON.parse(result.text) } catch { return }
          const entries = Array.isArray(value?.entries) ? value.entries : []
          if (cancelled) return
          for (const id of [...sudoDismissed.current]) {
            const entry = entries.find((item) => item !== null && item.id === id)
            if (entry === undefined || entry.awaitingPassword !== true) sudoDismissed.current.delete(id)
          }
          setAgentLog(entries)
          if (entries.length > 0 && !agentLogAutoOpened.current) {
            agentLogAutoOpened.current = true
            setAgentPaneCollapsed(false)
            setAgentLogOpen(true)
          }
        }
        void load()
        const timer = window.setInterval(() => { void load() }, 2000)
        return () => {
          cancelled = true
          window.clearInterval(timer)
        }
      }, [sessionId, workspacePath])
      // One tab per SSH session that has commands; the label is the connection
      // title from the SSH list and the badge is its command count.
      const agentSessions = useMemo(() => {
        const info = new Map()
        for (const entry of agentLog) {
          if (entry === null || typeof entry !== 'object' || typeof entry.connectionId !== 'string') continue
          const session = info.get(entry.connectionId) ?? {
            id: entry.connectionId,
            title: agentLogTitles[entry.connectionId] ?? entry.connectionId,
            count: 0,
            running: false,
            foldableIds: [],
          }
          session.count += 1
          session.title = agentLogTitles[entry.connectionId] ?? session.title
          if (entry.running === true) session.running = true
          if ((entry.stdout !== '' || entry.stderr !== '') && typeof entry.id === 'string') {
            session.foldableIds.push(entry.id)
          }
          info.set(entry.connectionId, session)
        }
        // Keep the SSH list order for known connections, then append the ones
        // whose connection record is already gone but whose commands remain.
        const ordered = []
        for (const id of Object.keys(agentLogTitles)) {
          const session = info.get(id)
          if (session !== undefined) {
            ordered.push(session)
            info.delete(id)
          }
        }
        for (const session of info.values()) ordered.push(session)
        return ordered
      }, [agentLog, agentLogTitles])
      const lastAgentEntry = agentLog.length > 0 ? agentLog[agentLog.length - 1] : undefined
      const newestAgentConnection = lastAgentEntry !== null && lastAgentEntry !== undefined
        && typeof lastAgentEntry.connectionId === 'string' ? lastAgentEntry.connectionId : ''
      const agentSessionIds = useMemo(() => agentSessions.map((session) => session.id), [agentSessions])
      const agentModel = useMemo(
        () => reconcileAgentView(agentView, agentSessionIds, newestAgentConnection),
        [agentView, agentSessionIds, newestAgentConnection],
      )
      const agentSessionIdsRef = useRef(agentSessionIds)
      agentSessionIdsRef.current = agentSessionIds
      const newestAgentConnectionRef = useRef(newestAgentConnection)
      newestAgentConnectionRef.current = newestAgentConnection
      const readAgentModel = () => reconcileAgentView(
        agentViewRef.current,
        agentSessionIdsRef.current,
        newestAgentConnectionRef.current,
      )
      // A tab whose commands all left the 200-entry log falls back to the newest
      // session; the first command selects its own connection.
      const activeAgentGroupId = agentModel.groups.some((group) => group.id === agentModel.activeGroupId)
        ? agentModel.activeGroupId
        : (agentModel.groups[0]?.id ?? 'ag0')
      const activeAgentSession = agentSessions.find((session) => session.id === (agentModel.groupActive[activeAgentGroupId] ?? ''))
      // Filtering the log cannot drop a user's split layout; only a session list
      // that is present reconciles assignments and closes empty areas.
      useEffect(() => {
        const next = reconcileAgentView(agentViewRef.current, agentSessionIds, newestAgentConnection)
        if (next !== agentViewRef.current) commitAgentView(next)
      }, [agentSessionIds, newestAgentConnection])
      useEffect(() => {
        const value = {
          groups: agentView.groups.map((group) => ({ id: group.id })),
          layout: agentView.layout,
          groupActive: agentView.groupActive,
          activeGroupId: agentView.activeGroupId,
          assignment: agentView.assignment,
        }
        writeStoreSlot(`bpnd-ide.agentView.v1:${workspaceStorageKey(sessionId)}`, value)
        if (!agentViewPersistReady.current) {
          agentViewPersistReady.current = true
          return undefined
        }
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { agentView: value },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          persist()
        }
      }, [remote, agentView, sessionId])
      /** Local start date/time of a command; the browser's timezone is the user's. */
      const agentLocalDateTime = (iso) => {
        const date = new Date(iso)
        if (Number.isNaN(date.getTime())) return ''
        const pad = (value) => String(value).padStart(2, '0')
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
          + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
      }
      const agentCommandText = (entry) => {
        const command = `${entry.sudo === true ? 'sudo ' : ''}${entry.command}`
        return agentLogSafe === true ? redactCommandText(command) : command
      }
      const agentOutputText = (entry) => {
        const stdout = agentLogSafe === true ? redactOutputText(entry.stdout ?? '') : (entry.stdout ?? '')
        const stderr = agentLogSafe === true ? redactOutputText(entry.stderr ?? '') : (entry.stderr ?? '')
        if (stdout === '' && stderr === '') return ''
        return `${stdout}${stderr !== '' ? `${stdout !== '' ? '\n' : ''}[stderr]\n${stderr}` : ''}${entry.truncated ? `\n${t('agentLogTruncated')}` : ''}`
      }
      const agentEntryMeta = (entry) => {
        const when = agentLocalDateTime(entry.startedAt)
        const prefix = when === '' ? '' : `${when} · `
        if (entry.awaitingPassword === true) return `${prefix}${t('sudoWaiting')}`
        if (entry.running) return `${prefix}${t('agentLogRunning')}`
        if (entry.error !== undefined) {
          const message = agentLogSafe === true && typeof entry.message === 'string'
            ? redactOutputText(entry.message)
            : entry.message
          return `${prefix}${execFailureText(t, entry.error, message)}`
        }
        return `${prefix}${agentLogTitles[entry.connectionId] ?? entry.connectionId} · exit ${entry.code ?? '?'} · ${Math.max(0, Date.parse(entry.finishedAt) - Date.parse(entry.startedAt))} ms`
      }
      /** Clipboard text of one agent-log entry: command, metadata, then output. */
      const agentEntryText = (entry) => {
        const command = `$ ${agentCommandText(entry)}`
        const meta = agentEntryMeta(entry)
        const output = agentOutputText(entry)
        return output !== '' ? `${command}\n${meta}\n${output}` : `${command}\n${meta}`
      }
      /** Copy the whole command log of one agent tab to the OS clipboard. */
      const copyAgentTab = (connectionId) => {
        const text = agentLog
          .filter((entry) => entry !== null && typeof entry === 'object'
            && entry.connectionId === connectionId)
          .map(agentEntryText)
          .join('\n\n')
        if (text !== '') void copyText(text)
      }
      const agentLogRunning = agentLog.some((entry) => entry !== null && typeof entry === 'object'
        && (entry.running === true || entry.awaitingPassword === true))
      const readAgentLogEnabled = (result) => {
        if (result?.ok !== true) return undefined
        try {
          const value = JSON.parse(result.text)
          return value !== null && typeof value === 'object' && typeof value.enabled === 'boolean'
            ? value.enabled
            : undefined
        } catch {
          return undefined
        }
      }
      const requestAgentLogEnabled = async (enabled) => {
        const result = await sshBridge('agent-log', { op: 'set', enabled }, sessionId)
        const value = readAgentLogEnabled(result)
        if (value !== undefined) setAgentLogEnabled(value)
        return value === enabled
      }
      const setAgentLogging = async (enabled) => {
        setAgentLogSaving(true)
        try {
          return await requestAgentLogEnabled(enabled)
        } finally {
          setAgentLogSaving(false)
        }
      }
      const refreshAgentLog = async () => {
        const result = await sshBridge('exec-log', {}, sessionId)
        if (result?.ok !== true) return undefined
        let value
        try { value = JSON.parse(result.text) } catch { return undefined }
        const entries = Array.isArray(value?.entries) ? value.entries : []
        setAgentLog(entries)
        return entries
      }
      const unloggedAgentLogIds = (entries) => entries
        .filter((entry) => entry !== null && typeof entry === 'object'
          && typeof entry.id === 'string' && entry.logged !== true)
        .map((entry) => entry.id)
      const importAgentLogEntries = async (ids) => {
        if (ids.length === 0) return
        const total = ids.length
        const batchSize = 10
        setAgentLogImport({ done: 0, total })
        try {
          for (let index = 0; index < total; index += batchSize) {
            const batch = ids.slice(index, index + batchSize)
            const result = await sshBridge('agent-log', { op: 'import', ids: batch }, sessionId)
            if (result?.ok !== true) break
            let value
            try { value = JSON.parse(result.text) } catch { value = undefined }
            const written = Array.isArray(value?.written) ? value.written : []
            if (written.length > 0) {
              const marked = new Set(written)
              setAgentLog((entries) => entries.map((entry) => (
                entry !== null && typeof entry === 'object' && marked.has(entry.id)
                  ? { ...entry, logged: true }
                  : entry
              )))
            }
            setAgentLogImport({ done: Math.min(total, index + batch.length), total })
            if (Array.isArray(value?.failed) && value.failed.length > 0) break
            await new Promise((resolve) => window.setTimeout(resolve, 0))
          }
        } finally {
          setAgentLogImport(null)
        }
      }
      const confirmAgentLogImport = async (includeExisting) => {
        const prompt = agentLogPrompt
        if (prompt === null) return
        setAgentLogPrompt(null)
        setAgentLogSaving(true)
        try {
          const enabled = await requestAgentLogEnabled(true)
          if (!enabled || !includeExisting) return
          // Commands may finish while the dialog is open. Re-read the buffer
          // after enabling so those entries are included as well.
          const fresh = await refreshAgentLog()
          await importAgentLogEntries(fresh === undefined ? prompt.ids : unloggedAgentLogIds(fresh))
        } finally {
          setAgentLogSaving(false)
        }
      }
      const enableAgentLogging = async () => {
        setAgentLogSaving(true)
        try {
          const fresh = await refreshAgentLog()
          const source = fresh === undefined ? agentLog : fresh
          if (source.some((entry) => entry !== null && typeof entry === 'object'
            && (entry.running === true || entry.awaitingPassword === true))) return
          const ids = unloggedAgentLogIds(source)
          if (ids.length > 0) {
            setAgentLogPrompt({ ids })
            return
          }
          await requestAgentLogEnabled(true)
        } finally {
          setAgentLogSaving(false)
        }
      }
      const toggleAgentLogging = () => {
        if (agentLogEnabled === null || agentLogSaving || agentLogImport !== null || agentLogRunning) return
        if (agentLogEnabled === true) {
          void setAgentLogging(false)
          return
        }
        void enableAgentLogging()
      }
      const requestAgentLogSafe = async (safe) => {
        setAgentLogSafeSaving(true)
        try {
          const result = await sshBridge('agent-log', { op: 'set-safe', safe }, sessionId)
          if (result?.ok !== true) return
          let value
          try { value = JSON.parse(result.text) } catch { return }
          if (value !== null && typeof value === 'object' && typeof value.safe === 'boolean') {
            setAgentLogSafe(value.safe)
          }
        } finally {
          setAgentLogSafeSaving(false)
        }
      }
      const toggleAgentLogSafe = () => {
        if (agentLogEnabled === null || agentLogSafeSaving || agentLogSaving
          || agentLogImport !== null || agentLogRunning) return
        setAgentLogToggleMenu(null)
        void requestAgentLogSafe(!agentLogSafe)
      }
      const agentLogToggleDisabled = agentLogEnabled === null || agentLogSaving
        || agentLogSafeSaving || agentLogImport !== null || agentLogRunning
      const agentLogToggleTitle = agentLogRunning
        ? t('agentLogToggleBusy')
        : `${t(agentLogEnabled === true ? 'agentLogDisable' : 'agentLogEnable')} · ${t(agentLogSafe === true ? 'agentLogSafeOn' : 'agentLogSafeOff')}`
      const openAgentLogToggleMenu = (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (agentLogToggleDisabled) return
        setAgentLogToggleMenu({ x: event.clientX, y: event.clientY })
      }
      const dismissAgentLogNotice = () => {
        setAgentLogNotice(false)
        void sshBridge('agent-log', { op: 'notice' }, sessionId)
      }
      useEffect(() => {
        if (agentTabMenu === null) return undefined
        const close = () => setAgentTabMenu(null)
        const onDown = (event) => {
          if (event.target instanceof Element && event.target.closest('.bpnd-agent-tab-menu') !== null) return
          close()
        }
        const onKey = (event) => { if (event.key === 'Escape') close() }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        window.addEventListener('blur', close)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
          window.removeEventListener('blur', close)
        }
      }, [agentTabMenu])
      useEffect(() => {
        if (terminalTabMenu === null) return undefined
        const close = () => setTerminalTabMenu(null)
        const onDown = (event) => {
          if (event.target instanceof Element && event.target.closest('.bpnd-terminal-tab-menu') !== null) return
          close()
        }
        const onKey = (event) => { if (event.key === 'Escape') close() }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        window.addEventListener('blur', close)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
          window.removeEventListener('blur', close)
        }
      }, [terminalTabMenu])
      useEffect(() => {
        if (agentLogToggleMenu === null) return undefined
        const close = () => setAgentLogToggleMenu(null)
        const onDown = (event) => {
          if (event.target instanceof Element && event.target.closest('.bpnd-agent-log-menu') !== null) return
          close()
        }
        const onKey = (event) => { if (event.key === 'Escape') close() }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        window.addEventListener('blur', close)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
          window.removeEventListener('blur', close)
        }
      }, [agentLogToggleMenu])
      useLayoutEffect(() => {
        if (agentLogToggleMenu === null) return
        const node = agentLogMenuRef.current
        if (node === null) return
        const rect = node.getBoundingClientRect()
        const edge = 4
        const left = Math.max(edge, Math.min(agentLogToggleMenu.x, window.innerWidth - rect.width - edge))
        const top = Math.max(edge, Math.min(agentLogToggleMenu.y, window.innerHeight - rect.height - edge))
        if (left !== agentLogToggleMenu.x || top !== agentLogToggleMenu.y) {
          setAgentLogToggleMenu({ x: left, y: top })
        }
      }, [agentLogToggleMenu])
      // Folded outputs are keyed by command id; drop ids that left the log.
      useEffect(() => {
        setAgentFolded((prev) => {
          if (prev.size === 0) return prev
          const present = new Set()
          for (const entry of agentLog) {
            if (entry !== null && typeof entry === 'object' && typeof entry.id === 'string') present.add(entry.id)
          }
          let changed = false
          const next = new Set()
          for (const id of prev) {
            if (present.has(id)) next.add(id)
            else changed = true
          }
          return changed ? next : prev
        })
      }, [agentLog])
      // Keep the newest command in view while the reader is at the bottom.
      // Opening the pane or expanding it jumps every area there. Switching a
      // tab marks that area at the bottom in selectAgentTab. Scrolling up
      // pauses following; reaching the bottom again resumes it on the next
      // poll when new output arrives.
      useEffect(() => {
        if (!agentLogOpen || agentPaneCollapsed) return
        for (const group of agentModel.groups) agentStickBottom.current.set(group.id, true)
      }, [agentLogOpen, agentPaneCollapsed])
      // Folding or resizing changes the list height without a scroll event;
      // refresh the "reader is at the bottom" state so the next poll does not
      // jump when the reader is no longer at the bottom.
      const syncAgentScrollControls = (groupId, list) => {
        const next = scrollControlsState(list)
        setAgentScrollControls((prev) => {
          const current = prev[groupId]
          if (current !== undefined && sameScrollControlsState(current, next)) return prev
          return { ...prev, [groupId]: next }
        })
      }
      const syncAgentStick = () => {
        for (const [groupId, list] of agentListRefs.current) {
          agentStickBottom.current.set(groupId, isScrollAtBottom(list))
          syncAgentScrollControls(groupId, list)
        }
      }
      const stopAgentScrollAnimation = (groupId) => {
        const frame = agentScrollAnimations.current.get(groupId)
        if (frame === undefined) return
        cancelAnimationFrame(frame)
        agentScrollAnimations.current.delete(groupId)
      }
      useEffect(() => () => {
        for (const frame of agentScrollAnimations.current.values()) cancelAnimationFrame(frame)
        agentScrollAnimations.current.clear()
      }, [])
      useEffect(() => {
        syncAgentStick()
      }, [agentFolded, agentHeight])
      useEffect(() => {
        window.addEventListener('resize', syncAgentStick)
        return () => window.removeEventListener('resize', syncAgentStick)
      }, [])
      // The dock lives in two possible columns: the editor column of the IDE
      // and the chat column below the prompt and its status bar. Keep the agent pane from
      // pushing the editor/chat out; the chat has its own height budget.
      useEffect(() => {
        const clamp = () => {
          if (!agentLogOpen || agentPaneCollapsed) return
          const root = agentRootRef.current
          if (root === null) return
          const editor = root.closest('.bpnd-editor-column')
          const chatHost = root.closest('.bpnd-chat-dock-host')
          const inEditor = editor !== null && editor.clientHeight > 0
          const total = inEditor ? editor.clientHeight : Math.max(100, Math.round(window.innerHeight * 0.6))
          const scope = inEditor ? editor : chatHost
          let other = 0
          if (scope !== null) {
            for (const selector of ['.bpnd-terminal-pane', '.bpnd-terminal-splitter']) {
              const element = scope.querySelector(selector)
              if (element !== null) other += element.offsetHeight
            }
          }
          const reserve = inEditor ? 100 : 0
          const max = Math.max(90, total - other - 5 - reserve)
          setAgentHeight((prev) => (prev > max ? max : prev))
        }
        clamp()
        window.addEventListener('resize', clamp)
        return () => window.removeEventListener('resize', clamp)
      }, [agentLogOpen, agentPaneCollapsed, terminalsOpen, terminalHeight, terminals.length, terminalPaneCollapsed, terminalPlacement, agentPlacement])
      useEffect(() => {
        if (!agentLogOpen || agentPaneCollapsed) return
        for (const [groupId, list] of agentListRefs.current) {
          if (agentStickBottom.current.get(groupId) !== false) scrollToBottom(list)
          syncAgentScrollControls(groupId, list)
        }
      }, [agentLog, agentLogOpen, agentPaneCollapsed, agentHeight, agentView])
      const jumpAgentScroll = (groupId, toBottom) => {
        const list = agentListRefs.current.get(groupId)
        if (list === undefined) return
        stopAgentScrollAnimation(groupId)
        const from = list.scrollTop
        const target = toBottom ? Math.max(0, list.scrollHeight - list.clientHeight) : 0
        const distance = Math.abs(target - from)
        if (!toBottom) agentStickBottom.current.set(groupId, false)
        if (distance === 0 || prefersReducedMotion()) {
          if (toBottom) {
            scrollToBottom(list)
            agentStickBottom.current.set(groupId, isScrollAtBottom(list))
          } else {
            scrollToTop(list)
            agentStickBottom.current.set(groupId, false)
          }
          syncAgentScrollControls(groupId, list)
          return
        }
        const duration = scrollAnimationDuration(distance)
        let start
        const tick = (time) => {
          if (agentListRefs.current.get(groupId) !== list) {
            agentScrollAnimations.current.delete(groupId)
            return
          }
          if (start === undefined) start = time
          const progress = Math.min(1, (time - start) / duration)
          const currentTarget = toBottom ? Math.max(0, list.scrollHeight - list.clientHeight) : 0
          list.scrollTop = scrollAnimationOffset(from, currentTarget, progress)
          syncAgentScrollControls(groupId, list)
          if (progress < 1) {
            agentScrollAnimations.current.set(groupId, requestAnimationFrame(tick))
            return
          }
          agentScrollAnimations.current.delete(groupId)
          if (toBottom) {
            scrollToBottom(list)
            agentStickBottom.current.set(groupId, true)
          } else {
            agentStickBottom.current.set(groupId, false)
          }
          syncAgentScrollControls(groupId, list)
        }
        agentScrollAnimations.current.set(groupId, requestAnimationFrame(tick))
      }
      const [sudoPrompt, setSudoPrompt] = useState(null)
      const [sudoPassword, setSudoPassword] = useState('')
      const [sudoError, setSudoError] = useState('')
      const [sudoBusy, setSudoBusy] = useState(false)
      const [sudoShow, setSudoShow] = useState(false)
      const sudoDismissed = useRef(new Set())

      // A command waiting for the sudo password opens one modal with the exact
      // command; it closes when the request is no longer pending (done/timeout).
      useEffect(() => {
        const pending = agentLog.find((entry) => entry !== null && entry.awaitingPassword === true)
        if (pending === undefined) {
          if (sudoPrompt !== null) {
            setSudoPrompt(null)
            setSudoPassword('')
            setSudoError('')
            setSudoShow(false)
            setSudoBusy(false)
          }
          return
        }
        if (sudoDismissed.current.has(pending.id)) return
        if (sudoPrompt === null || sudoPrompt.id !== pending.id) {
          setSudoPrompt({ id: pending.id, command: pending.command, connectionId: pending.connectionId })
          setSudoPassword('')
          setSudoError('')
          setSudoShow(false)
          setSudoBusy(false)
        }
      }, [agentLog, sudoPrompt])

      const submitSudo = async () => {
        if (sudoPrompt === null || sudoBusy) return
        if (sudoPassword === '') {
          setSudoError('sudoEmpty')
          return
        }
        const entryId = sudoPrompt.id
        setSudoBusy(true)
        setSudoError('')
        let sent = false
        try {
          const result = await sshBridge('exec-sudo', { entryId, password: sudoPassword }, sessionId)
          if (result?.ok === true) {
            sent = true
            setSudoPassword('')
            return
          }
          if (result?.code === 'wrong-password') {
            setSudoError('sudoWrongPassword')
            return
          }
          if (result?.code === 'not-found' || result?.code === 'cancelled'
            || result?.code === 'not-attached' || result?.code === 'attached-elsewhere'
            || result?.code === 'workspace-required') {
            sudoDismissed.current.add(entryId)
            setSudoPrompt(null)
            setSudoShow(false)
            return
          }
          setSudoError({ code: result?.code, message: result?.message })
        } finally {
          if (!sent) {
            setSudoPassword('')
            setSudoBusy(false)
          }
        }
      }

      const cancelSudo = () => {
        if (sudoPrompt === null) return
        const entryId = sudoPrompt.id
        sudoDismissed.current.add(entryId)
        setSudoPrompt(null)
        setSudoPassword('')
        setSudoError('')
        setSudoShow(false)
        setSudoBusy(false)
        void sshBridge('exec-sudo-cancel', { entryId }, sessionId)
      }

      useEffect(() => {
        if (sudoPrompt === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !sudoBusy) cancelSudo()
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [sudoPrompt, sudoBusy])

      useEffect(() => {
        if (agentLogPrompt === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setAgentLogPrompt(null)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [agentLogPrompt])

      // Placement and pane visibility belong to the project and to the dock's
      // owner component. Restore them before paint; the persistence below
      // stores the placement separately from the terminal/agent UI state.
      useEffect(() => {
        const snapshot = sessionsService?.list?.getSnapshot?.()
        const cwd = snapshot?.byId?.[sessionId]?.cwd
        setWorkspacePath(typeof cwd === 'string' ? cwd : '')
      }, [sessionId])
      const restoredPlacement = useRef(null)
      if (restoredPlacement.current === null) {
        const rawPlacement = readStoreSlot(`bpnd-ide.dockPlacement.v1:${workspaceKey}`)
        restoredPlacement.current = normalizeDockPlacement(rawPlacement)
      }
      const placementPersistReady = useRef(false)
      useLayoutEffect(() => {
        setDockUi({
          terminalPlacement: restoredPlacement.current.terminal,
          agentPlacement: restoredPlacement.current.agent,
          terminalsOpen: restoredTerminals.current.items.length > 0,
          terminalPaneCollapsed: false,
          agentLogOpen: false,
          agentPaneCollapsed: false,
        })
      }, [sessionId])
      useEffect(() => {
        const value = { terminal: terminalPlacement, agent: agentPlacement }
        writeStoreSlot(`bpnd-ide.dockPlacement.v1:${workspaceKey}`, value)
        if (!placementPersistReady.current) {
          placementPersistReady.current = true
          return undefined
        }
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { dockPlacement: value },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          persist()
        }
      }, [remote, sessionId, terminalPlacement, agentPlacement, workspaceKey])

      // Browser storage is per origin and can be empty after the Desktop
      // server port changes. The Host keeps the same project state, so use it
      // whenever a local slot for this workspace is missing.
      useEffect(() => {
        const missing = localSlots.current
        if (!missing.terminals && !missing.agentView && !missing.placement) return undefined
        let cancelled = false
        void (async () => {
          try {
            const result = await runFileAction(remote, sessionId, {
              action: 'ui-state',
              op: 'get',
            }, 10000)
            if (cancelled || result?.ok !== true) return
            const parsed = JSON.parse(result.text)
            const state = parsed !== null && typeof parsed === 'object' ? parsed.state : undefined
            if (state === null || state === undefined || typeof state !== 'object') return
            if (missing.terminals && state.terminals !== undefined) {
              const next = normalizeTerminalState(state.terminals)
              commitTerminalState(next)
              terminalSeq.current = next.items.reduce((max, item) => {
                const number = Number(String(item.key).replace(/^term-/u, ''))
                return Number.isFinite(number) && number > max ? number : max
              }, 0)
              terminalGroupSeq.current = next.groups.reduce((max, group) => {
                const number = Number(String(group.id).replace(/^tg/u, ''))
                return Number.isFinite(number) && number > max ? number : max
              }, -1)
              setTerminalsOpen(next.items.length > 0)
            }
            if (missing.agentView && state.agentView !== undefined) {
              const next = normalizeAgentView(state.agentView)
              commitAgentView(next)
              agentGroupSeq.current = next.groups.reduce((max, group) => {
                const number = Number(String(group.id).replace(/^ag/u, ''))
                return Number.isFinite(number) && number > max ? number : max
              }, -1)
            }
            if (missing.placement && state.dockPlacement !== undefined) {
              const next = normalizeDockPlacement(state.dockPlacement)
              restoredPlacement.current = next
              setDockUi({ terminalPlacement: next.terminal, agentPlacement: next.agent })
            }
          } catch { /* keep the local fallback */ }
        })()
        return () => { cancelled = true }
      }, [remote, sessionId])

      const startTerminalResize = useCallback((event) => {
        event.preventDefault()
        const startY = event.clientY
        const startHeight = terminalHeight
        const max = bottomPaneMaxHeight(event.currentTarget, ['.bpnd-agent-pane', '.bpnd-agent-splitter'], 100)
        setTerminalResizing(true)
        const move = (moveEvent) => {
          const next = Math.min(max, Math.max(100, startHeight + (startY - moveEvent.clientY)))
          setTerminalHeight(next)
        }
        const stop = () => {
          setTerminalResizing(false)
          document.removeEventListener('mousemove', move)
          document.removeEventListener('mouseup', stop)
          window.removeEventListener('blur', stop)
        }
        document.addEventListener('mousemove', move)
        document.addEventListener('mouseup', stop)
        window.addEventListener('blur', stop)
      }, [terminalHeight])

      const startAgentResize = useCallback((event) => {
        event.preventDefault()
        const startY = event.clientY
        const startHeight = agentHeight
        const max = bottomPaneMaxHeight(event.currentTarget, ['.bpnd-terminal-pane', '.bpnd-terminal-splitter'], 90)
        setAgentResizing(true)
        const move = (moveEvent) => {
          const next = Math.min(max, Math.max(90, startHeight + (startY - moveEvent.clientY)))
          setAgentHeight(next)
        }
        const stop = () => {
          setAgentResizing(false)
          document.removeEventListener('mousemove', move)
          document.removeEventListener('mouseup', stop)
          window.removeEventListener('blur', stop)
        }
        document.addEventListener('mousemove', move)
        document.addEventListener('mouseup', stop)
        window.addEventListener('blur', stop)
      }, [agentHeight])

      const toggleAgentWindow = useCallback(() => {
        setAgentPaneCollapsed(false)
        setAgentLogOpen((value) => !value)
      }, [])

      const closeAgentWindow = useCallback(() => {
        setAgentPaneCollapsed(false)
        setAgentLogOpen(false)
      }, [])

      const toggleTerminalWindow = useCallback(() => {
        setTerminalPaneCollapsed(false)
        setTerminalsOpen((value) => !value)
      }, [])

      const closeTerminalWindow = useCallback(() => {
        setTerminalPaneCollapsed(false)
        setTerminalsOpen(false)
      }, [])

      const toggleAgentEntry = useCallback((id) => {
        setAgentFolded((prev) => {
          const next = new Set(prev)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }, [])

      const selectAgentTab = (groupId, connectionId) => {
        const cur = readAgentModel()
        if ((cur.groupActive[groupId] ?? '') === connectionId && cur.activeGroupId === groupId) return
        stopAgentScrollAnimation(groupId)
        agentStickBottom.current.set(groupId, true)
        commitAgentView({
          ...cur,
          groupActive: { ...cur.groupActive, [groupId]: connectionId },
          activeGroupId: groupId,
        })
      }

      const focusAgentGroup = (groupId) => {
        const cur = readAgentModel()
        if (cur.activeGroupId === groupId) return
        commitAgentView({ ...cur, activeGroupId: groupId })
      }

      const foldAgentTab = (session, folded, groupId) => {
        if (session === null || session === undefined || !Array.isArray(session.foldableIds)) return
        selectAgentTab(groupId, session.id)
        setAgentFolded((prev) => {
          const next = new Set(prev)
          for (const id of session.foldableIds) {
            if (folded) next.add(id)
            else next.delete(id)
          }
          return next
        })
      }

      /**
       * Split the active Agent commands area. The next connection tab moves to
       * the new area: one server log is never shown in two areas at once.
       */
      const splitAgentGroup = (groupId, direction) => {
        const cur = readAgentModel()
        const counts = countSplits(cur.layout)
        if (direction === 'row' ? counts.vertical >= 3 : counts.horizontal >= 3) return
        const assigned = agentSessionIdsRef.current.filter((id) => cur.assignment[id] === groupId)
        if (assigned.length < 2) return
        const activeId = cur.groupActive[groupId] ?? ''
        const at = assigned.indexOf(activeId)
        const chosen = at >= 0 ? assigned[(at + 1) % assigned.length] : assigned[0]
        if (chosen === undefined) return
        const sourceIndex = cur.groups.findIndex((group) => group.id === groupId)
        if (sourceIndex < 0) return
        agentGroupSeq.current += 1
        const newId = `ag${agentGroupSeq.current}`
        const nextLayout = splitLayout(cur.layout, groupId, newId, direction)
        if (nextLayout === null) return
        const groups = [...cur.groups]
        groups.splice(sourceIndex + 1, 0, { id: newId })
        agentStickBottom.current.set(newId, true)
        commitAgentView(reconcileAgentView({
          groups,
          layout: nextLayout,
          groupActive: { ...cur.groupActive, [newId]: chosen },
          activeGroupId: newId,
          assignment: { ...cur.assignment, [chosen]: newId },
        }, agentSessionIdsRef.current, newestAgentConnectionRef.current))
      }

      /** Move one Agent commands tab into a new area to the right or below. */
      const openAgentTabInNewArea = (connectionId, direction) => {
        const cur = readAgentModel()
        const sourceId = cur.assignment[connectionId]
        if (sourceId === undefined) return
        const assigned = agentSessionIdsRef.current.filter((id) => cur.assignment[id] === sourceId)
        if (assigned.length < 2) return
        const counts = countSplits(cur.layout)
        if (direction === 'row' ? counts.vertical >= 3 : counts.horizontal >= 3) return
        const sourceIndex = cur.groups.findIndex((group) => group.id === sourceId)
        if (sourceIndex < 0) return
        agentGroupSeq.current += 1
        const newId = `ag${agentGroupSeq.current}`
        const nextLayout = splitLayout(cur.layout, sourceId, newId, direction)
        if (nextLayout === null) return
        const groups = [...cur.groups]
        groups.splice(sourceIndex + 1, 0, { id: newId })
        agentStickBottom.current.set(newId, true)
        commitAgentView(reconcileAgentView({
          groups,
          layout: nextLayout,
          groupActive: { ...cur.groupActive, [newId]: connectionId },
          activeGroupId: newId,
          assignment: { ...cur.assignment, [connectionId]: newId },
        }, agentSessionIdsRef.current, newestAgentConnectionRef.current))
      }

      /** Drag a connection tab to an existing Agent commands area. */
      const moveAgentTab = (connectionId, targetGroupId) => {
        const cur = readAgentModel()
        const sourceId = cur.assignment[connectionId]
        if (sourceId === undefined || sourceId === targetGroupId) return
        if (!cur.groups.some((group) => group.id === targetGroupId)) return
        agentStickBottom.current.set(targetGroupId, true)
        commitAgentView(reconcileAgentView({
          ...cur,
          groupActive: { ...cur.groupActive, [targetGroupId]: connectionId },
          activeGroupId: targetGroupId,
          assignment: { ...cur.assignment, [connectionId]: targetGroupId },
        }, agentSessionIdsRef.current, newestAgentConnectionRef.current))
      }

      const startTerminalLayoutResize = (event, path, index, direction) => {
        event.preventDefault()
        event.stopPropagation()
        const container = event.currentTarget.parentElement
        if (container === null) return
        const node = nodeAtPath(terminalStateRef.current.layout, path)
        if (node === undefined || node.type !== 'split') return
        const size = direction === 'row' ? container.clientWidth : container.clientHeight
        if (size <= 1) return
        terminalLayoutDrag.current = {
          path: [...path],
          index,
          direction,
          startSizes: [...node.sizes],
          startPos: direction === 'row' ? event.clientX : event.clientY,
          size,
        }
        setTerminalLayoutDirection(direction)
        setTerminalLayoutResizing(true)
      }

      // One splitter gesture inside the terminal area tree.
      useEffect(() => {
        if (!terminalLayoutResizing) return undefined
        const move = (event) => {
          const state = terminalLayoutDrag.current
          if (state === null) return
          const total = state.startSizes.reduce((sum, value) => sum + value, 0)
          const pair = state.startSizes[state.index] + state.startSizes[state.index + 1]
          const minimum = Math.min(pair / 2, Math.max(0.1, (60 / state.size) * total))
          const delta = (((state.direction === 'row' ? event.clientX : event.clientY) - state.startPos) / state.size) * total
          const left = Math.min(pair - minimum, Math.max(minimum, state.startSizes[state.index] + delta))
          const next = [...state.startSizes]
          next[state.index] = left
          next[state.index + 1] = pair - left
          const base = terminalStateRef.current
          commitTerminalState({
            ...base,
            layout: updateNodeSizes(base.layout, state.path, next),
          })
        }
        const stop = () => {
          setTerminalLayoutResizing(false)
          terminalLayoutDrag.current = null
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', stop)
        window.addEventListener('blur', stop)
        return () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', stop)
          window.removeEventListener('blur', stop)
        }
      }, [terminalLayoutResizing])

      const startAgentLayoutResize = (event, path, index, direction) => {
        event.preventDefault()
        event.stopPropagation()
        const container = event.currentTarget.parentElement
        if (container === null) return
        const node = nodeAtPath(readAgentModel().layout, path)
        if (node === undefined || node.type !== 'split') return
        const size = direction === 'row' ? container.clientWidth : container.clientHeight
        if (size <= 1) return
        agentLayoutDrag.current = {
          path: [...path],
          index,
          direction,
          startSizes: [...node.sizes],
          startPos: direction === 'row' ? event.clientX : event.clientY,
          size,
        }
        setAgentLayoutDirection(direction)
        setAgentLayoutResizing(true)
      }

      // One splitter gesture inside the Agent commands area tree.
      useEffect(() => {
        if (!agentLayoutResizing) return undefined
        const move = (event) => {
          const state = agentLayoutDrag.current
          if (state === null) return
          const total = state.startSizes.reduce((sum, value) => sum + value, 0)
          const pair = state.startSizes[state.index] + state.startSizes[state.index + 1]
          const minimum = Math.min(pair / 2, Math.max(0.1, (60 / state.size) * total))
          const delta = (((state.direction === 'row' ? event.clientX : event.clientY) - state.startPos) / state.size) * total
          const left = Math.min(pair - minimum, Math.max(minimum, state.startSizes[state.index] + delta))
          const next = [...state.startSizes]
          next[state.index] = left
          next[state.index + 1] = pair - left
          const cur = readAgentModel()
          commitAgentView({
            ...cur,
            layout: updateNodeSizes(cur.layout, state.path, next),
          })
        }
        const stop = () => {
          setAgentLayoutResizing(false)
          agentLayoutDrag.current = null
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', stop)
        window.addEventListener('blur', stop)
        return () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', stop)
          window.removeEventListener('blur', stop)
        }
      }, [agentLayoutResizing])

      const dropTerminalGroup = (state, groupId) => {
        if (state.groups.length <= 1) return state
        const index = state.groups.findIndex((group) => group.id === groupId)
        if (index < 0) return state
        const layout = removeGroupFromLayout(state.layout, groupId)
        if (layout === null) return state
        const groups = state.groups.filter((group) => group.id !== groupId)
        const groupActive = { ...state.groupActive }
        delete groupActive[groupId]
        const activeGroupId = state.activeGroupId === groupId
          ? (groups[Math.min(index, groups.length - 1)] ?? groups[0]).id
          : state.activeGroupId
        return { ...state, groups, layout, groupActive, activeGroupId }
      }

      /** Move a live terminal tab; its xterm reattaches to the same host PTY. */
      const moveTerminalToGroup = (state, key, targetGroupId) => {
        const item = state.items.find((entry) => entry.key === key)
        if (item === undefined || item.group === targetGroupId) return state
        if (!state.groups.some((group) => group.id === targetGroupId)) return state
        const sourceId = item.group
        const sourceItems = state.items.filter((entry) => entry.group === sourceId)
        const index = sourceItems.findIndex((entry) => entry.key === key)
        const remaining = sourceItems.filter((entry) => entry.key !== key)
        const nextItems = state.items.map((entry) => (entry.key === key
          ? { ...entry, group: targetGroupId }
          : entry))
        const nextGroupActive = { ...state.groupActive }
        if (nextGroupActive[sourceId] === key) {
          nextGroupActive[sourceId] = remaining[Math.min(index, remaining.length - 1)]?.key ?? ''
        }
        nextGroupActive[targetGroupId] = key
        let next = { ...state, items: nextItems, groupActive: nextGroupActive, activeGroupId: targetGroupId }
        if (remaining.length === 0) next = dropTerminalGroup(next, sourceId)
        return next
      }

      const openTerminal = (connection, preferredGroupId) => {
        if (connection === null || connection === undefined || typeof connection.id !== 'string') return
        const cur = terminalStateRef.current
        let groupId = typeof preferredGroupId === 'string' && cur.groups.some((group) => group.id === preferredGroupId)
          ? preferredGroupId
          : cur.activeGroupId
        if (!cur.groups.some((group) => group.id === groupId)) groupId = cur.groups[0]?.id ?? 'tg0'
        terminalSeq.current += 1
        const key = `term-${terminalSeq.current}`
        commitTerminalState({
          ...cur,
          items: [...cur.items, {
            key,
            connectionId: connection.id,
            title: typeof connection.title === 'string' && connection.title !== '' ? connection.title : connection.id,
            group: groupId,
          }],
          groupActive: { ...cur.groupActive, [groupId]: key },
          activeGroupId: groupId,
        })
        setTerminalPaneCollapsed(false)
        setTerminalsOpen(true)
      }

      const closeTerminal = (key) => {
        const cur = terminalStateRef.current
        const item = cur.items.find((entry) => entry.key === key)
        if (item === undefined) return
        // Terminal tabs belong to the workspace. Switching DSH sessions must
        // keep the shell alive, so only an explicit tab close sends
        // terminal-close; a pending open closes itself in TerminalPane.
        if (typeof item.terminalId === 'string' && item.terminalId !== '') {
          void sshBridge('terminal-close', { terminalId: item.terminalId }, sessionId)
        }
        const groupId = item.group
        const groupItems = cur.items.filter((entry) => entry.group === groupId)
        const index = groupItems.findIndex((entry) => entry.key === key)
        const remaining = groupItems.filter((entry) => entry.key !== key)
        const nextGroupActive = { ...cur.groupActive }
        if (nextGroupActive[groupId] === key) {
          nextGroupActive[groupId] = remaining[Math.min(index, remaining.length - 1)]?.key ?? ''
        }
        let next = {
          ...cur,
          items: cur.items.filter((entry) => entry.key !== key),
          groupActive: nextGroupActive,
        }
        if (remaining.length === 0) next = dropTerminalGroup(next, groupId)
        commitTerminalState(next)
      }

      const newTerminal = (preferredGroupId) => {
        const cur = terminalStateRef.current
        const groupId = typeof preferredGroupId === 'string' && cur.groups.some((group) => group.id === preferredGroupId)
          ? preferredGroupId
          : cur.activeGroupId
        const groupItems = cur.items.filter((item) => item.group === groupId)
        const source = groupItems.find((item) => item.key === cur.groupActive[groupId])
          ?? groupItems[0] ?? cur.items[cur.items.length - 1]
        if (source !== undefined) openTerminal({ id: source.connectionId, title: source.title }, groupId)
      }

      /** Split a terminal area and immediately start a new shell on its connection. */
      const splitTerminalGroup = (groupId, direction) => {
        const cur = terminalStateRef.current
        const index = cur.groups.findIndex((group) => group.id === groupId)
        if (index < 0) return
        const counts = countSplits(cur.layout)
        if (direction === 'row' ? counts.vertical >= 3 : counts.horizontal >= 3) return
        const groupItems = cur.items.filter((item) => item.group === groupId)
        const source = groupItems.find((item) => item.key === cur.groupActive[groupId]) ?? groupItems[0]
        if (source === undefined) return
        terminalGroupSeq.current += 1
        const newGroupId = `tg${terminalGroupSeq.current}`
        const nextLayout = splitLayout(cur.layout, groupId, newGroupId, direction)
        if (nextLayout === null) return
        const groups = [...cur.groups]
        groups.splice(index + 1, 0, { id: newGroupId })
        terminalSeq.current += 1
        const key = `term-${terminalSeq.current}`
        commitTerminalState({
          ...cur,
          items: [...cur.items, {
            key,
            connectionId: source.connectionId,
            title: source.title,
            group: newGroupId,
          }],
          groups,
          layout: nextLayout,
          groupActive: { ...cur.groupActive, [newGroupId]: key },
          activeGroupId: newGroupId,
        })
        setTerminalPaneCollapsed(false)
        setTerminalsOpen(true)
      }

      /** Move a live terminal tab to a new area without touching its PTY. */
      const openTerminalInNewArea = (key, direction) => {
        const cur = terminalStateRef.current
        const item = cur.items.find((entry) => entry.key === key)
        if (item === undefined) return
        const groupItems = cur.items.filter((entry) => entry.group === item.group)
        if (groupItems.length < 2) return
        const counts = countSplits(cur.layout)
        if (direction === 'row' ? counts.vertical >= 3 : counts.horizontal >= 3) return
        const index = cur.groups.findIndex((group) => group.id === item.group)
        if (index < 0) return
        terminalGroupSeq.current += 1
        const newGroupId = `tg${terminalGroupSeq.current}`
        const nextLayout = splitLayout(cur.layout, item.group, newGroupId, direction)
        if (nextLayout === null) return
        const groups = [...cur.groups]
        groups.splice(index + 1, 0, { id: newGroupId })
        const next = moveTerminalToGroup({
          ...cur,
          groups,
          layout: nextLayout,
          groupActive: { ...cur.groupActive, [newGroupId]: key },
        }, key, newGroupId)
        commitTerminalState(next)
      }

      /** Drag a live terminal tab to an existing area. */
      const moveTerminalTab = (key, targetGroupId) => {
        const cur = terminalStateRef.current
        const next = moveTerminalToGroup(cur, key, targetGroupId)
        if (next !== cur) commitTerminalState(next)
      }

      const selectTerminalTab = (groupId, key) => {
        const cur = terminalStateRef.current
        if (!cur.items.some((item) => item.key === key && item.group === groupId)) return
        if (cur.groupActive[groupId] === key && cur.activeGroupId === groupId) return
        commitTerminalState({
          ...cur,
          groupActive: { ...cur.groupActive, [groupId]: key },
          activeGroupId: groupId,
        })
      }

      const focusTerminalGroup = (groupId) => {
        const cur = terminalStateRef.current
        if (cur.activeGroupId === groupId || !cur.groups.some((group) => group.id === groupId)) return
        commitTerminalState({ ...cur, activeGroupId: groupId })
      }


      const terminalSplitCounts = countSplits(terminalState.layout)
      const agentSplitCounts = countSplits(agentModel.layout)
      openTerminalRef.current = openTerminal

      const renderTerminalArea = (groupId) => {
        const groupItems = terminals.filter((term) => term.group === groupId)
        const groupActiveKey = groupItems.some((term) => term.key === terminalState.groupActive[groupId])
          ? terminalState.groupActive[groupId]
          : (groupItems.at(-1)?.key ?? '')
        const canSplit = groupItems.length > 0
        return h('section', {
          key: groupId,
          className: 'bpnd-terminal-area' + (terminalDropGroup === groupId ? ' is-drop-target' : ''),
          onMouseDownCapture: () => focusTerminalGroup(groupId),
          onDragOver: (event) => {
            const dragKey = terminalDragRef.current
            if (dragKey === '') return
            const dragged = terminalStateRef.current.items.find((item) => item.key === dragKey)
            if (dragged === undefined || dragged.group === groupId) return
            event.preventDefault()
            event.stopPropagation()
            if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
            if (terminalDropGroup !== groupId) setTerminalDropGroup(groupId)
          },
          onDragLeave: (event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            if (terminalDropGroup === groupId) setTerminalDropGroup('')
          },
          onDrop: (event) => {
            const dragKey = terminalDragRef.current !== ''
              ? terminalDragRef.current
              : (event.dataTransfer === null ? '' : event.dataTransfer.getData('application/x-bpnd-terminal-tab'))
            if (dragKey === '') return
            event.preventDefault()
            event.stopPropagation()
            terminalDragRef.current = ''
            setTerminalDragKey('')
            setTerminalDropGroup('')
            moveTerminalTab(dragKey, groupId)
          },
        },
          groupItems.length === 0 ? null : h('div', { className: 'bpnd-area-head' },
            h('div', { className: 'bpnd-terminal-tabs' },
              groupItems.map((term) => {
                const label = terminalLabels.get(term.key) ?? term.title
                const isActive = term.key === groupActiveKey
                return h('div', {
                  key: term.key,
                  className: 'bpnd-terminal-tab' + (isActive ? ' is-active' : '')
                    + (term.key === terminalDragKey ? ' is-dragging' : ''),
                  onContextMenu: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setTerminalTabMenu({ key: term.key, x: event.clientX, y: event.clientY })
                  },
                },
                  h('button', {
                    type: 'button',
                    className: 'bpnd-terminal-tab-label',
                    title: label,
                    draggable: true,
                    onClick: () => selectTerminalTab(groupId, term.key),
                    onDragStart: (event) => {
                      terminalDragRef.current = term.key
                      setTerminalDragKey(term.key)
                      if (event.dataTransfer !== null) {
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('application/x-bpnd-terminal-tab', term.key)
                      }
                    },
                    onDragEnd: () => {
                      terminalDragRef.current = ''
                      setTerminalDragKey('')
                      setTerminalDropGroup('')
                    },
                  }, label),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-terminal-tab-close',
                    title: t('terminalClose'),
                    'aria-label': t('terminalClose'),
                    onClick: () => closeTerminal(term.key),
                  }, '\u00d7'),
                )
              }),
              h('button', {
                type: 'button',
                className: 'bpnd-terminal-new',
                title: t('terminalNew'),
                'aria-label': t('terminalNew'),
                onClick: () => newTerminal(groupId),
              }, '+'),
            ),
            h('div', { className: 'bpnd-area-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-group-action',
                title: t('splitRight'),
                'aria-label': t('splitRight'),
                disabled: !canSplit || terminalSplitCounts.vertical >= 3,
                onClick: (event) => {
                  event.stopPropagation()
                  splitTerminalGroup(groupId, 'row')
                },
              }, h(SplitIcon, null)),
              h('button', {
                type: 'button',
                className: 'bpnd-group-action',
                title: t('splitDown'),
                'aria-label': t('splitDown'),
                disabled: !canSplit || terminalSplitCounts.horizontal >= 3,
                onClick: (event) => {
                  event.stopPropagation()
                  splitTerminalGroup(groupId, 'column')
                },
              }, h(SplitDownIcon, null)),
            ),
          ),
          h('div', { className: 'bpnd-terminal-body' },
            groupItems.length === 0
              ? h('div', { className: 'bpnd-terminal-empty' }, t('terminalEmpty'))
              : groupItems.map((term) => h('div', {
                key: term.key,
                className: 'bpnd-term-slot' + (term.key === groupActiveKey ? ' is-active' : ''),
              },
                h(TerminalPane, {
                  connectionId: term.connectionId,
                  initialTerminalId: term.terminalId,
                  sessionId,
                  onGone: () => closeTerminal(term.key),
                  onTerminalId: (terminalId) => {
                    const base = terminalStateRef.current
                    if (!base.items.some((item) => item.key === term.key)) return
                    commitTerminalState({
                      ...base,
                      items: base.items.map((item) => (item.key === term.key ? { ...item, terminalId } : item)),
                    })
                  },
                  t,
                  dark,
                  active: terminalsOpen && !terminalPaneCollapsed && term.key === groupActiveKey,
                  fontSize: terminalFontSize,
                }),
              )),
          ),
        )
      }

      const renderTerminalLayout = (node, path) => {
        if (node.type === 'leaf') return renderTerminalArea(node.groupId)
        const parts = []
        node.children.forEach((child, index) => {
          if (index > 0) {
            parts.push(h('div', {
              key: `s${index}`,
              className: 'bpnd-area-splitter ' + (node.direction === 'row' ? 'is-row' : 'is-column'),
              role: 'separator',
              'aria-orientation': node.direction === 'row' ? 'vertical' : 'horizontal',
              onMouseDown: (event) => startTerminalLayoutResize(event, path, index - 1, node.direction),
            }))
          }
          parts.push(h('div', {
            key: `c${index}`,
            className: 'bpnd-layout-cell',
            style: { flexGrow: node.sizes[index] ?? 1, flexBasis: 0 },
          }, renderTerminalLayout(child, [...path, index])))
        })
        return h('div', {
          key: path.length === 0 ? 'root' : path.join('-'),
          className: 'bpnd-layout ' + (node.direction === 'row' ? 'is-row' : 'is-column'),
        }, parts)
      }

      const renderAgentArea = (groupId) => {
        const areaSessions = agentSessions.filter((session) => agentModel.assignment[session.id] === groupId)
        const activeId = areaSessions.some((session) => session.id === agentModel.groupActive[groupId])
          ? agentModel.groupActive[groupId]
          : (areaSessions[0]?.id ?? '')
        const activeIndex = areaSessions.findIndex((session) => session.id === activeId)
        const visibleEntries = activeId === ''
          ? []
          : agentLog.filter((entry) => entry !== null && typeof entry === 'object' && entry.connectionId === activeId)
        const canSplit = areaSessions.length >= 2
        const listId = `${agentTabsId.current}-${groupId}-list`
        return h('section', {
          key: groupId,
          className: 'bpnd-agent-area' + (agentDropGroup === groupId ? ' is-drop-target' : ''),
          onMouseDownCapture: () => focusAgentGroup(groupId),
          onDragOver: (event) => {
            const dragId = agentDragRef.current
            if (dragId === '') return
            const sourceId = agentModel.assignment[dragId]
            if (sourceId === undefined || sourceId === groupId) return
            event.preventDefault()
            event.stopPropagation()
            if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
            if (agentDropGroup !== groupId) setAgentDropGroup(groupId)
          },
          onDragLeave: (event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            if (agentDropGroup === groupId) setAgentDropGroup('')
          },
          onDrop: (event) => {
            const dragId = agentDragRef.current !== ''
              ? agentDragRef.current
              : (event.dataTransfer === null ? '' : event.dataTransfer.getData('application/x-bpnd-agent-tab'))
            if (dragId === '') return
            event.preventDefault()
            event.stopPropagation()
            agentDragRef.current = ''
            setAgentDragKey('')
            setAgentDropGroup('')
            moveAgentTab(dragId, groupId)
          },
        },
          areaSessions.length === 0 ? null : h('div', { className: 'bpnd-area-head' },
            areaSessions.length > 0 ? h('div', {
              className: 'bpnd-agent-tabs',
              role: 'tablist',
              'aria-label': t('agentLogSessions'),
            },
              areaSessions.map((session, index) => {
                const isActive = session.id === activeId
                const foldable = session.foldableIds.length > 0
                const allFolded = foldable && session.foldableIds.every((id) => agentFolded.has(id))
                const foldTitle = !foldable
                  ? t('agentLogNoOutput')
                  : t(allFolded ? 'agentLogUnfoldAll' : 'agentLogFoldAll')
                return h('div', {
                  key: session.id,
                  className: 'bpnd-agent-tab-wrap' + (isActive ? ' is-active' : '')
                    + (session.id === agentDragKey ? ' is-dragging' : ''),
                  role: 'presentation',
                  onContextMenu: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setAgentTabMenu({
                      x: event.clientX,
                      y: event.clientY,
                      sessionId: session.id,
                    })
                  },
                },
                  h('button', {
                    id: `${agentTabsId.current}-${groupId}-tab-${index}`,
                    type: 'button',
                    role: 'tab',
                    className: 'bpnd-agent-tab' + (isActive ? ' is-active' : ''),
                    'aria-selected': isActive,
                    'aria-controls': listId,
                    tabIndex: isActive ? 0 : -1,
                    title: session.title,
                    draggable: true,
                    onClick: () => selectAgentTab(groupId, session.id),
                    onDragStart: (event) => {
                      agentDragRef.current = session.id
                      setAgentDragKey(session.id)
                      if (event.dataTransfer !== null) {
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('application/x-bpnd-agent-tab', session.id)
                      }
                    },
                    onDragEnd: () => {
                      agentDragRef.current = ''
                      setAgentDragKey('')
                      setAgentDropGroup('')
                    },
                    onKeyDown: (event) => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight'
                        && event.key !== 'Home' && event.key !== 'End') return
                      event.preventDefault()
                      const tablist = event.currentTarget.closest('.bpnd-agent-tabs')
                      const buttons = tablist !== null
                        ? Array.from(tablist.querySelectorAll('[role="tab"]'))
                        : []
                      const at = buttons.indexOf(event.currentTarget)
                      if (at < 0 || buttons.length === 0) return
                      let next = at
                      if (event.key === 'ArrowLeft') next = (at - 1 + buttons.length) % buttons.length
                      else if (event.key === 'ArrowRight') next = (at + 1) % buttons.length
                      else if (event.key === 'Home') next = 0
                      else next = buttons.length - 1
                      const target = buttons[next]
                      if (target instanceof HTMLElement) target.focus()
                      const targetSession = areaSessions[next]
                      if (targetSession !== undefined) selectAgentTab(groupId, targetSession.id)
                    },
                  },
                    h('span', { className: 'bpnd-agent-tab-name' }, session.title),
                    h('span', { className: 'bpnd-agent-tab-count' }, String(session.count)),
                    session.running ? h('span', {
                      className: 'bpnd-agent-tab-run',
                      role: 'img',
                      title: t('agentLogRunning'),
                      'aria-label': t('agentLogRunning'),
                    }) : null,
                  ),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-agent-tab-fold',
                    title: foldTitle,
                    'aria-label': foldTitle,
                    disabled: !foldable,
                    onClick: (event) => {
                      event.stopPropagation()
                      if (!foldable) return
                      foldAgentTab(session, !allFolded, groupId)
                    },
                  }, h(AgentLogTabFoldIcon, { expand: allFolded })),
                )
              }),
            ) : null,
            h('div', { className: 'bpnd-area-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-group-action',
                title: t('splitRight'),
                'aria-label': t('splitRight'),
                disabled: !canSplit || agentSplitCounts.vertical >= 3,
                onClick: (event) => {
                  event.stopPropagation()
                  splitAgentGroup(groupId, 'row')
                },
              }, h(SplitIcon, null)),
              h('button', {
                type: 'button',
                className: 'bpnd-group-action',
                title: t('splitDown'),
                'aria-label': t('splitDown'),
                disabled: !canSplit || agentSplitCounts.horizontal >= 3,
                onClick: (event) => {
                  event.stopPropagation()
                  splitAgentGroup(groupId, 'column')
                },
              }, h(SplitDownIcon, null)),
            ),
          ),
          h('div', { className: 'bpnd-agent-scroll' },
            h('div', {
              id: areaSessions.length > 0 ? listId : undefined,
              role: areaSessions.length > 0 ? 'tabpanel' : undefined,
              'aria-labelledby': areaSessions.length > 0 && activeIndex >= 0
                ? `${agentTabsId.current}-${groupId}-tab-${activeIndex}`
                : undefined,
              className: 'bpnd-agent-list',
              style: { fontSize: `${Math.round(0.78 * agentContentZoom * 1000) / 1000}em` },
              ref: (node) => {
                if (node === null) agentListRefs.current.delete(groupId)
                else agentListRefs.current.set(groupId, node)
              },
              onScroll: (event) => {
                agentStickBottom.current.set(groupId, isScrollAtBottom(event.currentTarget))
                syncAgentScrollControls(groupId, event.currentTarget)
              },
              onWheel: () => stopAgentScrollAnimation(groupId),
              onTouchStart: () => stopAgentScrollAnimation(groupId),
              onPointerDown: () => stopAgentScrollAnimation(groupId),
            },
              visibleEntries.length === 0
                ? h('div', { className: 'bpnd-agent-empty' }, t('agentLogEmpty'))
                : visibleEntries.map((entry) => {
                const folded = agentFolded.has(entry.id)
                const hasOutput = entry.stdout !== '' || entry.stderr !== ''
                const foldIcon = h('svg', {
                  viewBox: '0 0 16 16', className: 'bpnd-icon', 'aria-hidden': true,
                  style: { width: '1em', height: '1em' },
                }, h('path', {
                  d: 'M5 3l5 5-5 5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5,
                  strokeLinecap: 'round', strokeLinejoin: 'round',
                }))
                return h('div', {
                  key: entry.id,
                  className: 'bpnd-agent-entry'
                    + (entry.running ? ' is-running' : '')
                    + (!entry.running && entry.error !== undefined ? ' is-error' : '')
                    + (folded ? ' is-folded' : ''),
                },
                  h('div', { className: 'bpnd-agent-cmd-row' },
                    hasOutput ? h('button', {
                      type: 'button',
                      className: 'bpnd-agent-fold',
                      title: t(folded ? 'agentLogUnfold' : 'agentLogFold'),
                      'aria-label': t(folded ? 'agentLogUnfold' : 'agentLogFold'),
                      'aria-expanded': !folded,
                      onClick: () => toggleAgentEntry(entry.id),
                    }, foldIcon) : h('span', { className: 'bpnd-agent-fold is-empty', 'aria-hidden': true }, foldIcon),
                    h('div', { className: 'bpnd-agent-cmd' }, `$ ${agentCommandText(entry)}`),
                    h('div', { className: 'bpnd-agent-copy-btns' },
                      h('button', {
                        type: 'button',
                        className: 'bpnd-agent-copy',
                        title: t('agentLogCopyCommand'),
                        'aria-label': t('agentLogCopyCommand'),
                        onClick: (event) => {
                          event.stopPropagation()
                          void copyText(agentCommandText(entry))
                        },
                      }, h(CopyCommandIcon)),
                      h('button', {
                        type: 'button',
                        className: 'bpnd-agent-copy',
                        title: t('agentLogCopyOutput'),
                        'aria-label': t('agentLogCopyOutput'),
                        onClick: (event) => {
                          event.stopPropagation()
                          void copyText(agentEntryText(entry))
                        },
                      }, h(CopyOutputIcon)),
                    ),
                  ),
                  h('div', { className: 'bpnd-agent-meta' }, agentEntryMeta(entry)),
                  hasOutput && !folded
                    ? h('pre', { className: 'bpnd-agent-out' }, agentOutputText(entry))
                    : null,
                )
                }),
            ),
            h(ScrollJumpButtons, {
              t,
              state: agentScrollControls[groupId],
              onTop: () => jumpAgentScroll(groupId, false),
              onBottom: () => jumpAgentScroll(groupId, true),
            }),
          ),
        )
      }

      const renderAgentLayout = (node, path) => {
        if (node.type === 'leaf') return renderAgentArea(node.groupId)
        const parts = []
        node.children.forEach((child, index) => {
          if (index > 0) {
            parts.push(h('div', {
              key: `s${index}`,
              className: 'bpnd-area-splitter ' + (node.direction === 'row' ? 'is-row' : 'is-column'),
              role: 'separator',
              'aria-orientation': node.direction === 'row' ? 'vertical' : 'horizontal',
              onMouseDown: (event) => startAgentLayoutResize(event, path, index - 1, node.direction),
            }))
          }
          parts.push(h('div', {
            key: `c${index}`,
            className: 'bpnd-layout-cell',
            style: { flexGrow: node.sizes[index] ?? 1, flexBasis: 0 },
          }, renderAgentLayout(child, [...path, index])))
        })
        return h('div', {
          key: path.length === 0 ? 'root' : path.join('-'),
          className: 'bpnd-layout ' + (node.direction === 'row' ? 'is-row' : 'is-column'),
        }, parts)
      }

      const terminalTabMenuItem = terminalTabMenu === null
        ? undefined
        : terminalState.items.find((item) => item.key === terminalTabMenu.key)
      const terminalTabMenuGroupItems = terminalTabMenuItem === undefined
        ? []
        : terminalState.items.filter((item) => item.group === terminalTabMenuItem.group)
      const agentTabMenuGroup = agentTabMenu === null ? undefined : agentModel.assignment[agentTabMenu.sessionId]
      const agentTabMenuGroupSize = agentTabMenuGroup === undefined
        ? 0
        : agentSessions.filter((session) => agentModel.assignment[session.id] === agentTabMenuGroup).length

      const dockRootStyle = {
        fontSize: `${BASE_PX * zoom * BASE_SCALE}px`,
        '--bpnd-content-zoom': `${contentZoom}em`,
        '--bpnd-menu-zoom': `${menuZoom}em`,
      }
      /**
       * Fixed-position popups cannot live inside the chat dock: its host can
       * establish a transform/stacking context, which makes viewport
       * coordinates and clipping wrong. Render them under <body> with the
       * panel's theme variables instead.
       */
      const floatingMenu = (menu) => {
        if (typeof document === 'undefined') return menu
        return createPortal(h('div', {
          className: 'bpnd-panel bpnd-floating-menu-root',
          style: {
            ...dockRootStyle,
            position: 'fixed',
            left: 0,
            top: 0,
            width: 0,
            height: 0,
            minHeight: 0,
            overflow: 'visible',
            pointerEvents: 'none',
            zIndex: 10000,
          },
        }, h('div', { style: { pointerEvents: 'auto' } }, menu)), document.body)
      }
      const terminalRootClass = 'bpnd-panel bpnd-dock-root'
        + (terminalPlacement === 'chat' ? ' is-chat-docked' : ' is-ide-docked')
        + (terminalLayoutResizing && terminalLayoutDirection === 'row' ? ' is-resizing is-cols'
          : terminalLayoutResizing && terminalLayoutDirection === 'column' ? ' is-resizing is-rows' : '')
        + (terminalResizing ? ' is-terminal-resizing' : '')
      const terminalDock = h('div', {
        className: terminalRootClass,
        style: dockRootStyle,
      },
        terminalPlacement === 'chat' && !terminalsOpen ? h('div', {
          className: 'bpnd-dock-return-bar',
        }, h('button', {
          type: 'button',
          className: 'bpnd-dock-return',
          title: t('terminalToIde'),
          onClick: () => setTerminalPlacement('ide'),
        }, h(DockPlacementIcon, { inChat: true }), t('terminalToIde'))) : null,
            terminalsOpen && !terminalPaneCollapsed && terminals.length > 0 ? h('div', {
              className: 'bpnd-terminal-splitter',
              role: 'separator',
              'aria-orientation': 'horizontal',
              onMouseDown: startTerminalResize,
            }) : null,
            terminalsOpen || terminals.length > 0 ? h('section', {
              // Kept mounted while hidden or collapsed: unmounting closes the
              // host PTY, so only the CSS visibility changes.
              className: 'bpnd-terminal-pane' + (terminalsOpen ? '' : ' is-hidden')
                + (terminalPaneCollapsed ? ' is-collapsed' : ''),
              style: terminalPaneCollapsed ? undefined : { height: `${terminalHeight}px` },
            },
              h('div', {
                className: 'bpnd-terminal-head' + (terminalPaneCollapsed ? ' is-strip' : ''),
                title: terminalPaneCollapsed ? t('paneExpand') : undefined,
                onClick: terminalPaneCollapsed ? () => setTerminalPaneCollapsed(false) : undefined,
              },
                h('span', { className: 'bpnd-pane-icon', 'aria-hidden': true }, h(TerminalWindowIcon)),
                h('span', { className: 'bpnd-terminal-title' }, t('terminalWindowTitle')),
                h('span', { className: 'bpnd-terminal-count' }, String(terminals.length)),
                terminalPaneCollapsed && activeTerminalIndex >= 0
                  ? h('span', {
                    className: 'bpnd-terminal-strip-session',
                    title: activeTerminalLabel,
                  }, activeTerminalLabel)
                  : null,
                h('div', { className: 'bpnd-terminal-actions' },
                  h('button', {
                    type: 'button',
                    className: 'bpnd-terminal-toggle bpnd-dock-toggle',
                    title: t(terminalPlacement === 'chat' ? 'terminalToIde' : 'terminalToChat'),
                    'aria-label': t(terminalPlacement === 'chat' ? 'terminalToIde' : 'terminalToChat'),
                    onClick: (event) => {
                      event.stopPropagation()
                      setTerminalPlacement(terminalPlacement === 'chat' ? 'ide' : 'chat')
                    },
                  }, h(DockPlacementIcon, { inChat: terminalPlacement === 'chat' })),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-terminal-toggle',
                    title: t(terminalPaneCollapsed ? 'paneExpand' : 'paneCollapse'),
                    'aria-label': t(terminalPaneCollapsed ? 'paneExpand' : 'paneCollapse'),
                    'aria-expanded': !terminalPaneCollapsed,
                    onClick: (event) => {
                      event.stopPropagation()
                      setTerminalPaneCollapsed((value) => !value)
                    },
                  }, h(PaneChevron, { collapsed: terminalPaneCollapsed })),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-terminal-close',
                    title: t('paneHide'),
                    'aria-label': t('paneHide'),
                    onClick: (event) => {
                      event.stopPropagation()
                      closeTerminalWindow()
                    },
                  }, '\u00d7'),
                ),
              ),
              h('div', { className: 'bpnd-terminal-layout' },
                renderTerminalLayout(terminalState.layout, []),
              ),
              terminalTabMenu === null ? null : floatingMenu(h('div', {
                className: 'bpnd-menu bpnd-ctx-menu bpnd-terminal-tab-menu',
                role: 'menu',
                style: {
                  position: 'fixed',
                  left: `${terminalTabMenu.x}px`,
                  top: `${terminalTabMenu.y}px`,
                  zIndex: 10000,
                },
                onClick: (event) => event.stopPropagation(),
                onContextMenu: (event) => event.preventDefault(),
              },
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'bpnd-menu-item',
                  disabled: terminalTabMenuGroupItems.length < 2 || terminalSplitCounts.vertical >= 3,
                  onClick: () => {
                    const key = terminalTabMenu.key
                    setTerminalTabMenu(null)
                    openTerminalInNewArea(key, 'row')
                  },
                }, t('openInNewAreaRight')),
                h('button', {
                  type: 'button',
                  role: 'menuitem',
                  className: 'bpnd-menu-item',
                  disabled: terminalTabMenuGroupItems.length < 2 || terminalSplitCounts.horizontal >= 3,
                  onClick: () => {
                    const key = terminalTabMenu.key
                    setTerminalTabMenu(null)
                    openTerminalInNewArea(key, 'column')
                  },
                }, t('openInNewAreaDown')),
              )),
            ) : null,
      )
      const agentRootClass = 'bpnd-panel bpnd-dock-root'
        + (agentPlacement === 'chat' ? ' is-chat-docked' : ' is-ide-docked')
        + (agentLayoutResizing && agentLayoutDirection === 'row' ? ' is-resizing is-cols'
          : agentLayoutResizing && agentLayoutDirection === 'column' ? ' is-resizing is-rows' : '')
        + (agentResizing ? ' is-agent-resizing' : '')
      const agentDock = h('div', {
        ref: agentRootRef,
        className: agentRootClass,
        style: dockRootStyle,
      },
        agentPlacement === 'chat' && !agentLogOpen ? h('div', {
          className: 'bpnd-dock-return-bar',
        }, h('button', {
          type: 'button',
          className: 'bpnd-dock-return',
          title: t('agentToIde'),
          onClick: () => setAgentPlacement('ide'),
        }, h(DockPlacementIcon, { inChat: true }), t('agentToIde'))) : null,
            agentLogOpen && !agentPaneCollapsed ? h('div', {
              className: 'bpnd-agent-splitter',
              role: 'separator',
              'aria-orientation': 'horizontal',
              onMouseDown: startAgentResize,
            }) : null,
            agentLogOpen ? h('section', {
              className: 'bpnd-agent-pane' + (agentPaneCollapsed ? ' is-collapsed' : ''),
              style: agentPaneCollapsed ? undefined : { height: `${agentHeight}px` },
            },
              h('div', {
                className: 'bpnd-agent-head' + (agentPaneCollapsed ? ' is-strip' : ''),
                title: agentPaneCollapsed ? t('paneExpand') : undefined,
                onClick: agentPaneCollapsed ? () => setAgentPaneCollapsed(false) : undefined,
              },
                h('span', { className: 'bpnd-pane-icon', 'aria-hidden': true }, h(AgentCommandsIcon)),
                h('span', { className: 'bpnd-agent-title' }, t('agentLogTitle')),
                h('span', { className: 'bpnd-agent-count' }, String(agentLog.length)),
                agentPaneCollapsed && agentSessions.length > 1 && activeAgentSession !== undefined
                  ? h('span', {
                    className: 'bpnd-agent-strip-session',
                    title: activeAgentSession.title,
                  }, activeAgentSession.title)
                  : null,
                h('div', { className: 'bpnd-agent-actions' },
                  h('button', {
                    type: 'button',
                    className: 'bpnd-agent-log-toggle' + (agentLogEnabled === true ? ' is-on' : ''),
                    title: agentLogToggleTitle,
                    'aria-label': agentLogToggleTitle,
                    'aria-pressed': agentLogEnabled === true,
                    disabled: agentLogToggleDisabled,
                    onClick: (event) => {
                      event.stopPropagation()
                      toggleAgentLogging()
                    },
                    onContextMenu: openAgentLogToggleMenu,
                  }, h(AgentLogFileIcon, { active: agentLogEnabled === true }),
                  h('span', { className: 'bpnd-agent-log-label' }, t('agentLogBadge')),
                  h(AgentLogSafeIcon, { active: agentLogSafe === true })),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-agent-toggle bpnd-dock-toggle',
                    title: t(agentPlacement === 'chat' ? 'agentToIde' : 'agentToChat'),
                    'aria-label': t(agentPlacement === 'chat' ? 'agentToIde' : 'agentToChat'),
                    onClick: (event) => {
                      event.stopPropagation()
                      setAgentPlacement(agentPlacement === 'chat' ? 'ide' : 'chat')
                    },
                  }, h(DockPlacementIcon, { inChat: agentPlacement === 'chat' })),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-agent-toggle',
                    title: t(agentPaneCollapsed ? 'paneExpand' : 'paneCollapse'),
                    'aria-label': t(agentPaneCollapsed ? 'paneExpand' : 'paneCollapse'),
                    'aria-expanded': !agentPaneCollapsed,
                    onClick: (event) => {
                      event.stopPropagation()
                      setAgentPaneCollapsed((value) => !value)
                    },
                  }, h(PaneChevron, { collapsed: agentPaneCollapsed })),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-agent-close',
                    title: t('paneHide'),
                    'aria-label': t('paneHide'),
                    onClick: (event) => {
                      event.stopPropagation()
                      closeAgentWindow()
                    },
                  }, '\u00d7'),
                ),
              ),
              agentPaneCollapsed ? null : h(React.Fragment, null,
                agentLogEnabled === true && agentLogNotice && agentLog.length > 0
                  ? h('div', {
                    className: 'bpnd-agent-log-notice',
                    role: 'status',
                  },
                    h('span', { className: 'bpnd-agent-log-notice-text' },
                      t(agentLogSafe === true ? 'agentLogNoticeSafe' : 'agentLogNotice')),
                    h('button', {
                      type: 'button',
                      className: 'bpnd-agent-log-notice-close',
                      title: t('close'),
                      'aria-label': t('close'),
                      onClick: dismissAgentLogNotice,
                    }, '\u00d7'),
                  )
                  : null,
                h('div', { className: 'bpnd-agent-layout' },
                  renderAgentLayout(agentModel.layout, []),
                ),
              ),
            ) : null,
        agentTabMenu === null ? null : floatingMenu(h('div', {
          className: 'bpnd-menu bpnd-ctx-menu bpnd-agent-tab-menu',
          role: 'menu',
          style: {
            position: 'fixed',
            left: `${agentTabMenu.x}px`,
            top: `${agentTabMenu.y}px`,
            zIndex: 10000,
          },
          onClick: (event) => event.stopPropagation(),
          onContextMenu: (event) => event.preventDefault(),
        },
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'bpnd-menu-item',
            onClick: () => {
              const connectionId = agentTabMenu.sessionId
              setAgentTabMenu(null)
              copyAgentTab(connectionId)
            },
          }, t('agentLogCopyAll')),
          h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'bpnd-menu-item',
            disabled: agentTabMenuGroupSize < 2 || agentSessions.length < 2 || agentSplitCounts.vertical >= 3,
            onClick: () => {
              const connectionId = agentTabMenu.sessionId
              setAgentTabMenu(null)
              openAgentTabInNewArea(connectionId, 'row')
            },
          }, t('openInNewAreaRight')),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'bpnd-menu-item',
            disabled: agentTabMenuGroupSize < 2 || agentSessions.length < 2 || agentSplitCounts.horizontal >= 3,
            onClick: () => {
              const connectionId = agentTabMenu.sessionId
              setAgentTabMenu(null)
              openAgentTabInNewArea(connectionId, 'column')
            },
          }, t('openInNewAreaDown')),
        )),
        agentLogToggleMenu === null ? null : floatingMenu(h('div', {
          ref: agentLogMenuRef,
          className: 'bpnd-menu bpnd-ctx-menu bpnd-agent-log-menu',
          role: 'menu',
          style: {
            position: 'fixed',
            left: `${agentLogToggleMenu.x}px`,
            top: `${agentLogToggleMenu.y}px`,
            zIndex: 10000,
          },
          onClick: (event) => event.stopPropagation(),
          onContextMenu: (event) => event.preventDefault(),
        },
          h('button', {
            type: 'button',
            role: 'menuitemcheckbox',
            'aria-checked': agentLogSafe === true,
            className: 'bpnd-menu-item',
            disabled: agentLogSafeSaving || agentLogRunning,
            onClick: toggleAgentLogSafe,
          },
            h('span', { className: 'bpnd-menu-check' }, agentLogSafe === true ? '✓' : ''),
            h('span', null, t('agentLogSafeMode')),
          ),
        )),
        sudoPrompt === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('sudoTitle')),
            h('div', { className: 'bpnd-dialog-sub' },
              `${agentLogTitles[sudoPrompt.connectionId] ?? sudoPrompt.connectionId}: ${sudoPrompt.command}`),
            h('div', { className: 'bpnd-dialog-sub' }, t('sudoHint')),
            h('div', { className: 'bpnd-pwd-wrap' },
              h('input', {
                type: sudoShow ? 'text' : 'password',
                className: 'bpnd-dialog-input',
                autoFocus: true,
                autoComplete: 'off',
                spellCheck: false,
                value: sudoPassword,
                disabled: sudoBusy,
                onChange: (event) => setSudoPassword(event.target.value),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  void submitSudo()
                },
              }),
              h('button', {
                type: 'button',
                className: 'bpnd-pwd-eye',
                title: t(sudoShow ? 'sshHidePassword' : 'sshShowPassword'),
                'aria-label': t(sudoShow ? 'sshHidePassword' : 'sshShowPassword'),
                'aria-pressed': sudoShow,
                onClick: () => setSudoShow((value) => !value),
              }, h('svg', {
                viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor',
                strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
              },
                h('path', { d: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z' }),
                h('circle', { cx: 12, cy: 12, r: 2.8 }))),
            ),
      sudoError === '' ? null : h('div', { className: 'bpnd-dialog-error' },
        typeof sudoError === 'object' ? execFailureText(t, sudoError.code, sudoError.message) : uiText(t, sudoError)),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn is-primary',
                disabled: sudoBusy,
                onClick: () => { void submitSudo() },
              }, sudoBusy ? t('sudoSubmitting') : t('sudoSubmit')),
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                disabled: sudoBusy,
                onClick: cancelSudo,
              }, t('cancel')),
            ),
          ),
        ),
        agentLogPrompt === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('agentLogImportTitle')),
            h('div', { className: 'bpnd-dialog-sub' },
              t('agentLogImportText').replace('{count}', String(agentLogPrompt.ids.length))),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                onClick: () => { void confirmAgentLogImport(false) },
              }, t('agentLogImportNew')),
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn is-primary',
                onClick: () => { void confirmAgentLogImport(true) },
              }, t('agentLogImportAll')),
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                onClick: () => setAgentLogPrompt(null),
              }, t('cancel')),
            ),
          ),
        ),
        agentLogImport === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-busy': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('agentLogImportProgress')),
            h('div', {
              className: 'bpnd-log-progress',
              role: 'progressbar',
              'aria-valuemin': 0,
              'aria-valuemax': agentLogImport.total,
              'aria-valuenow': agentLogImport.done,
            }, h('span', {
              style: {
                width: `${agentLogImport.total === 0
                  ? 0
                  : Math.round((agentLogImport.done / agentLogImport.total) * 100)}%`,
              },
            })),
            h('div', { className: 'bpnd-dialog-sub' },
              `${agentLogImport.done} / ${agentLogImport.total}`),
          ),
        ),
      )
      const terminalTarget = terminalPlacement === 'chat' ? terminalChatHost : terminalIdeTarget
      const agentTarget = agentPlacement === 'chat' ? agentChatHost : agentIdeTarget
      const anyChat = terminalPlacement === 'chat' || agentPlacement === 'chat'
      return h(React.Fragment, null,
        anyChat ? h('div', { className: 'bpnd-chat-dock-host' },
          h('div', {
            className: 'bpnd-dock-slot',
            ref: terminalChatRef,
            style: terminalPlacement === 'chat' ? undefined : { display: 'none' },
          }),
          h('div', {
            className: 'bpnd-dock-slot',
            ref: agentChatRef,
            style: agentPlacement === 'chat' ? undefined : { display: 'none' },
          }),
        ) : null,
        terminalTarget === null ? null : createPortal(terminalDock, terminalTarget),
        agentTarget === null ? null : createPortal(agentDock, agentTarget),
      )
    }

    /**
     * The IDE page: a resizable tree column on the left and open documents on
     * the right. Rows open files into this panel, never into another plugin's
     * viewer, so the file area is always ours.
     */
    function IdePanel({ sessionId, remote, t, signal, insertChatRefs, restore, tabVisible = true }) {
      const zoom = useSettingsValue('zoom')
      const treeZoom = useSettingsValue('treeZoom')
      const contentZoom = useSettingsValue('contentZoom')
      const terminalContentZoom = useSettingsValue('terminalContentZoom')
      const agentContentZoom = useSettingsValue('agentContentZoom')
      const menuZoom = useSettingsValue('menuZoom')
      // Kept only as the one-time seed for projects saved before the switch
      // became per-tree; displays no longer read the global setting.
      const legacyShowHidden = useSettingsValue('showHidden')
      const iconTheme = useSettingsValue('iconTheme')
      const debugLogEnabled = useSettingsValue('debug')
      const dark = useDarkTheme()
      const editorColumnRef = useRef(null)
      const dockTerminalsOpen = useDockUiValue('terminalsOpen')
      const dockAgentLogOpen = useDockUiValue('agentLogOpen')
      const hasPrimaryChatDock = usePrimaryChatDockMounted(sessionId)
      const ideTerminalDockRef = useCallback((node) => setDockIdeTarget(sessionId, 'terminal', node), [sessionId])
      const ideAgentDockRef = useCallback((node) => setDockIdeTarget(sessionId, 'agent', node), [sessionId])
      const [sshAttach, setSshAttach] = useState(null)
      const [sshAttachSerial, setSshAttachSerial] = useState(0)
      const [sshRefreshSerial, setSshRefreshSerial] = useState(0)
      const [copyConfirm, setCopyConfirm] = useState(null)
      const [copyProgress, setCopyProgress] = useState(null)
      const copyStopRef = useRef(false)

      // The Session cwd names the project for the panel's own checks and
      // titles; SSH requests carry the Session id and the host resolves it.
      // Read it synchronously when the snapshot is ready so the first poll does
      // not run under an empty project and restart a moment later.
      const [workspacePath, setWorkspacePath] = useState(() => {
        const cwd = sessionsService?.list?.getSnapshot?.()?.byId?.[sessionId]?.cwd
        return typeof cwd === 'string' ? cwd : ''
      })

      const restoredEditor = useRef(null)
      if (restoredEditor.current === null) {
        const rawEditor = restore !== undefined && restore !== null && restore.editor !== undefined
          ? restore.editor
          : readStoreSlot(`bpnd-ide.editor.v1:${workspaceStorageKey(sessionId)}`)
        restoredEditor.current = normalizeEditorState(rawEditor)
      }
      const [docs, setDocs] = useState(() => restoredEditor.current.docs)
      const docsRef = useRef(docs)
      // Up to three vertical editor groups; each document belongs to one group
      // and each group remembers its own active tab.
      const [groups, setGroups] = useState(() => restoredEditor.current.groups)
      const groupsRef = useRef(groups)
      const [activeGroupId, setActiveGroupId] = useState(() => restoredEditor.current.activeGroupId)
      const activeGroupIdRef = useRef(activeGroupId)
      activeGroupIdRef.current = activeGroupId
      const [groupActive, setGroupActive] = useState(() => restoredEditor.current.groupActive)
      const groupActiveRef = useRef(groupActive)
      groupActiveRef.current = groupActive
      const groupSeq = useRef(restoredEditor.current.groups.reduce((max, group) => {
        const number = Number(String(group.id).replace(/^g/u, ''))
        return Number.isFinite(number) && number > max ? number : max
      }, 0))
      const docSeq = useRef(restoredEditor.current.docs.reduce((max, doc) => {
        const number = Number(String(doc.id).replace(/^d/u, ''))
        return Number.isFinite(number) && number > max ? number : max
      }, 0))
      // Dirty buffers are cached by workspace while a document remounts because
      // the layout tree or the visible DSH session changed.
      const docCacheRef = useRef(workspaceDocCache(sessionId))
      const editorPersistReady = useRef(false)
      useEffect(() => {
        const ids = new Set(docs.map((doc) => doc.id))
        for (const id of docCacheRef.current.keys()) {
          if (!ids.has(id)) docCacheRef.current.delete(id)
        }
      }, [docs])
      // A successful save refreshes the other open copies of the same path.
      const [savePulse, setSavePulse] = useState(null)
      const savePulseSeq = useRef(0)
      const notifySaved = useCallback((payload) => {
        savePulseSeq.current += 1
        setSavePulse({ ...payload, seq: savePulseSeq.current })
      }, [])
      const [layout, setLayout] = useState(() => restoredEditor.current.layout)
      const layoutRef = useRef(layout)
      layoutRef.current = layout
      // Open documents and the split layout survive a refresh and a DSH restart;
      // the files themselves are read back from disk (unsaved edits are not kept).
      useEffect(() => {
        const value = {
          docs: docs.map((doc) => ({ path: doc.path, group: doc.group })),
          groups: groups.map((group) => ({ id: group.id })),
          layout,
          groupActive,
          activeGroupId,
        }
        writeStoreSlot(`bpnd-ide.editor.v1:${workspaceStorageKey(sessionId)}`, value)
        if (!editorPersistReady.current) {
          editorPersistReady.current = true
          return undefined
        }
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { editor: value },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          // Switching DSH sessions must not drop the last state change.
          persist()
        }
      }, [docs, groups, layout, groupActive, activeGroupId, remote, sessionId])
      const [layoutResizing, setLayoutResizing] = useState(false)
      const [layoutDirection, setLayoutDirection] = useState('row')
      const layoutDrag = useRef(null)
      const splitCounts = countSplits(layout)
      const activeGroup = groups.find((group) => group.id === activeGroupId) ?? groups[0]
      const active = groupActive[activeGroup?.id] ?? ''
      const [treeWidth, setTreeWidth] = useState(readTreeWidth)
      const treeWidthRef = useRef(treeWidth)
      const [resizing, setResizing] = useState(false)
      const drag = useRef({ x: 0, width: treeWidth })
      const [refreshSerial, setRefreshSerial] = useState(0)
      const [attachSerial, setAttachSerial] = useState(0)
      const treeHiddenStorageKey = `bpnd-ide.treeHidden.v1:${workspaceStorageKey(sessionId)}`
      const restoredTreeHidden = useRef(null)
      if (restoredTreeHidden.current === null) {
        const rawTreeHidden = restore?.treeHidden !== undefined
          ? restore.treeHidden
          : readStoreSlot(treeHiddenStorageKey)
        restoredTreeHidden.current = normalizeTreeHidden(rawTreeHidden, legacyShowHidden)
      }
      const [treeHidden, setTreeHidden] = useState(() => restoredTreeHidden.current)
      const [sshTrees, setSshTrees] = useState([])
      const [sshTreesLoaded, setSshTreesLoaded] = useState(false)
      const localShowHidden = treeHidden.local === true
      const [menuOpen, setMenuOpen] = useState(false)
      const menuRef = useRef(null)
      const [treeMenu, setTreeMenu] = useState(null)
      const treeMenuRef = useRef(null)
      const [workspaceHeaderMenu, setWorkspaceHeaderMenu] = useState(null)
      const workspaceHeaderMenuRef = useRef(null)
      const [tabMenu, setTabMenu] = useState(null)
      const tabMenuRef = useRef(null)
      const [deleteDialog, setDeleteDialog] = useState(null)
      const [renaming, setRenaming] = useState(null)
      const [creating, setCreating] = useState(null)
      const [selected, setSelected] = useState(() => new Set())
      const [selectionAnchor, setSelectionAnchor] = useState('')
      const [selectionKind, setSelectionKind] = useState(null)
      const [copyNotice, setCopyNotice] = useState(null)
      const [clipboard, setClipboard] = useState(null)
      /** SSH clipboard: one session's paths, kept for paste in any session. */
      const [sshClipboard, setSshClipboard] = useState(null)
      const [pasteBusy, setPasteBusy] = useState(null)
      const [pasteDialog, setPasteDialog] = useState(null)
      const [closeDialog, setCloseDialog] = useState(null)
      const [referenceDialog, setReferenceDialog] = useState(null)
      const savers = useRef(new Map())
      const [watchFailed, setWatchFailed] = useState(false)
      const [expandRequest, setExpandRequest] = useState(null)
      const [revealRequest, setRevealRequest] = useState(null)
      const [hiddenReveal, setHiddenReveal] = useState(null)
      const [dropHint, setDropHint] = useState(false)
      const [gotoRequest, setGotoRequest] = useState(null)
      const gotoSeq = useRef(0)
      const chatDrag = useRef(null)
      const tabDragBlocked = useRef(false)
      const tabStrips = useRef(new Map())
      const insertChatRef = useRef(insertChatRefs)
      insertChatRef.current = insertChatRefs

      const setZoom = useCallback((next) => {
        const requested = typeof next === 'function' ? next(settingsValues.zoom) : next
        settingsSet('zoom', Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10)))
      }, [])

      const setTreeZoom = useCallback((next) => {
        const requested = typeof next === 'function' ? next(settingsValues.treeZoom) : next
        settingsSet('treeZoom', Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10)))
      }, [])

      const setContentZoom = useCallback((next) => {
        const requested = typeof next === 'function' ? next(settingsValues.contentZoom) : next
        settingsSet('contentZoom', Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10)))
      }, [])

      const setTerminalContentZoom = useCallback((next) => {
        const requested = typeof next === 'function' ? next(settingsValues.terminalContentZoom) : next
        settingsSet('terminalContentZoom', Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10)))
      }, [])

      const setAgentContentZoom = useCallback((next) => {
        const requested = typeof next === 'function' ? next(settingsValues.agentContentZoom) : next
        settingsSet('agentContentZoom', Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10)))
      }, [])

      const setMenuZoom = useCallback((next) => {
        const requested = typeof next === 'function' ? next(settingsValues.menuZoom) : next
        settingsSet('menuZoom', Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10)))
      }, [])

      /** The one reset: every zoom back to its 100%. */
      const resetZooms = useCallback(() => {
        for (const key of ['zoom', 'treeZoom', 'contentZoom', 'terminalContentZoom', 'agentContentZoom', 'menuZoom']) settingsSet(key, 1)
        setMenuOpen(false)
      }, [])

      const setLocalShowHidden = useCallback((next) => {
        setTreeHidden((current) => {
          const value = typeof next === 'function' ? next(current.local === true) : next === true
          return value === current.local ? current : { ...current, local: value }
        })
      }, [])

      const setSshShowHidden = useCallback((connectionId, endpoint, next) => {
        setTreeHidden((current) => {
          const previous = resolveSshShowHidden(current, connectionId, endpoint)
          const value = typeof next === 'function' ? next(previous) : next === true
          if (value === previous && current.sshSeeded) return current
          return {
            ...current,
            sshById: { ...current.sshById, [connectionId]: value },
            sshByEndpoint: endpoint === ''
              ? current.sshByEndpoint
              : { ...current.sshByEndpoint, [endpoint]: value },
            sshSeeded: true,
          }
        })
      }, [])

      const handleSshTreesChange = useCallback((payload) => {
        if (payload?.loaded === true) setSshTreesLoaded(true)
        const next = Array.isArray(payload?.trees)
          ? payload.trees.map((tree) => ({
            id: typeof tree?.id === 'string' ? tree.id : '',
            title: typeof tree?.title === 'string' && tree.title !== ''
              ? tree.title
              : (typeof tree?.id === 'string' ? tree.id : ''),
            endpoint: typeof tree?.endpoint === 'string' ? tree.endpoint : '',
          })).filter((tree) => tree.id !== '')
          : []
        setSshTrees((previous) => sameSshTreeList(previous, next) ? previous : next)
      }, [])

      // One-time migration for a project that has never stored per-tree
      // switches: seed the SSH trees attached at that moment with the old
      // global value, then mark the project seeded so later trees start off.
      useEffect(() => {
        if (!sshTreesLoaded || treeHidden.sshSeeded) return
        setTreeHidden((current) => {
          if (current.sshSeeded) return current
          const sshById = { ...current.sshById }
          const sshByEndpoint = { ...current.sshByEndpoint }
          for (const tree of sshTrees) {
            if (typeof sshById[tree.id] !== 'boolean') sshById[tree.id] = legacyShowHidden === true
            if (tree.endpoint !== '' && typeof sshByEndpoint[tree.endpoint] !== 'boolean') {
              sshByEndpoint[tree.endpoint] = sshById[tree.id] === true
            }
          }
          return { ...current, sshById, sshByEndpoint, sshSeeded: true }
        })
      }, [sshTreesLoaded, sshTrees, treeHidden.sshSeeded, legacyShowHidden])

      // Hidden switches follow the project: the local mirror is instant, the
      // Host copy survives a port/origin change and a DSH restart.
      useEffect(() => {
        writeStoreSlot(treeHiddenStorageKey, treeHidden)
        let saved = false
        const persist = () => {
          if (saved) return
          saved = true
          void runFileAction(remote, sessionId, {
            action: 'ui-state',
            op: 'patch',
            patch: { treeHidden },
          }, 10000).catch(() => {})
        }
        const timer = setTimeout(persist, 300)
        return () => {
          clearTimeout(timer)
          persist()
        }
      }, [treeHidden, treeHiddenStorageKey, remote, sessionId])

      /**
       * Open the attach dialog: connected sessions not yet attached to this
       * workspace are offered. A session used by other workspaces stays usable.
       */
      const openSshAttach = useCallback(async () => {
        setMenuOpen(false)
        setSshAttach({ loading: true, sessions: [], error: '', attached: false })
        if (typeof sessionId !== 'string' || sessionId === '') {
          setSshAttach({ loading: false, sessions: [], error: 'sshAttachFailed', attached: false })
          return
        }
        const result = await sshBridge('list', undefined, sessionId)
        if (!result?.ok) {
          setSshAttach({ loading: false, sessions: [], error: 'sshAttachFailed', attached: false })
          return
        }
        const active = Array.isArray(result.connections)
          ? result.connections.filter((item) => item.state === 'connected')
          : []
        const sessions = active.filter((item) => item.attachedHere !== true)
        setSshAttach({
          loading: false,
          sessions,
          error: '',
          attached: sessions.length !== active.length,
        })
      }, [sessionId, t])

      /** Persist the chosen session in the workspace binding. */
      const attachSshSession = useCallback(async (connection) => {
        if (connection.attachedHere === true) return
        const result = await runFileAction(remote, sessionId, {
          action: 'ssh-binding',
          op: 'set',
          connectionId: connection.id,
          root: '',
        }, 10000)
        if (!result?.ok) {
          setSshAttach((current) => current === null ? current : { ...current, error: 'sshAttachFailed' })
          return
        }
        setSshAttach(null)
        setSshAttachSerial((value) => value + 1)
      }, [remote, sessionId])

      const updateSelection = useCallback((paths, anchor) => {
        setSelected(new Set(paths))
        if (anchor !== undefined) setSelectionAnchor(anchor)
      }, [])

      const renameSelection = useCallback((oldPath, newPath) => {
        setSelected((current) => {
          const next = new Set()
          for (const item of current) {
            if (item === oldPath) next.add(newPath)
            else if (item.startsWith(`${oldPath}/`)) next.add(`${newPath}${item.slice(oldPath.length)}`)
            else next.add(item)
          }
          return next
        })
        setSelectionAnchor((current) => current === oldPath
          ? newPath
          : (current.startsWith(`${oldPath}/`) ? `${newPath}${current.slice(oldPath.length)}` : current))
      }, [])

      useEffect(() => { docsRef.current = docs }, [docs])
      useEffect(() => { groupsRef.current = groups }, [groups])
      useEffect(() => { treeWidthRef.current = treeWidth }, [treeWidth])

      const startReferenceDrag = useCallback((items) => {
        chatDrag.current = items
      }, [])

      /** Insert one drop as native composer reference chips and report the result. */
      const insertReferences = useCallback((items) => {
        const insert = insertChatRef.current
        const references = items.map(referenceOf)
        const result = typeof insert === 'function' ? insert(sessionId, references) : false
        Promise.resolve(result).then((ok) => {
          setCopyNotice(ok === true
            ? { text: 'addedToChat', error: false }
            : { text: 'chatUnavailable', error: true })
        }).catch(() => {
          setCopyNotice({ text: 'chatUnavailable', error: true })
        })
      }, [sessionId, t])

      /** Save the dirty tab behind a dragged reference, then insert it. */
      const saveReferenceAndAdd = useCallback(async () => {
        const dialog = referenceDialog
        if (dialog === null || dialog.busy) return
        setReferenceDialog({ ...dialog, busy: true })
        const item = dialog.items.find((entry) => {
          if (entry.docId === undefined) return false
          const doc = docsRef.current.find((candidate) => candidate.id === entry.docId)
          return doc !== undefined && doc.dirty === true
        })
        const saver = item?.docId === undefined ? undefined : savers.current.get(item.docId)
        if (typeof saver !== 'function') {
          setReferenceDialog(null)
          insertReferences(dialog.items)
          return
        }
        let saved = false
        try {
          saved = await saver()
        } catch {
          saved = false
        }
        if (!saved) {
          setReferenceDialog(null)
          return
        }
        setReferenceDialog(null)
        insertReferences(dialog.items)
      }, [referenceDialog, insertReferences])

      useEffect(() => {
        if (referenceDialog === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !referenceDialog.busy) setReferenceDialog(null)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [referenceDialog])

      // Dragging tree rows outside the panel drops chat references. The capture
      // listeners run before the composer, so the drop is ours, not a native
      // text drop; a drop inside the panel stays the tree's move/copy gesture.
      useEffect(() => {
        const insidePanel = (target) => target instanceof Element && target.closest('[data-bpnd-ide="panel"]') !== null
        const insideTree = (target) => target instanceof Element && target.closest('.bpnd-tree') !== null
        const finish = () => {
          chatDrag.current = null
          setDropHint(false)
        }
        const onDragOver = (event) => {
          if (chatDrag.current === null) return
          if (insideTree(event.target)) {
            setDropHint(false)
            return
          }
          if (insidePanel(event.target)) {
            // A tree row dropped on the editor or splitter does nothing; it must
            // not paste the reference text into the code either.
            event.preventDefault()
            event.stopPropagation()
            setDropHint(false)
            return
          }
          // Without the composer bridge, leave the native text drop to the
          // composer: the drag already carries the reference tokens as text.
          if (!composerActions.has(sessionId)) return
          event.preventDefault()
          event.stopPropagation()
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy'
          setDropHint(true)
        }
        const onDrop = (event) => {
          const items = chatDrag.current
          if (items === null) return
          if (insideTree(event.target)) return
          if (insidePanel(event.target)) {
            event.preventDefault()
            event.stopPropagation()
            finish()
            return
          }
          if (!composerActions.has(sessionId)) return
          event.preventDefault()
          event.stopPropagation()
          finish()
          // A tab with unsaved edits must not silently point at the disk
          // version: ask before inserting the reference.
          const dirty = items.find((item) => {
            if (item.docId === undefined) return false
            const doc = docsRef.current.find((entry) => entry.id === item.docId)
            return doc !== undefined && doc.dirty === true
          })
          if (dirty !== undefined) {
            setReferenceDialog({
              items,
              label: nameOf(dirty.path),
              title: dirty.path,
              busy: false,
            })
            return
          }
          insertReferences(items)
        }
        window.addEventListener('dragover', onDragOver, true)
        window.addEventListener('drop', onDrop, true)
        window.addEventListener('dragend', finish, true)
        return () => {
          window.removeEventListener('dragover', onDragOver, true)
          window.removeEventListener('drop', onDrop, true)
          window.removeEventListener('dragend', finish, true)
        }
      }, [sessionId, t, insertReferences])

      // The header menu: close on an outside press or Escape.
      useEffect(() => {
        if (!menuOpen) return undefined
        const onDown = (event) => {
          if (menuRef.current !== null && !menuRef.current.contains(event.target)) setMenuOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setMenuOpen(false)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [menuOpen])

      // The tree's empty-space menu: close on an outside press or Escape.
      useEffect(() => {
        if (treeMenu === null) return undefined
        const onDown = (event) => {
          if (treeMenuRef.current !== null && !treeMenuRef.current.contains(event.target)) setTreeMenu(null)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setTreeMenu(null)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [treeMenu])
      useLayoutEffect(() => {
        if (treeMenu === null) return
        const node = treeMenuRef.current
        if (node === null) return
        const next = clampPopupToPanel(node, treeMenu.x, treeMenu.y)
        if (next.x !== treeMenu.x || next.y !== treeMenu.y) {
          setTreeMenu((current) => current === null ? current : { ...current, ...next })
        }
      }, [treeMenu, zoom, menuZoom])

      // Right-click menu of the local workspace title: hidden entries only.
      useEffect(() => {
        if (workspaceHeaderMenu === null) return undefined
        const onDown = (event) => {
          if (workspaceHeaderMenuRef.current !== null && !workspaceHeaderMenuRef.current.contains(event.target)) {
            setWorkspaceHeaderMenu(null)
          }
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setWorkspaceHeaderMenu(null)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [workspaceHeaderMenu])
      useLayoutEffect(() => {
        if (workspaceHeaderMenu === null) return
        const node = workspaceHeaderMenuRef.current
        if (node === null) return
        const next = clampPopupToPanel(node, workspaceHeaderMenu.x, workspaceHeaderMenu.y)
        if (next.x !== workspaceHeaderMenu.x || next.y !== workspaceHeaderMenu.y) {
          setWorkspaceHeaderMenu((current) => current === null ? current : { ...current, ...next })
        }
      }, [workspaceHeaderMenu, zoom, menuZoom])

      // A tab/body menu for every document: binary, image, PDF or an unreadable
      // file has no editor menu, but still needs a way to close its tab.
      useEffect(() => {
        if (tabMenu === null) return undefined
        const onDown = (event) => {
          if (event.target instanceof Element && event.target.closest('.bpnd-tab-menu') !== null) return
          setTabMenu(null)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setTabMenu(null)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [tabMenu])
      useLayoutEffect(() => {
        if (tabMenu === null) return
        const node = tabMenuRef.current
        if (node === null) return
        const next = clampPopupToPanel(node, tabMenu.x, tabMenu.y)
        if (next.x !== tabMenu.x || next.y !== tabMenu.y) {
          setTabMenu((current) => current === null ? current : { ...current, ...next })
        }
      }, [tabMenu, zoom, menuZoom])

      // One drag gesture from the splitter, clamped; persisted on release.
      useEffect(() => {
        if (!resizing) return undefined
        const move = (event) => {
          const next = Math.min(TREE_MAX, Math.max(TREE_MIN, drag.current.width + event.clientX - drag.current.x))
          setTreeWidth(next)
        }
        const stop = () => {
          setResizing(false)
          try { localStorage.setItem(TREE_WIDTH_KEY, String(Math.round(treeWidthRef.current))) } catch { /* ignore quota */ }
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', stop)
        window.addEventListener('blur', stop)
        return () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', stop)
          window.removeEventListener('blur', stop)
        }
      }, [resizing])

      const open = useCallback((path) => {
        const prev = docsRef.current
        const existing = prev.find((doc) => doc.path === path && doc.group === activeGroupIdRef.current)
          ?? prev.find((doc) => doc.path === path)
        if (existing !== undefined) {
          setActiveGroupId(existing.group)
          setGroupActive((current) => current[existing.group] === path
            ? current
            : { ...current, [existing.group]: path })
          return
        }
        const groupId = activeGroupIdRef.current
        docSeq.current += 1
        // `id` follows the tab through renames and makes split copies unique.
        const next = [...prev, { id: `d${docSeq.current}`, path, dirty: false, group: groupId }]
        docsRef.current = next
        setDocs(next)
        setActiveGroupId(groupId)
        setGroupActive((current) => ({ ...current, [groupId]: path }))
      }, [])

      /**
       * Open a path in one exact group, even when the same file is already open
       * in another column. The "open instead of active" choice must land in the
       * active column; reusing `open()` there would jump back to the other one.
       */
      const openInGroup = useCallback((path, groupId) => {
        const prev = docsRef.current
        const existing = prev.find((doc) => doc.path === path && doc.group === groupId)
        if (existing !== undefined) {
          setActiveGroupId(groupId)
          setGroupActive((current) => current[groupId] === path
            ? current
            : { ...current, [groupId]: path })
          return
        }
        docSeq.current += 1
        const next = [...prev, { id: `d${docSeq.current}`, path, dirty: false, group: groupId }]
        docsRef.current = next
        setDocs(next)
        setActiveGroupId(groupId)
        setGroupActive((current) => ({ ...current, [groupId]: path }))
      }, [])

      const revealDoc = useCallback((path, groupId) => {
        const target = groupId !== undefined
          ? { group: groupId }
          : (docsRef.current.find((doc) => doc.path === path && doc.group === activeGroupIdRef.current)
            ?? docsRef.current.find((doc) => doc.path === path))
        if (target !== undefined) {
          setActiveGroupId(target.group)
          setGroupActive((current) => current[target.group] === path
            ? current
            : { ...current, [target.group]: path })
        }
        if (path === '' || path.startsWith('../') || path.startsWith('/') || /^[a-zA-Z]:[\\/]/u.test(path)) {
          setHiddenReveal(null)
          return
        }
        const hidden = hiddenPathKind(path, localShowHidden)
        if (hidden === 'filtered') {
          setHiddenReveal(path)
          return
        }
        if (hidden === 'never') {
          setHiddenReveal(null)
          return
        }
        setHiddenReveal(null)
        setRevealRequest({ path, serial: Date.now() })
      }, [localShowHidden])

      // Enabling hidden files turns a pending reveal into a real tree reveal.
      useEffect(() => {
        if (hiddenReveal === null || !localShowHidden) return
        setRevealRequest({ path: hiddenReveal, serial: Date.now() })
        setHiddenReveal(null)
      }, [hiddenReveal, localShowHidden])

      /** Open or activate a linked document without creating another split. */
      const handleLinkedTarget = useCallback((target) => {
        const groupId = activeGroupIdRef.current
        // Reuse any open copy: the active group's copy first, then the first
        // existing one. Only a file that is not open anywhere is added as a tab.
        const existing = docsRef.current.find((doc) => doc.path === target.path && doc.group === groupId)
          ?? docsRef.current.find((doc) => doc.path === target.path)
        if (existing !== undefined) {
          revealDoc(target.path, existing.group)
        } else {
          openInGroup(target.path, groupId)
          revealDoc(target.path, groupId)
        }
        gotoSeq.current += 1
        setGotoRequest({ ...target, seq: gotoSeq.current })
      }, [openInGroup, revealDoc])

      // The page subscribes once and drains links that arrived before it mounted.
      useEffect(() => {
        const unsubscribe = subscribeLinkTargets(sessionId, handleLinkedTarget)
        for (const target of takePendingLinkTargets(sessionId)) handleLinkedTarget(target)
        return unsubscribe
      }, [sessionId, handleLinkedTarget])

      // The header shows the workspace root and the tree label its folder name.
      // The sessions service carries the Session cwd; `workspaceFiles.stat`
      // cannot help here because it only reports regular files, not the root.
      useEffect(() => {
        const snapshot = sessionsService?.list?.getSnapshot?.()
        const cwd = snapshot?.byId?.[sessionId]?.cwd
        setWorkspacePath(typeof cwd === 'string' ? cwd : '')
      }, [sessionId])

      /** Dirty flag for the tab marker and the close confirmation. */
      const setDocDirty = useCallback((docId, dirty) => {
        const prev = docsRef.current
        let changed = false
        const next = prev.map((doc) => {
          if (doc.id !== docId || doc.dirty === dirty) return doc
          changed = true
          return { ...doc, dirty }
        })
        if (!changed) return
        docsRef.current = next
        setDocs(next)
      }, [])

      /** Save hooks by tab path, so the close dialog can flush a buffer. */
      const registerSaver = useCallback((path, save) => {
        if (typeof save === 'function') savers.current.set(path, save)
        else savers.current.delete(path)
      }, [])

      const removeDoc = useCallback((docId) => {
        const prev = docsRef.current
        const index = prev.findIndex((doc) => doc.id === docId)
        if (index < 0) return
        const doc = prev[index]
        const next = prev.filter((entry) => entry.id !== docId)
        docsRef.current = next
        setDocs(next)
        const current = groupActiveRef.current
        if (current[doc.group] === doc.path) {
          const groupIndex = prev.filter((entry) => entry.group === doc.group).findIndex((entry) => entry.id === docId)
          const remaining = next.filter((entry) => entry.group === doc.group)
          const nextPath = remaining[Math.min(groupIndex, remaining.length - 1)]?.path ?? ''
          const nextActive = { ...current, [doc.group]: nextPath }
          groupActiveRef.current = nextActive
          setGroupActive(nextActive)
        }
      }, [])

      const close = useCallback((docId) => {
        const doc = docsRef.current.find((entry) => entry.id === docId)
        if (doc === undefined) return
        if (doc.dirty === true) {
          setCloseDialog({ id: docId, path: doc.path, busy: false, error: '' })
          return
        }
        removeDoc(docId)
      }, [removeDoc])

      const closeDiscard = useCallback(() => {
        const dialog = closeDialog
        if (dialog === null || dialog.busy) return
        setCloseDialog(null)
        removeDoc(dialog.id)
      }, [closeDialog, removeDoc])

      const closeSave = useCallback(async () => {
        const dialog = closeDialog
        if (dialog === null || dialog.busy) return
        const saver = savers.current.get(dialog.id)
        if (typeof saver !== 'function') {
      setCloseDialog({ ...dialog, busy: false, error: 'fileActionsUnavailable' })
          return
        }
        setCloseDialog({ ...dialog, busy: true, error: '' })
        const saved = await saver()
        if (!saved) {
          // The document body shows its own save error or conflict dialog.
          setCloseDialog(null)
          return
        }
        setCloseDialog(null)
        removeDoc(dialog.id)
      }, [closeDialog, removeDoc, t])

      /** Drop document tabs for a deleted file, or for everything under a deleted folder. */
      const forgetDocs = useCallback((path) => {
        const prev = docsRef.current
        const next = prev.filter((doc) => !pathIsUnder(doc.path, path))
        if (next.length === prev.length) return
        docsRef.current = next
        setDocs(next)
        const nextActive = { ...groupActiveRef.current }
        let changed = false
        for (const group of groupsRef.current) {
          const currentPath = nextActive[group.id]
          if (currentPath === undefined) continue
          if (next.some((doc) => doc.group === group.id && doc.path === currentPath)) continue
          const remaining = next.filter((doc) => doc.group === group.id)
          nextActive[group.id] = remaining.at(-1)?.path ?? ''
          changed = true
        }
        if (changed) {
          groupActiveRef.current = nextActive
          setGroupActive(nextActive)
        }
      }, [])

      /** Open tabs that a delete of these paths (file or folder) would close. */
      const openDocsUnder = useCallback((paths) => {
        const values = []
        for (const doc of docsRef.current) {
          if (paths.some((path) => pathIsUnder(doc.path, path))) {
            values.push({ path: doc.path, dirty: doc.dirty === true })
          }
        }
        return values
      }, [])

      /** Follow a rename in every open document tab and in the active tabs. */
      const renameDocs = useCallback((oldPath, newPath) => {
        const prev = docsRef.current
        let changed = false
        const next = prev.map((doc) => {
          if (doc.path === oldPath) {
            changed = true
            return { ...doc, path: newPath }
          }
          if (doc.path.startsWith(`${oldPath}/`) || doc.path.startsWith(`${oldPath}\\`)) {
            changed = true
            return { ...doc, path: `${newPath}${doc.path.slice(oldPath.length)}` }
          }
          return doc
        })
        if (!changed) return
        docsRef.current = next
        setDocs(next)
        const previousActive = groupActiveRef.current
        const nextActive = { ...previousActive }
        let activeChanged = false
        for (const [groupId, path] of Object.entries(previousActive)) {
          if (path === oldPath) {
            nextActive[groupId] = newPath
            activeChanged = true
          } else if (path.startsWith(`${oldPath}/`) || path.startsWith(`${oldPath}\\`)) {
            nextActive[groupId] = `${newPath}${path.slice(oldPath.length)}`
            activeChanged = true
          }
        }
        if (activeChanged) {
          groupActiveRef.current = nextActive
          setGroupActive(nextActive)
        }
      }, [])

      const startResize = useCallback((event) => {
        event.preventDefault()
        drag.current = { x: event.clientX, width: treeWidth }
        setResizing(true)
      }, [treeWidth])



      /** Duplicate the active document of `groupId` into a new leaf: right or down. */
      const splitGroup = useCallback((groupId, direction) => {
        const counts = countSplits(layoutRef.current)
        if (direction === 'row' ? counts.vertical >= 3 : counts.horizontal >= 3) return
        const prev = groupsRef.current
        const path = groupActiveRef.current[groupId]
        if (path === undefined || path === '') return
        const index = prev.findIndex((group) => group.id === groupId)
        if (index < 0) return
        groupSeq.current += 1
        const id = `g${groupSeq.current}`
        const nextLayout = splitLayout(layoutRef.current, groupId, id, direction)
        if (nextLayout === null) return
        const nextGroups = [...prev]
        nextGroups.splice(index + 1, 0, { id })
        docSeq.current += 1
        const copy = { id: `d${docSeq.current}`, path, dirty: false, group: id }
        const nextDocs = [...docsRef.current, copy]
        const nextActive = { ...groupActiveRef.current, [id]: path }
        groupsRef.current = nextGroups
        docsRef.current = nextDocs
        groupActiveRef.current = nextActive
        layoutRef.current = nextLayout
        setGroups(nextGroups)
        setDocs(nextDocs)
        setGroupActive(nextActive)
        setLayout(nextLayout)
        setActiveGroupId(id)
      }, [])

      /** Close a group and its (clean) documents; dirty tabs block it. */
      const closeGroup = useCallback((groupId) => {
        const prev = groupsRef.current
        if (prev.length <= 1) return
        const index = prev.findIndex((group) => group.id === groupId)
        if (index < 0) return
        const groupDocs = docsRef.current.filter((doc) => doc.group === groupId)
        if (groupDocs.some((doc) => doc.dirty === true)) {
        setCopyNotice({ text: 'closeGroupDirty', error: true })
          return
        }
        const nextLayout = removeGroupFromLayout(layoutRef.current, groupId)
        if (nextLayout === null) return
        const nextGroups = prev.filter((group) => group.id !== groupId)
        const nextDocs = docsRef.current.filter((doc) => doc.group !== groupId)
        groupsRef.current = nextGroups
        docsRef.current = nextDocs
        layoutRef.current = nextLayout
        setGroups(nextGroups)
        setDocs(nextDocs)
        setLayout(nextLayout)
        const nextActive = { ...groupActiveRef.current }
        delete nextActive[groupId]
        groupActiveRef.current = nextActive
        setGroupActive(nextActive)
        if (activeGroupIdRef.current === groupId) {
          const fallback = nextGroups[Math.min(index, nextGroups.length - 1)] ?? nextGroups[0]
          setActiveGroupId(fallback.id)
        }
      }, [t])

      // A split area without tabs has nothing to show: collapse it as soon as
      // its last document goes away. The single remaining area is kept.
      useEffect(() => {
        if (groups.length <= 1) return
        const empty = groups.filter((group) => docs.every((doc) => doc.group !== group.id))
        for (const group of empty) closeGroup(group.id)
      }, [docs, groups, closeGroup])

      const startLayoutResize = useCallback((event, path, index, direction) => {
        event.preventDefault()
        const container = event.currentTarget.parentElement
        if (container === null) return
        const node = nodeAtPath(layoutRef.current, path)
        if (node === undefined || node.type !== 'split') return
        const size = direction === 'row' ? container.clientWidth : container.clientHeight
        if (size <= 1) return
        layoutDrag.current = {
          path: [...path],
          index,
          direction,
          startSizes: [...node.sizes],
          startPos: direction === 'row' ? event.clientX : event.clientY,
          size,
        }
        setLayoutDirection(direction)
        setLayoutResizing(true)
      }, [])

      // One splitter gesture inside the layout tree.
      useEffect(() => {
        if (!layoutResizing) return undefined
        const move = (event) => {
          const state = layoutDrag.current
          if (state === null) return
          const total = state.startSizes.reduce((sum, value) => sum + value, 0)
          const pair = state.startSizes[state.index] + state.startSizes[state.index + 1]
          const minimum = Math.min(pair / 2, Math.max(0.1, (110 / state.size) * total))
          const delta = (((state.direction === 'row' ? event.clientX : event.clientY) - state.startPos) / state.size) * total
          const left = Math.min(pair - minimum, Math.max(minimum, state.startSizes[state.index] + delta))
          const next = [...state.startSizes]
          next[state.index] = left
          next[state.index + 1] = pair - left
          setLayout(updateNodeSizes(layoutRef.current, state.path, next))
        }
        const stop = () => {
          setLayoutResizing(false)
          layoutDrag.current = null
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', stop)
        window.addEventListener('blur', stop)
        return () => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', stop)
          window.removeEventListener('blur', stop)
        }
      }, [layoutResizing])



      // Right-click target: a folder row creates inside it; empty space creates
      // in the workspace root.
      const lookupFullPath = useCallback(async (path) => {
        const result = await runFileAction(remote, sessionId, { action: 'path', path }, 10000)
        if (!result.ok) return null
        return typeof result.text === 'string' && result.text !== '' ? result.text : null
      }, [remote, sessionId])

      const showTreeMenu = useCallback((event, target) => {
        event.preventDefault()
        setTreeMenu({ x: event.clientX, y: event.clientY, target })
      }, [])

      const openTreeMenu = useCallback((event) => {
        const target = event.target
        if (target instanceof Element && target.closest('.bpnd-row, button, input') !== null) return
        if (target instanceof Element && target.closest('.bpnd-toolbar') !== null) {
          event.preventDefault()
          event.stopPropagation()
          setTreeMenu(null)
          setWorkspaceHeaderMenu({ x: event.clientX, y: event.clientY })
          return
        }
        showTreeMenu(event, null)
      }, [showTreeMenu])

      const startCreate = useCallback((kind, dir) => {
        setRenaming(null)
        setCreating({ kind, dir, busy: false, error: '' })
        if (dir !== '') setExpandRequest({ path: dir, serial: Date.now() })
      }, [])

      /** Destination for the header create buttons: the selected folder or the selected file's parent. */
      const createDirFromSelection = useCallback(() => {
        if (selectionAnchor === '') return ''
        if (selectionKind === 'folder') return selectionAnchor
        if (selectionKind === 'file') return parentOf(selectionAnchor)
        return ''
      }, [selectionAnchor, selectionKind])

      const startCreateInSelection = useCallback((kind) => {
        startCreate(kind, createDirFromSelection())
      }, [startCreate, createDirFromSelection])

      const closeDeleteDialog = useCallback(() => {
        setDeleteDialog((dialog) => dialog === null || dialog.busy ? dialog : null)
      }, [])

      const commitCreateInline = async (name) => {
        const current = creating
        if (current === null || current.busy) return
        const nextName = name.trim()
        if (nextName === '') {
      setCreating({ ...current, error: 'invalidName' })
          return
        }
        try {
          setCreating({ ...current, busy: true, error: '' })
          const result = await runFileAction(
            remote,
            sessionId,
            { kind: current.kind, name: nextName, dir: current.dir },
            10000,
          )
          if (!result.ok) {
        setCreating({ ...current, busy: false, error: createErrorKey(result.code) })
            return
          }
          setCreating(null)
          if (current.kind === 'file') open(current.dir === '' ? nextName : `${current.dir}/${nextName}`)
        } catch (error) {
          console.error('[bpnd-ide] create failed:', error)
          setCreating((value) => value === null
            ? value
        : { ...value, busy: false, error: String(error?.message ?? error) || 'createError' })
        }
      }

      const runDelete = async (path) => {
        try {
          const result = await runFileAction(remote, sessionId, { action: 'delete', path }, 60000)
          return result.ok ? { ok: true } : { ok: false, code: result.code ?? 'failed' }
        } catch (error) {
          console.error('[bpnd-ide] delete failed:', error)
          return { ok: false, code: String(error?.message ?? error) || 'failed' }
        }
      }

      const submitDelete = async () => {
        const dialog = deleteDialog
        if (dialog === null || dialog.busy) return
        const targets = dialog.targets
        setDeleteDialog({ ...dialog, busy: true, error: '' })
        for (let index = 0; index < targets.length; index += 1) {
          const target = targets[index]
          const result = await runDelete(target.path)
          if (!result.ok) {
        setDeleteDialog({ ...dialog, targets: targets.slice(index), busy: false, error: deleteErrorKey(result.code) })
            return
          }
          forgetDocs(target.path)
          setSelected((current) => new Set([...current].filter((item) => item !== target.path && !item.startsWith(`${target.path}/`))))
          setSelectionAnchor((current) => current === target.path || current.startsWith(`${target.path}/`) ? '' : current)
        }
        setDeleteDialog(null)
        setCopyNotice({ text: 'deleted', error: false })
      }

      const commitRename = async (name) => {
        const current = renaming
        if (current === null || current.busy) return
        const nextName = name.trim()
        if (nextName === '') {
      setRenaming({ ...current, busy: false, error: 'invalidName' })
          return
        }
        try {
          setRenaming({ ...current, busy: true, error: '' })
          const result = await runFileAction(
            remote,
            sessionId,
            { action: 'rename', path: current.path, name: nextName },
            10000,
          )
          if (!result.ok) {
        setRenaming({ ...current, busy: false, error: renameErrorKey(result.code) })
            return
          }
          setRenaming(null)
          const slash = current.path.lastIndexOf('/')
          const dir = slash < 0 ? '' : current.path.slice(0, slash)
          const newPath = dir === '' ? nextName : `${dir}/${nextName}`
          renameDocs(current.path, newPath)
          renameSelection(current.path, newPath)
        } catch (error) {
          console.error('[bpnd-ide] rename failed:', error)
          setRenaming({
            ...current,
            busy: false,
            error: String(error?.message ?? error) || 'renameError',
          })
        }
      }

      const runPaste = async (request) => {
        try {
        setPasteBusy(request.mode === 'cut' ? 'moving' : 'copying')
          const result = await runFileAction(
            remote,
            sessionId,
            { action: 'paste', copySuffix: t('copySuffix'), ...request },
            120000,
          )
          if (!result.ok) return { ok: false, code: result.code ?? 'failed' }
          return { ok: true, text: result.text }
        } catch (error) {
          console.error('[bpnd-ide] paste failed:', error)
          return { ok: false, code: String(error?.message ?? error) || 'failed' }
        } finally {
          setPasteBusy(null)
        }
      }

      const finishItem = (item, resultPath, replaced) => {
        if (replaced) forgetDocs(resultPath)
        if (item.mode === 'cut') {
          renameDocs(item.path, resultPath)
        setCopyNotice({ text: 'moved', error: false })
        } else {
        setCopyNotice({ text: 'copied', error: false })
        }
        if (item.dir !== '') setExpandRequest({ path: item.dir, serial: Date.now() })
      }

      const processQueue = async (mode, items, dir, fromClipboard, policy) => {
        const queue = [...items]
        while (queue.length > 0) {
          const item = queue.shift()
          if (mode === 'cut' && parentOf(item.path) === dir) continue
          const result = await runPaste({ mode, path: item.path, dir, ...(policy !== undefined ? { onExists: policy } : {}) })
          if (!result.ok) {
            console.warn('[bpnd-ide] paste failed:', result)
            const code = String(result.code ?? '').toLowerCase()
            if (code === 'exists' || code.includes('exists')) {
              const destPath = dir === '' ? item.name : `${dir}/${item.name}`
              setPasteDialog({
                mode,
                path: item.path,
                dir,
                name: item.name,
                destPath,
                canReplace: destPath !== item.path && !item.path.startsWith(`${destPath}/`),
                queue,
                fromClipboard,
                applyAll: false,
                busy: false,
                error: '',
              })
              return
            }
        setCopyNotice({ text: pasteErrorKey(result.code), error: true })
            return
          }
          finishItem({ mode, path: item.path, dir, name: item.name }, result.text, false)
        }
        if (mode === 'cut') {
          if (fromClipboard) setClipboard(null)
          setSelected(new Set())
          setSelectionAnchor('')
        }
      }

      const copyTo = (paths, dir) => {
        void processQueue('copy', paths.map((path) => ({ path, name: path.split('/').at(-1) ?? '' })), dir, false)
      }

      const moveEntry = (paths, dir) => {
        void processQueue('cut', paths.map((path) => ({ path, name: path.split('/').at(-1) ?? '' })), dir, false)
      }

      const copyErrorKey = (code) => {
        switch (code) {
          case 'read-only': return 'readOnly'
          case 'not-found': return 'notFound'
          case 'not-connected': return 'sshIdle'
          case 'too-many-items':
          case 'too-large': return 'copyFailed'
          default: return 'copyFailed'
        }
      }

      const startCopyConfirmed = async () => {
        const confirm = copyConfirm
        if (confirm === null) return
        setCopyConfirm(null)
        copyStopRef.current = false
        const groups = confirm.groups
        const total = groups.reduce((sum, group) => sum + group.scan.items.length, 0)
        let done = 0
        let skipped = 0
        const errors = []
        setCopyProgress({ phase: 'running', done, total, current: '', errors, skipped })
        for (const group of groups) {
          for (const item of group.scan.items) {
            if (copyStopRef.current) break
            const label = item.rel === '' ? group.scan.name : `${group.scan.name}/${item.rel}`
            setCopyProgress((prev) => prev === null ? prev : { ...prev, current: label })
            const result = await runFileAction(remote, sessionId, {
              action: 'copy-item',
              source: group.source,
              target: confirm.target,
              rel: item.rel,
              kind: item.kind,
              replaceAll: confirm.replaceAll,
            }, 120000)
            if (!result?.ok) {
              errors.push({ rel: label, code: result?.code ?? 'copy-failed' })
            } else {
              let value
              try {
                value = JSON.parse(result.text)
              } catch {
                value = undefined
              }
              if (value?.status === 'skipped') skipped += 1
              if (value?.status === 'error') errors.push({ rel: label, code: value.code ?? 'copy-failed' })
            }
            done += 1
            setCopyProgress((prev) => prev === null ? prev : { ...prev, done, errors: [...errors], skipped })
          }
          if (copyStopRef.current) break
        }
        // A cut moves the sources only when every item arrived: on a conflict
        // or a stop the sources stay untouched, so nothing is lost.
        if (confirm.cut !== null && confirm.cut !== undefined
          && !copyStopRef.current && errors.length === 0 && skipped === 0) {
          for (const item of confirm.cut.items) {
            const result = await sshBridge('fs', { id: confirm.cut.connectionId, sub: 'delete', path: item.path }, sessionId)
            if (!result?.ok) {
              errors.push({ rel: item.path, code: result?.code ?? 'move-failed' })
            } else if (typeof forgetDocs === 'function') {
              forgetDocs(sshPathOf(confirm.cut.connectionId, item.path))
            }
          }
        }
        setCopyProgress({
          phase: copyStopRef.current ? 'stopped' : 'done',
          done,
          total,
          errors,
          skipped,
        })
        setRefreshSerial((value) => value + 1)
        setSshRefreshSerial((value) => value + 1)
      }

      /** Remove an empty terminal area; the last remaining area is kept. */

      const startCrossCopy = async (payload, target) => {
        if (payload === null || typeof payload !== 'object') return
        const chosen = Array.isArray(payload.items) && payload.items.length > 0
          ? payload.items
          : [{ path: payload.path, itemKind: payload.itemKind }]
        const sources = chosen.map((item) => (payload.kind === 'local'
          ? { kind: 'local', path: item.path }
          : { kind: 'ssh', connectionId: payload.connectionId, path: item.path }))
        setCopyProgress({ phase: 'scanning', done: 0, total: 0, errors: [], skipped: 0 })
        const groups = []
        for (const source of sources) {
          const result = await runFileAction(remote, sessionId, {
            action: 'copy-scan',
            source,
            target,
          }, 120000)
          if (!result?.ok) {
            const code = result?.code === undefined ? '' : ` (${result.code})`
            setCopyProgress({ phase: 'error', message: { key: copyErrorKey(result?.code), suffix: code }, errors: [], done: 0, total: 0, skipped: 0 })
            return
          }
          let scan
          try {
            scan = JSON.parse(result.text)
          } catch {
            setCopyProgress({ phase: 'error', message: 'copyFailed', errors: [], done: 0, total: 0, skipped: 0 })
            return
          }
          if (Array.isArray(scan.items) && scan.items.length > 0) groups.push({ source, scan })
        }
        if (groups.length === 0) {
          setCopyProgress({ phase: 'done', message: 'copyNoItems', done: 0, total: 0, errors: [], skipped: 0 })
          return
        }
        setCopyProgress(null)
        setCopyConfirm({
          target,
          groups,
          replaceAll: false,
          cut: payload.kind === 'ssh' && payload.mode === 'cut'
            ? { connectionId: payload.connectionId, items: chosen }
            : null,
        })
      }

      /** Copy or cut the selected SSH rows into the shared SSH clipboard. */
      const keepSshRows = (mode, connectionId, items) => {
        if (!Array.isArray(items) || items.length === 0) return
        setSshClipboard({ mode, connectionId, items })
      }

      /** Paste the SSH clipboard into a folder of one session. */
      const pasteSshClipboard = (targetConnectionId, destDir) => {
        const clip = sshClipboard
        if (clip === null || clip.items.length === 0) return
        for (const item of clip.items) {
          if (destDir === item.path || destDir.startsWith(`${item.path}/`)) {
        setCopyNotice({ text: 'moveInvalid', error: true })
            return
          }
        }
        if (clip.mode === 'cut' && clip.connectionId === targetConnectionId
          && clip.items.every((item) => parentOf(item.path) === destDir)) {
        setCopyNotice({ text: 'sameLocation', error: false })
          return
        }
        void startCrossCopy({
          kind: 'ssh',
          connectionId: clip.connectionId,
          path: clip.items[0].path,
          itemKind: clip.items[0].itemKind,
          items: clip.items,
          mode: clip.mode,
        }, { kind: 'ssh', connectionId: targetConnectionId, path: destDir })
      }

      const pasteInto = (dir) => {
        const clip = clipboard
        if (clip === null || clip.items.length === 0) return
        if (clip.mode === 'cut' && clip.items.every((item) => parentOf(item.path) === dir)) {
        setCopyNotice({ text: 'sameLocation', error: false })
          return
        }
        if (clip.items.some((item) => dir === item.path || dir.startsWith(`${item.path}/`))) {
        setCopyNotice({ text: 'moveInvalid', error: true })
          return
        }
        void processQueue(clip.mode, clip.items, dir, true)
      }

      const resolvePaste = async (onExists) => {
        const dialog = pasteDialog
        if (dialog === null || dialog.busy) return
        if (onExists === 'replace' && !dialog.canReplace) return
        setPasteDialog({ ...dialog, busy: true, error: '' })
        const item = { mode: dialog.mode, path: dialog.path, dir: dialog.dir, name: dialog.name }
        const result = await runPaste({ ...item, onExists })
        if (!result.ok) {
          console.warn('[bpnd-ide] paste retry failed:', result.code)
        setPasteDialog({ ...dialog, busy: false, error: pasteErrorKey(result.code) })
          return
        }
        finishItem(item, result.text, onExists === 'replace')
        setPasteDialog(null)
        if (dialog.queue.length > 0) {
          void processQueue(dialog.mode, dialog.queue, dialog.dir, dialog.fromClipboard, dialog.applyAll ? onExists : undefined)
          return
        }
        if (dialog.fromClipboard && dialog.mode === 'cut') setClipboard(null)
        if (dialog.mode === 'cut') {
          setSelected(new Set())
          setSelectionAnchor('')
        }
      }

      const closePasteDialog = useCallback(() => {
        setPasteDialog((dialog) => dialog === null || dialog.busy ? dialog : null)
      }, [])

      const showCopy = async (text) => {
        const ok = await copyText(text)
        setCopyNotice({ text: ok ? 'copied' : 'copyFailed', error: !ok })
      }

      const copyFullPath = async (path) => {
        const full = await lookupFullPath(path)
        if (full === null) {
        setCopyNotice({ text: 'copyFailed', error: true })
          return
        }
        await showCopy(full)
      }

      const copyEntry = (target, mode) => {
        if (target === null) return
        if (mode === 'name') {
          void showCopy(target.path.split('/').at(-1) ?? '')
          return
        }
        if (mode === 'relative') {
          void showCopy(target.path)
          return
        }
        void copyFullPath(target.path)
      }

      useEffect(() => {
        if (copyNotice === null) return undefined
        const timer = setTimeout(() => setCopyNotice(null), 1800)
        return () => clearTimeout(timer)
      }, [copyNotice])

      useEffect(() => {
        if (copyConfirm === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setCopyConfirm(null)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [copyConfirm])

      useEffect(() => {
        if (sshAttach === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setSshAttach(null)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [sshAttach])

      useEffect(() => {
        if (deleteDialog === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') closeDeleteDialog()
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [deleteDialog, closeDeleteDialog])

      useEffect(() => {
        if (pasteDialog === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') closePasteDialog()
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [pasteDialog, closePasteDialog])

      useEffect(() => {
        if (closeDialog === null) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          setCloseDialog((dialog) => dialog === null || dialog.busy ? dialog : null)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [closeDialog])



      // Keep the active tab in view. A strip that overflows scrolls horizontally,
      // and a tab opened at the end used to land past the right edge, so the user
      // had to drag the scrollbar to find the tab they had just opened.
      useEffect(() => {
        for (const strip of tabStrips.current.values()) {
          const active = strip.querySelector('.bpnd-doc-tab.is-active')
          if (active === null) continue
          const left = active.offsetLeft
          const right = left + active.offsetWidth
          const viewLeft = strip.scrollLeft
          const viewRight = viewLeft + strip.clientWidth
          if (left < viewLeft) strip.scrollLeft = left
          else if (right > viewRight) strip.scrollLeft = right - strip.clientWidth
        }
      }, [docs, groupActive])

      const renderGroup = (groupId) => {
        const group = groups.find((entry) => entry.id === groupId) ?? { id: groupId }
        const groupDocs = docs.filter((doc) => doc.group === groupId)
        const groupActivePath = groupActive[groupId] ?? ''
        return h('section', {
          key: groupId,
          className: 'bpnd-group' + (group.id === activeGroupId ? ' is-active' : ''),
          onMouseDownCapture: () => setActiveGroupId(groupId),
        },
              h('div', { className: 'bpnd-group-header' },
              h('div', {
                className: 'bpnd-doc-tabs bpnd-group-tabs',
                role: 'tablist',
                ref: (node) => {
                  if (node === null) tabStrips.current.delete(groupId)
                  else tabStrips.current.set(groupId, node)
                },
              },
                groupDocs.map((doc) => h('div', {
                  key: doc.id,
                  className: 'bpnd-doc-tab' + (doc.path === groupActivePath ? ' is-active' : ''),
                  role: 'tab',
                  'aria-selected': doc.path === groupActivePath,
                  title: doc.path,
                  draggable: true,
                  onMouseDownCapture: (event) => {
                    // A press on the save or close button must not start a drag.
                    tabDragBlocked.current = event.target instanceof Element
                      && event.target.closest('button') !== null
                  },
                  onDragStart: (event) => {
                    if (tabDragBlocked.current) {
                      event.preventDefault()
                      return
                    }
                    const token = referenceToken(doc.path, false)
                    if (event.dataTransfer !== null) {
                      event.dataTransfer.effectAllowed = 'copy'
                      event.dataTransfer.setData('text/plain', token)
                    }
                    startReferenceDrag([{ path: doc.path, kind: 'file', docId: doc.id }])
                  },
                  onClick: () => {
                    setActiveGroupId(group.id)
                    setGroupActive((current) => ({ ...current, [group.id]: doc.path }))
                  },
                  onDoubleClick: (event) => {
                    if (event.target instanceof Element && event.target.closest('button') !== null) return
                    event.preventDefault()
                    revealDoc(doc.path, group.id)
                  },
                  onAuxClick: (event) => {
                    if (event.button !== 1) return
                    event.preventDefault()
                    close(doc.id)
                  },
                  onContextMenu: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setTabMenu({ docId: doc.id, x: event.clientX, y: event.clientY })
                  },
                },
                  doc.dirty === true ? h('button', {
                    type: 'button', className: 'bpnd-doc-save', title: t('save'),
                    onClick: (event) => {
                      event.stopPropagation()
                      setActiveGroupId(group.id)
                      setGroupActive((current) => ({ ...current, [group.id]: doc.path }))
                      const saver = savers.current.get(doc.id)
                      if (typeof saver === 'function') void saver()
                    },
                  }, h(FloppyIcon, null)) : null,
                  h('span', { className: 'bpnd-doc-name' }, nameOf(doc.path)),
                  doc.dirty === true ? h('span', { className: 'bpnd-doc-dirty', title: t('unsaved') }, '●') : null,
                  h('button', {
                    type: 'button', className: 'bpnd-doc-close', title: t('closeTab'),
                    onClick: (event) => { event.stopPropagation(); close(doc.id) },
                  }, '×'),
                )),
              ),
              h('div', { className: 'bpnd-group-actions' },
                  h('button', {
                    type: 'button',
                    className: 'bpnd-group-action',
                    title: t('splitRight'),
                    'aria-label': t('splitRight'),
                    disabled: splitCounts.vertical >= 3 || groupActivePath === '',
                    onClick: (event) => {
                      event.stopPropagation()
                      setActiveGroupId(group.id)
                      splitGroup(group.id, 'row')
                    },
                  }, h(SplitIcon, null)),
                  h('button', {
                    type: 'button',
                    className: 'bpnd-group-action',
                    title: t('splitDown'),
                    'aria-label': t('splitDown'),
                    disabled: splitCounts.horizontal >= 3 || groupActivePath === '',
                    onClick: (event) => {
                      event.stopPropagation()
                      setActiveGroupId(group.id)
                      splitGroup(group.id, 'column')
                    },
                  }, h(SplitDownIcon, null)),
                  groups.length > 1 ? h('button', {
                    type: 'button',
                    className: 'bpnd-group-action',
                    title: t('closeGroup'),
                    'aria-label': t('closeGroup'),
                    onClick: (event) => {
                      event.stopPropagation()
                      closeGroup(group.id)
                    },
                  }, '×') : null,
                ),
              ),
              h('div', { className: 'bpnd-doc-bodies bpnd-group-bodies' },
                groupDocs.length === 0
                  ? h('div', { className: 'bpnd-empty bpnd-group-empty' },
                    h('div', { className: 'bpnd-empty-title' }, t('noFileOpen')),
                    h('div', { className: 'bpnd-empty-sub' }, t('noFileOpenSub')))
                  : groupDocs.map((doc) => h('div', {
                    key: doc.id,
                    className: 'bpnd-doc-body',
                    style: { display: doc.path === groupActivePath ? 'flex' : 'none' },
                    onContextMenu: (event) => {
                      if (event.defaultPrevented) return
                      if (event.target instanceof Element && event.target.closest('.bpnd-cm-wrap') !== null) return
                      event.preventDefault()
                      setTabMenu({ docId: doc.id, x: event.clientX, y: event.clientY })
                    },
                  }, h(FileDoc, {
                    sessionId,
                    docId: doc.id,
                    path: doc.path,
                    active: doc.path === groupActivePath,
                    remote,
                    t,
                    signal,
                    zoom,
                    contentZoom,
                    gotoRequest: gotoRequest !== null && gotoRequest.path === doc.path ? gotoRequest : undefined,
                    onDirtyChange: setDocDirty,
                    registerSaver,
                    insertChatRefs,
                    docCache: docCacheRef,
                    savePulse,
                    onSaved: notifySaved,
                    onClose: () => close(doc.id),
                  }))),
              ),
            )
      }

      const renderLayout = (node, path) => {
        if (node.type === 'leaf') return renderGroup(node.groupId)
        const parts = []
        node.children.forEach((child, index) => {
          if (index > 0) {
            parts.push(h('div', {
              key: `s${index}`,
              className: 'bpnd-layout-splitter ' + (node.direction === 'row' ? 'is-row' : 'is-column'),
              role: 'separator',
              'aria-orientation': node.direction === 'row' ? 'vertical' : 'horizontal',
              onMouseDown: (event) => startLayoutResize(event, path, index - 1, node.direction),
            }))
          }
          parts.push(h('div', {
            key: `c${index}`,
            className: 'bpnd-layout-cell',
            style: { flexGrow: node.sizes[index] ?? 1, flexBasis: 0 },
          }, renderLayout(child, [...path, index])))
        })
        return h('div', {
          key: path.length === 0 ? 'root' : path.join('-'),
          className: 'bpnd-layout ' + (node.direction === 'row' ? 'is-row' : 'is-column'),
        }, parts)
      }

      const editor = h('div', { className: 'bpnd-layout-root' }, renderLayout(layout, []))





      const menuTarget = treeMenu === null ? undefined : treeMenu.target
      const menuPasteKindOk = treeMenu !== null && (menuTarget === null || menuTarget.kind === 'folder')
      const menuPasteDir = menuTarget === null || menuTarget === undefined ? '' : menuTarget.path
      const clipItems = clipboard === null ? [] : clipboard.items
      const menuPasteInside = clipItems.some((item) => menuPasteDir === item.path || menuPasteDir.startsWith(`${item.path}/`))
      const menuPasteNoop = clipboard?.mode === 'cut' && clipItems.length > 0
        && clipItems.every((item) => parentOf(item.path) === menuPasteDir)
      const menuShowPaste = menuPasteKindOk && clipItems.length > 0 && !menuPasteInside && !menuPasteNoop

      const statusText = uiText(t, pasteBusy) || uiText(t, renaming?.error) || uiText(t, creating?.error) || uiText(t, copyNotice?.text)
        || (watchFailed ? t('watchOff') : '')
      const copyGroups = copyConfirm === null ? [] : copyConfirm.groups
      const copyNames = copyGroups.map((group) => group.scan.name)
      const copyTotals = copyGroups.reduce((sum, group) => ({
        dirs: sum.dirs + group.scan.dirs,
        files: sum.files + group.scan.files,
        bytes: sum.bytes + group.scan.bytes,
        merges: sum.merges + (group.scan.merges?.length ?? 0),
        symlinks: sum.symlinks + (group.scan.symlinks ?? 0),
      }), { dirs: 0, files: 0, bytes: 0, merges: 0, symlinks: 0 })
      const copyConflicts = copyGroups.flatMap((group) => (group.scan.conflicts ?? [])
        .map((conflict) => ({ ...conflict, name: group.scan.name })))
      const statusTone = pasteBusy
        ? ''
        : renaming?.error || creating?.error || copyNotice?.error
          ? 'is-error'
          : copyNotice
            ? 'is-ok'
            : watchFailed
              ? 'is-warn'
              : ''

      const resizingColumns = resizing || (layoutResizing && layoutDirection === 'row')
      const resizingRows = layoutResizing && layoutDirection === 'column'
      const resizeClass = resizingColumns
        ? ' is-resizing is-cols'
        : resizingRows
          ? ' is-resizing is-rows'
          : ''

      return h('div', {
        className: 'bpnd-panel' + resizeClass,
        'data-bpnd-ide': 'panel',
        // Ink and controls follow the Harness theme tokens through the
        // --bpnd-* scale in CSS. The base is the app zoom; the tree list
        // overrides it with its own zoom, and the two CSS variables scale
        // the document content and the popup menus on top of this base.
        style: {
          fontSize: `${BASE_PX * zoom * BASE_SCALE}px`,
          '--bpnd-content-zoom': `${contentZoom}em`,
          '--bpnd-menu-zoom': `${menuZoom}em`,
        },
      },
        h('style', null, CSS + XTERM_CSS),
        h('div', {
          className: 'bpnd-head',
          onDragOver: (event) => {
            if (!hasCopyType(event, 'local') && !hasCopyType(event, 'ssh')) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          },
          onDrop: (event) => {
            const payload = readCopyPayload(event)
            if (payload === null) return
            event.preventDefault()
            void startCrossCopy(payload, { kind: 'local', path: '' })
          },
        },
          h('span', {
            className: 'bpnd-title',
            title: workspacePath === '' ? t('title') : workspacePath,
          }, workspacePath === '' ? t('title') : workspacePath),
          // Plugin settings live here: the app zoom moved into this menu.
          h('div', { className: 'bpnd-menu-wrap', ref: menuRef, style: { marginLeft: 'auto' } },
            h('button', {
              type: 'button',
              className: 'bpnd-menu-btn' + (menuOpen ? ' is-open' : ''),
              title: t('menu'),
              'aria-label': t('menu'),
              'aria-haspopup': 'menu',
              'aria-expanded': menuOpen,
              onClick: () => setMenuOpen((value) => !value),
            }, '⋯'),
            menuOpen ? h('div', {
              className: 'bpnd-menu bpnd-head-menu',
              role: 'menu',
            },
              h('div', { className: 'bpnd-menu-zoom-block' },
                h(ZoomMenuRow, { label: t('appZoomTitle'), zoom, setZoom, t }),
                h(ZoomMenuRow, { label: t('contentZoomTitle'), zoom: contentZoom, setZoom: setContentZoom, t }),
                h(ZoomMenuRow, { label: t('terminalContentZoomTitle'), zoom: terminalContentZoom, setZoom: setTerminalContentZoom, t }),
                h(ZoomMenuRow, { label: t('agentContentZoomTitle'), zoom: agentContentZoom, setZoom: setAgentContentZoom, t }),
                h(ZoomMenuRow, { label: t('menuZoomTitle'), zoom: menuZoom, setZoom: setMenuZoom, t }),
                h(ZoomMenuRow, { label: t('treeZoomTitle'), zoom: treeZoom, setZoom: setTreeZoom, t }),
                h('button', {
                  type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                  onClick: resetZooms,
                }, t('resetZooms')),
                h('button', {
                  type: 'button',
                  role: 'menuitemcheckbox',
                  'aria-checked': debugLogEnabled === true,
                  className: 'bpnd-menu-item',
                  title: t('debugLogHint'),
                  onClick: () => settingsSet('debug', debugLogEnabled !== true),
                },
                  h('span', { className: 'bpnd-menu-check' }, debugLogEnabled === true ? '✓' : ''),
                  h('span', { className: 'bpnd-menu-item-label' },
                    t('debugLog'))),
              ),
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('div', { className: 'bpnd-menu-title' }, t('iconTheme')),
              ICON_THEME_IDS.map((id) => h('button', {
                key: id,
                type: 'button',
                role: 'menuitemradio',
                'aria-checked': iconTheme === id,
                className: 'bpnd-menu-item',
                onClick: () => {
                  settingsSet('iconTheme', id)
                  setMenuOpen(false)
                },
              },
                h('span', { className: 'bpnd-menu-check' }, iconTheme === id ? '✓' : ''),
                h('span', { className: 'bpnd-menu-item-label' }, t(ICON_THEME_LABELS[id])),
              )),
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenuOpen(false)
                  setAttachSerial((value) => value + 1)
                },
              }, t('attachFolder')),
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => { void openSshAttach() },
              }, t('sshAttach')),
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  setMenuOpen(false)
                  setRefreshSerial((value) => value + 1)
                },
              }, t('refresh')),
            ) : null,
          ),
        ),
        h('div', { className: 'bpnd-workbench' },
          // Narrow rail along the left edge: the window toggles sit at its
          // bottom so the tree and the editor keep the full working height.
          h('aside', {
            className: 'bpnd-rail',
            'aria-label': t('railLabel'),
          },
            h('div', { className: 'bpnd-rail-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-menu-btn bpnd-rail-btn' + (dockTerminalsOpen ? ' is-open' : ''),
                title: t('terminalWindowTitle'),
                'aria-label': t('terminalWindowTitle'),
                'aria-pressed': dockTerminalsOpen,
                onClick: toggleDockTerminals,
              }, h(TerminalWindowIcon)),
              h('button', {
                type: 'button',
                className: 'bpnd-menu-btn bpnd-rail-btn' + (dockAgentLogOpen ? ' is-open' : ''),
                title: t('agentLogTitle'),
                'aria-label': t('agentLogTitle'),
                'aria-pressed': dockAgentLogOpen,
                onClick: toggleDockAgents,
              }, h(AgentCommandsIcon)),
            ),
          ),
          h('aside', {
            className: 'bpnd-tree-pane',
            style: { width: `${treeWidth}px` },
            onContextMenu: openTreeMenu,
          },
            h(Tree, {
              sessionId,
              remote,
              workspacePath,
              restoreTree: restore?.localTree,
              onOpen: open,
              onContextMenu: showTreeMenu,
              t,
              showHidden: localShowHidden,
              refreshSerial,
              expandRequest,
              activePath: active,
              revealRequest,
              renaming,
              onRenameCommit: commitRename,
              onRenameCancel: () => setRenaming(null),
              creating,
              clipboard,
              selected,
              selectionAnchor,
              onSelectionChange: updateSelection,
              onSelectionKind: setSelectionKind,
              onCreateCommit: commitCreateInline,
              onCreateCancel: () => setCreating(null),
              onCreateFile: () => startCreateInSelection('file'),
              onCreateFolder: () => startCreateInSelection('folder'),
              onWatchFailed: setWatchFailed,
              onMove: moveEntry,
              onCopy: copyTo,
              onReferenceDrag: startReferenceDrag,
              onCrossDrop: startCrossCopy,
              iconTheme,
              treeZoom,
              dark,
              footer: h(React.Fragment, null,
          h(AttachedFolders, {
            sessionId, remote, t, dark, iconTheme, attachSerial,
            onOpen: open,
            onReferenceDrag: startReferenceDrag,
            renameDocs,
            forgetDocs,
          }),
          h(SshFolders, {
            sessionId, remote, t, dark, iconTheme, sshAttachSerial,
            treeHidden,
            onSshShowHiddenChange: setSshShowHidden,
            onTreesChange: handleSshTreesChange,
            refreshSerial: sshRefreshSerial,
            onOpen: open,
            onCrossDrop: startCrossCopy,
            onOpenTerminal: (connection) => requestOpenTerminal(sessionId, connection),
            onReferenceDrag: startReferenceDrag,
            openDocsUnder,
            forgetDocs,
            renameDocs,
            restoreSsh: restore,
            sshClipboard,
            onSshClipboard: keepSshRows,
            onSshPaste: pasteSshClipboard,
          }),
        ),
            }),
          ),
          h('div', {
            className: 'bpnd-splitter',
            role: 'separator',
            'aria-orientation': 'vertical',
            onMouseDown: startResize,
          }),
          h('section', { className: 'bpnd-editor-column', ref: editorColumnRef },
            h('section', { className: 'bpnd-editor-pane' }, editor),
            h('div', { className: 'bpnd-dock-slot', ref: ideTerminalDockRef }),
            h('div', { className: 'bpnd-dock-slot', ref: ideAgentDockRef }),
          ),
        ),

        h('div', {
          className: 'bpnd-statusbar',
          role: 'status',
          'aria-live': 'polite',
        },
          statusText === '' ? null : h('span', {
            className: 'bpnd-status-msg' + (statusTone === '' ? '' : ` ${statusTone}`),
          }, statusText),
          hiddenReveal === null ? null : h('button', {
            type: 'button',
            className: 'bpnd-status-action',
            title: hiddenReveal,
            onClick: () => setLocalShowHidden(true),
          }, t('hiddenReveal')),
          selected.size > 0 ? h('span', { className: 'bpnd-status-selection' }, `${t('selected')}: ${selected.size}`) : null,
        ),
        dropHint ? h('div', {
          className: 'bpnd-drop-hint',
        }, t('dropToChat')) : null,

        copyConfirm === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('copyTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, `${t('copySource')}: ${copyNames.slice(0, 5).join(', ')}`
              + (copyNames.length > 5 ? ` … +${copyNames.length - 5}` : '')),
            h('div', { className: 'bpnd-dialog-sub' },
              `${t('copyTarget')}: ${copyConfirm.target.kind === 'local' && copyConfirm.target.path === ''
                ? workspacePath
                : copyConfirm.target.path}`),
            h('div', { className: 'bpnd-dialog-sub' },
              `${copyTotals.dirs} ${t('copyDirs')} · ${copyTotals.files} ${t('copyFiles')} · ${formatBytes(copyTotals.bytes)}`),
            copyTotals.merges > 0
              ? h('div', { className: 'bpnd-dialog-sub' },
                `${t('copyMerge')}: ${copyTotals.merges}`)
              : null,
            copyTotals.symlinks > 0
              ? h('div', { className: 'bpnd-dialog-sub' },
                `${t('copySymlinks')}: ${copyTotals.symlinks}`)
              : null,
            copyConflicts.length === 0 ? null : h('div', { className: 'bpnd-dialog-warning' },
              `${t('copyConflicts')}: ${copyConflicts.length}`),
            copyConflicts.length === 0 ? null : h('div', {
              style: { maxHeight: '160px', overflow: 'auto', margin: '6px 0', fontSize: '0.95em' },
            },
              copyConflicts.slice(0, 30).map((conflict) => h('div', {
                key: `${conflict.name}:${conflict.rel}`,
              }, `${conflict.name}${conflict.rel === '' ? '' : `/${conflict.rel}`}`
                + (conflict.kind === 'type' ? ` · ${t('copyTypeConflict')}` : ''))),
              copyConflicts.length > 30
                ? h('div', null, `… +${copyConflicts.length - 30}`)
                : null,
            ),
            copyConflicts.length === 0 ? null : h('label', {
              style: { display: 'flex', gap: '6px', alignItems: 'center', margin: '8px 0' },
            },
              h('input', {
                type: 'checkbox',
                checked: copyConfirm.replaceAll,
                onChange: (event) => {
                  const checked = event.target.checked
                  setCopyConfirm((prev) => prev === null ? prev : { ...prev, replaceAll: checked })
                },
              }),
              t('copyReplaceAll'),
            ),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn is-primary',
                onClick: () => { void startCopyConfirmed() },
              }, t('copyStart')),
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                onClick: () => setCopyConfirm(null),
              }, t('cancel')),
            ),
          ),
        ),
        copyProgress === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' },
              copyProgress.phase === 'done' ? t('copyDone')
                : copyProgress.phase === 'stopped' ? t('copyStopped')
                  : copyProgress.phase === 'error' ? t('copyFailed')
                    : t('copyProgress')),
            copyProgress.phase === 'scanning'
              ? h('div', { className: 'bpnd-dialog-sub' }, t('loading'))
              : null,
            copyProgress.phase === 'running'
              ? h('div', { className: 'bpnd-dialog-sub' },
                `${copyProgress.done} / ${copyProgress.total}`
                + (copyProgress.current === '' ? '' : ` · ${copyProgress.current}`))
              : null,
            copyProgress.phase === 'running' && copyProgress.total > 0
              ? h('div', {
                style: { height: '6px', borderRadius: '3px', background: 'rgba(128,128,128,0.25)', margin: '8px 0' },
              },
                h('div', {
                  style: {
                    height: '6px',
                    borderRadius: '3px',
                    background: 'var(--bpnd-accent, #4c8dff)',
                    width: `${Math.round((copyProgress.done / copyProgress.total) * 100)}%`,
                  },
                }))
              : null,
            copyProgress.message === undefined ? null : h('div', { className: 'bpnd-dialog-sub' }, uiText(t, copyProgress.message)),
            copyProgress.skipped > 0 ? h('div', { className: 'bpnd-dialog-sub' },
              `${t('copySkipped')}: ${copyProgress.skipped}`) : null,
            copyProgress.errors.length === 0 ? null : h('div', {
              style: { maxHeight: '140px', overflow: 'auto', margin: '8px 0', fontSize: '0.95em' },
            },
              h('div', { className: 'bpnd-dialog-warning' }, `${t('copyErrors')}: ${copyProgress.errors.length}`),
              copyProgress.errors.slice(0, 20).map((error, index) => h('div', {
                key: `${error.rel}:${index}`,
              }, `${error.rel} · ${t(copyErrorKey(error.code))}`))),
            h('div', { className: 'bpnd-dialog-actions' },
              copyProgress.phase === 'running'
                ? h('button', {
                  type: 'button',
                  className: 'bpnd-dialog-btn is-danger',
                  onClick: () => { copyStopRef.current = true },
                }, t('copyStop'))
                : h('button', {
                  type: 'button',
                  className: 'bpnd-dialog-btn',
                  onClick: () => setCopyProgress(null),
                }, t('close')),
            ),
          ),
        ),
        sshAttach === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('sshAttachTitle')),
            sshAttach.loading ? h('div', { className: 'bpnd-dialog-sub' }, t('loading')) : null,
      sshAttach.error === '' ? null : h('div', { className: 'bpnd-dialog-warning' }, uiText(t, sshAttach.error)),
            !sshAttach.loading && sshAttach.error === '' && sshAttach.sessions.length === 0
              ? h('div', { className: 'bpnd-dialog-sub' },
                t(sshAttach.attached ? 'sshAttachAllAttached' : 'sshAttachEmpty'))
              : null,
            sshAttach.sessions.length === 0 ? null : h('div', {
              style: { display: 'flex', flexDirection: 'column', gap: '6px', margin: '10px 0' },
            },
              sshAttach.sessions.map((connection) => {
                const otherCount = Number(connection.attachedCount ?? 0)
                return h('button', {
                  key: connection.id,
                  type: 'button',
                  className: 'bpnd-dialog-btn',
                  onClick: () => { void attachSshSession(connection) },
                }, connection.title + ' · ' + connection.user + '@' + connection.host
                  + (otherCount > 0
                    ? ' · ' + t('sshUsedInOtherWorkspaces').replace('{count}', String(otherCount))
                    : ''))
              }),
            ),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button',
                className: 'bpnd-dialog-btn',
                onClick: () => setSshAttach(null),
              }, t('cancel')),
            ),
          ),
        ),
        workspaceHeaderMenu === null ? null : h('div', {
          ref: workspaceHeaderMenuRef,
          className: 'bpnd-menu bpnd-ctx-menu',
          role: 'menu',
          style: { left: `${workspaceHeaderMenu.x}px`, top: `${workspaceHeaderMenu.y}px` },
        },
          h('button', {
            type: 'button',
            role: 'menuitemcheckbox',
            'aria-checked': localShowHidden,
            className: 'bpnd-menu-item',
            onClick: () => {
              setWorkspaceHeaderMenu(null)
              setLocalShowHidden((value) => !value)
            },
          },
            h('span', null, t('hiddenEntries')),
            h('span', { className: 'bpnd-menu-check bpnd-menu-check-after' }, localShowHidden ? '✓' : ''),
          ),
        ),
        treeMenu === null ? null : h('div', {
          ref: treeMenuRef,
          className: 'bpnd-menu bpnd-ctx-menu',
          role: 'menu',
          style: { left: `${treeMenu.x}px`, top: `${treeMenu.y}px` },
        },
          treeMenu.target === null || treeMenu.target.kind === 'folder'
            ? h(React.Fragment, null,
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const dir = treeMenu.target?.kind === 'folder' ? treeMenu.target.path : ''
                  setTreeMenu(null)
                  startCreate('folder', dir)
                },
              }, t('newFolder')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const dir = treeMenu.target?.kind === 'folder' ? treeMenu.target.path : ''
                  setTreeMenu(null)
                  startCreate('file', dir)
                },
              }, t('newFile')),
            )
            : null,
          (treeMenu.target !== null && treeMenu.target.kind === 'folder') || (treeMenu.target === null && menuShowPaste)
            ? h('div', { className: 'bpnd-menu-sep', role: 'separator' })
            : null,
          treeMenu.target === null
            ? null
            : h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                const target = treeMenu.target
                setTreeMenu(null)
                if (target !== null) {
                  const paths = outermostPaths(selected.size > 0 ? [...selected] : [target.path])
                  setClipboard({
                    mode: 'copy',
                    items: paths.map((path) => ({ path, name: path.split('/').at(-1) ?? '' })),
                  })
        setCopyNotice({ text: 'copied', error: false })
                }
              },
            }, t('copy')),
          treeMenu.target === null
            ? null
            : h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                const target = treeMenu.target
                setTreeMenu(null)
                if (target !== null) {
                  const paths = outermostPaths(selected.size > 0 ? [...selected] : [target.path])
                  setClipboard({
                    mode: 'cut',
                    items: paths.map((path) => ({ path, name: path.split('/').at(-1) ?? '' })),
                  })
        setCopyNotice({ text: 'cutEntry', error: false })
                }
              },
            }, t('cut')),
          menuShowPaste
            ? h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setTreeMenu(null)
                void pasteInto(menuPasteDir)
              },
            }, t('paste'))
            : null,
          treeMenu.target === null
            ? null
            : h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                const target = treeMenu.target
                setTreeMenu(null)
                setCreating(null)
                if (target !== null) setRenaming({ path: target.path, busy: false, error: '' })
              },
            }, t('rename')),
          treeMenu.target === null
            ? null
            : h(React.Fragment, null,
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const target = treeMenu.target
                  setTreeMenu(null)
                  if (target !== null) copyEntry(target, 'name')
                },
              }, t('copyName')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const target = treeMenu.target
                  setTreeMenu(null)
                  if (target !== null) copyEntry(target, 'relative')
                },
              }, t('copyRelativePath')),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const target = treeMenu.target
                  setTreeMenu(null)
                  if (target !== null) copyEntry(target, 'full')
                },
              }, t('copyFullPath')),
            ),
          treeMenu.target === null
            ? null
            : h(React.Fragment, null,
              h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
              h('button', {
                type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
                onClick: () => {
                  const target = treeMenu.target
                  setTreeMenu(null)
                  setCreating(null)
                  setRenaming(null)
                  if (target !== null) {
                  const paths = outermostPaths(selected.size > 0 ? [...selected] : [target.path])
                  setDeleteDialog({
                    targets: paths.map((path) => ({ path, name: path.split('/').at(-1) ?? '' })),
                    openDocs: openDocsUnder(paths),
                    error: '',
                    busy: false,
                  })
                }
                },
              }, t('delete')),
            ),
        ),
        tabMenu === null ? null : h('div', {
          ref: tabMenuRef,
          className: 'bpnd-menu bpnd-ctx-menu bpnd-tab-menu',
          role: 'menu',
          style: { left: `${tabMenu.x}px`, top: `${tabMenu.y}px` },
        },
          h('button', {
            type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
            onClick: () => {
              const docId = tabMenu.docId
              setTabMenu(null)
              close(docId)
            },
          }, t('closeTabMenu')),
        ),
        deleteDialog === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, deleteDialog.targets.length > 1
              ? `${t('deleteTitle')} (${deleteDialog.targets.length})`
              : t('deleteTitle')),
            deleteDialog.targets.length === 1
              ? h('div', { className: 'bpnd-dialog-sub' }, deleteDialog.targets[0].path)
              : h('div', { className: 'bpnd-dialog-list' }, deleteDialog.targets.map((target) => h('div', { key: target.path }, target.path))),
            h('div', { className: 'bpnd-dialog-warning' }, t('deleteWarning')),
            deleteDialog.openDocs !== undefined && deleteDialog.openDocs.length > 0
              ? h('div', { className: 'bpnd-dialog-warning' }, t('deleteOpenTabs'))
              : null,
            deleteDialog.openDocs !== undefined && deleteDialog.openDocs.length > 0
              ? h('div', { className: 'bpnd-dialog-list' },
                deleteDialog.openDocs.map((doc) => h('div', { key: doc.path }, `${doc.path}${doc.dirty ? ' •' : ''}`)))
              : null,
      deleteDialog.error === '' ? null : h('div', { className: 'bpnd-dialog-error' }, uiText(t, deleteDialog.error)),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-danger',
                disabled: deleteDialog.busy,
                onClick: () => { void submitDelete() },
              }, deleteDialog.busy
                ? t('deleting')
                : (deleteDialog.openDocs !== undefined && deleteDialog.openDocs.length > 0 ? t('deleteCloseTabs') : t('delete'))),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: deleteDialog.busy,
                onClick: closeDeleteDialog,
              }, t('cancel')),
            ),
          ),
        ),
        pasteDialog === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('pasteConflictTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, pasteDialog.destPath),
            h('div', { className: 'bpnd-dialog-warning' }, pasteDialog.mode === 'cut'
              ? t('pasteConflictCut')
              : t('pasteConflictCopy')),
      pasteDialog.error === '' ? null : h('div', { className: 'bpnd-dialog-error' }, uiText(t, pasteDialog.error)),
            pasteDialog.queue !== undefined && pasteDialog.queue.length > 0
              ? h('label', { className: 'bpnd-dialog-check' },
                h('input', {
                  type: 'checkbox',
                  checked: pasteDialog.applyAll === true,
                  disabled: pasteDialog.busy,
                  onChange: (event) => setPasteDialog((dialog) => dialog === null
                    ? dialog
                    : { ...dialog, applyAll: event.target.checked }),
                }),
                t('applyToAll'),
              )
              : null,
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-primary',
                disabled: pasteDialog.busy,
                onClick: () => { void resolvePaste('rename') },
              }, pasteDialog.busy ? t('pasting') : t('pasteRename')),
              pasteDialog.canReplace
                ? h('button', {
                  type: 'button', className: 'bpnd-dialog-btn is-danger',
                  disabled: pasteDialog.busy,
                  onClick: () => { void resolvePaste('replace') },
                }, t('replace'))
                : null,
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: pasteDialog.busy,
                onClick: closePasteDialog,
              }, t('cancel')),
            ),
          ),
        ),
        closeDialog === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('closeDirtyTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, closeDialog.path),
            h('div', { className: 'bpnd-dialog-warning' }, t('closeDirtyBody')),
      closeDialog.error === '' ? null : h('div', { className: 'bpnd-dialog-error' }, uiText(t, closeDialog.error)),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: closeDialog.busy,
                onClick: closeDiscard,
              }, t('discard')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-primary', disabled: closeDialog.busy,
                onClick: () => { void closeSave() },
              }, closeDialog.busy ? t('saving') : t('save')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: closeDialog.busy,
                onClick: () => setCloseDialog(null),
              }, t('cancel')),
            ),
          ),
        ),
        referenceDialog === null ? null : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('unsavedReferenceTitle')),
            h('div', { className: 'bpnd-dialog-sub', title: referenceDialog.title }, referenceDialog.label),
            h('div', { className: 'bpnd-dialog-warning' }, t('unsavedReferenceBody')),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: referenceDialog.busy,
                onClick: () => {
                  const items = referenceDialog.items
                  setReferenceDialog(null)
                  insertReferences(items)
                },
              }, t('addWithoutSaving')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-primary', disabled: referenceDialog.busy,
                onClick: () => { void saveReferenceAndAdd() },
              }, referenceDialog.busy ? t('saving') : t('saveAndAdd')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: referenceDialog.busy,
                onClick: () => setReferenceDialog(null),
              }, t('cancel')),
            ),
          ),
        ),
        tabVisible && !hasPrimaryChatDock && typeof sessionId === 'string' && sessionId !== ''
          ? h(ChatDock, { key: `ide-dock:${sessionId}`, sessionId, remote, t })
          : null,
      )
    }

    /** Timeout for one editor read/save round trip through the Host. */
    const EDIT_TIMEOUT = 20000

    /** Human labels for the encodings the Host reports. */
    const ENCODING_LABELS = { utf8: 'UTF-8', utf16le: 'UTF-16 LE', utf16be: 'UTF-16 BE' }

    /** Human labels for line endings. */
    const EOL_LABELS = { lf: 'LF', crlf: 'CRLF', cr: 'CR' }

    /** Editor cap, matching the Host's 32 MiB editable-file limit. */
    const EDIT_LIMIT = 32 * 1024 * 1024
    /** Cap the find widget's match count so a pathological query cannot stall. */
    const FIND_MATCH_LIMIT = 10000

    /** Reduce CRLF and lone CR to LF, the buffer's internal form. */
    function normalizeNewlines(text) {
      return text.replace(/\r\n?/gu, '\n')
    }

    /** Dominant line ending of the raw file text. */
    function detectEol(text) {
      let crlf = 0
      let lf = 0
      let cr = 0
      for (let index = 0; index < text.length; index += 1) {
        if (text[index] !== '\r' && text[index] !== '\n') continue
        if (text[index] === '\r') {
          if (text[index + 1] === '\n') {
            crlf += 1
            index += 1
          } else {
            cr += 1
          }
        } else {
          lf += 1
        }
      }
      if (crlf === 0 && lf === 0 && cr === 0) return 'lf'
      if (crlf >= lf && crlf >= cr) return 'crlf'
      if (cr > lf) return 'cr'
      return 'lf'
    }

    /** Two 32-bit hashes of the LF-normalized text; the Host computes the same. */
    function textFingerprint(text) {
      const value = normalizeNewlines(text)
      let left = 0x811c9dc5
      let right = 0x9e3779b9
      for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index)
        left = Math.imul(left ^ code, 0x01000193)
        right = Math.imul(right ^ (code + index), 0x85ebca6b)
      }
      return (left >>> 0).toString(16).padStart(8, '0') + (right >>> 0).toString(16).padStart(8, '0')
    }

    /** Raw editor bytes as a Uint8Array, whatever array-like the wire returns. */
    function asBytes(data) {
      if (data instanceof Uint8Array) return data
      if (data === null || data === undefined) return undefined
      try {
        if (Array.isArray(data) || typeof data.length === 'number') return Uint8Array.from(data)
      } catch {
        return undefined
      }
      return undefined
    }

    /**
     * Decode raw editor bytes with BOM detection. Returns the text and the
     * encoding needed to save it back, or undefined when it is not text.
     */
    function decodeBytes(data) {
      const bytes = asBytes(data)
      if (bytes === undefined) return undefined
      let encoding = 'utf8'
      let bom = false
      let body = bytes
      if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        bom = true
        body = bytes.subarray(3)
      } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        encoding = 'utf16le'
        bom = true
        body = bytes.subarray(2)
      } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        encoding = 'utf16be'
        bom = true
        body = bytes.subarray(2)
      }
      let text
      try {
        if (encoding === 'utf16be') {
          const swapped = Uint8Array.from(body)
          for (let index = 0; index + 1 < swapped.length; index += 2) {
            const byte = swapped[index]
            swapped[index] = swapped[index + 1]
            swapped[index + 1] = byte
          }
          text = new TextDecoder('utf-16le', { fatal: true }).decode(swapped)
        } else if (encoding === 'utf16le') {
          text = new TextDecoder('utf-16le', { fatal: true }).decode(body)
        } else {
          text = new TextDecoder('utf-8', { fatal: true }).decode(body)
        }
      } catch {
        return undefined
      }
      if (text.includes('\u0000')) return undefined
      return { text, encoding, bom }
    }

    /**
     * Run one JSON file action through the Host command channel and unwrap its
     * `{ kind, text }` result. Returns a code instead of throwing.
     */
    /** Silent UI bridge: the Host serves `/bpnd-ide` on this page's origin. */
    let bridgeToken

    async function bridgeTokenValue() {
      if (bridgeToken !== undefined) return bridgeToken
      if (typeof fetch !== 'function') return undefined
      try {
        const response = await fetch('/bpnd-ide', { method: 'GET', cache: 'no-store' })
        if (!response.ok) return undefined
        const data = await response.json()
        if (typeof data?.token !== 'string') return undefined
        bridgeToken = data.token
        return bridgeToken
      } catch {
        return undefined
      }
    }

    /** One bridge call; undefined means "the bridge is not available here". */
    async function bridgeAction(sessionId, payload, timeoutMs) {
      const trace = debugState.enabled && payload?.action !== 'debug'
      const requestId = trace ? `b:${debugState.boot}:${++debugRpcSeq}` : undefined
      const startedAt = trace ? debugNow() : 0
      const traceMeta = trace ? {
        requestId,
        action: payload?.action,
        op: payload?.op,
        sub: payload?.sub,
        connectionId: typeof payload?.connectionId === 'string' ? payload.connectionId : undefined,
        path: typeof payload?.path === 'string' ? payload.path : undefined,
        sessionId: typeof sessionId === 'string' ? sessionId : undefined,
        timeoutMs,
      } : undefined
      if (trace) clientDebugLog('rpc.bridge.start', traceMeta, 'debug')
      let outcome = 'unavailable'
      let httpStatus = 0
      let resultKind = ''
      let resultChars = 0
      let error
      try {
        const token = await bridgeTokenValue()
        if (token === undefined) {
          outcome = 'no-token'
          return undefined
        }
        outcome = 'request-failed'
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const response = await fetch('/bpnd-ide', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-bpnd-token': token,
              ...(requestId === undefined ? {} : { 'x-bpnd-debug-id': requestId }),
            },
            body: JSON.stringify({ sessionId, payload }),
            signal: controller.signal,
          })
          httpStatus = response.status
          if (response.status === 403) {
            bridgeToken = undefined
            outcome = 'forbidden'
            return undefined
          }
          if (!response.ok) return undefined
          const data = await response.json()
          const value = data?.result
          if (value === undefined || value === null) {
            outcome = 'empty-result'
            return undefined
          }
          resultKind = value.kind
          resultChars = typeof value.text === 'string' ? value.text.length : 0
          if (value.kind === 'error') {
            outcome = 'host-error'
            return { ok: false, code: value.text }
          }
          outcome = 'ok'
          return { ok: true, text: value.text }
        } finally {
          clearTimeout(timer)
        }
      } catch (caught) {
        error = caught
        outcome = error?.name === 'AbortError' ? 'timeout' : 'network'
        return undefined
      } finally {
        if (trace) {
          clientDebugLog('rpc.bridge.end', {
            ...traceMeta,
            durationMs: debugRound(debugNow() - startedAt),
            outcome,
            httpStatus: httpStatus || undefined,
            resultKind: resultKind || undefined,
            resultChars,
            error,
          }, outcome === 'ok' ? 'debug' : 'warn')
        }
      }
    }

    /**
     * One SSH host call: `list`, `fs`, `terminal-*`, `exec-log`, etc. The
     * session id names the project: the host resolves that Session's workspace
     * and scopes the call to it, so the panel never asks for another project's
     * SSH session. The chat resource provider is the only caller without a
     * Session (`resource: true`, stat only).
     */
    async function sshBridge(action, payload, sessionId) {
      const body = { action, ...(payload === undefined ? {} : payload) }
      if (typeof sessionId === 'string' && sessionId !== '') body.sessionId = sessionId
      const trace = debugState.enabled
      const requestId = trace ? `s:${debugState.boot}:${++debugRpcSeq}` : undefined
      const startedAt = trace ? debugNow() : 0
      let requestChars
      if (trace) {
        try { requestChars = JSON.stringify(body).length } catch { requestChars = undefined }
      }
      const traceMeta = trace ? {
        requestId,
        action,
        sub: typeof payload?.sub === 'string' ? payload.sub : undefined,
        connectionId: typeof body.id === 'string' ? body.id : undefined,
        terminalId: typeof body.terminalId === 'string' ? body.terminalId : undefined,
        sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined,
        requestChars,
      } : undefined
      if (trace) {
        const highFrequency = action === 'terminal-read'
        // Capture starts for every poll only when it is not a successful idle
        // read. Errors and slow reads are always recorded below.
        if (!highFrequency) clientDebugLog('rpc.ssh.start', traceMeta, 'debug')
      }
      let outcome = 'unavailable'
      let httpStatus = 0
      let error
      try {
        const token = await bridgeTokenValue()
        if (token === undefined) {
          outcome = 'no-token'
          return { ok: false, code: 'bridge-unavailable' }
        }
        outcome = 'network'
        const response = await fetch('/bpnd-ide/ssh', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-bpnd-token': token,
            ...(requestId === undefined ? {} : { 'x-bpnd-debug-id': requestId }),
          },
          body: JSON.stringify(body),
        })
        httpStatus = response.status
        if (response.status === 403) {
          outcome = 'forbidden'
          return { ok: false, code: 'forbidden' }
        }
        const text = await response.text()
        if (text === '') {
          outcome = 'empty-response'
          return { ok: false, code: 'invalid-response' }
        }
        const data = JSON.parse(text)
        outcome = data?.ok === true ? 'ok' : 'ssh-error'
        return data && typeof data === 'object' ? data : { ok: false, code: 'invalid-response' }
      } catch (caught) {
        error = caught
        outcome = error instanceof SyntaxError ? 'bad-json' : 'network'
        return { ok: false, code: 'network' }
      } finally {
        if (trace) {
          const durationMs = debugRound(debugNow() - startedAt)
          if (action !== 'terminal-read' || outcome !== 'ok' || durationMs >= 50) {
            clientDebugLog('rpc.ssh.end', {
              ...traceMeta,
              durationMs,
              outcome,
              httpStatus: httpStatus || undefined,
              error,
            }, outcome === 'ok' ? 'debug' : 'warn')
          }
        }
      }
    }

    async function runFileAction(remote, sessionId, payload, timeoutMs = EDIT_TIMEOUT) {
      const bridged = await bridgeAction(sessionId, payload, timeoutMs)
      if (bridged !== undefined) return bridged
      const commands = remote?.commands
      if (commands === undefined || typeof commands.execute !== 'function') return { ok: false, code: 'unavailable' }
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
      })
      try {
        const result = await Promise.race([
          commands.execute(sessionId, `/${CREATE_COMMAND} ${JSON.stringify(payload)}`, []),
          timeout,
        ])
        if (!result || result.ok !== true) return { ok: false, code: 'request-failed' }
        const value = result.value?.result
        if (value === undefined || value === null) return { ok: false, code: 'unavailable' }
        if (value.kind === 'error') return { ok: false, code: value.text }
        return { ok: true, text: value.text }
      } catch {
        return { ok: false, code: 'request-failed' }
      } finally {
        clearTimeout(timer)
      }
    }

    /** Key for the explanation of a failed editor read or save. */
    function saveErrorKey(code) {
      switch (code) {
        case 'not-found': return 'fileDeleted'
        case 'too-large': return 'editorTooLarge'
        case 'not-text': return 'notText'
        case 'read-only': return 'readOnly'
        case 'read-failed': return 'readFailed'
        case 'unavailable': return 'fileActionsUnavailable'
        case 'conflict': return 'saveConflictTitle'
        default: return 'saveFailed'
      }
    }

    /** Brackets that open a foldable block, mapped to their closing character. */
    const FOLD_PAIRS = new Map([['{', '}'], ['[', ']'], ['(', ')']])

    /**
     * Skip a string or comment that starts at `index`.
     * @param text - plain text to scan.
     * @param index - position to inspect.
     * @returns the index just past the literal, or -1 when nothing skippable starts there.
     */
    function skipLiteral(text, index) {
      const ch = text[index]
      if (ch === '"' || ch === "'" || ch === '`') {
        let i = index + 1
        while (i < text.length) {
          if (text[i] === '\\') i += 2
          else if (text[i] === ch) return i + 1
          else i += 1
        }
        return text.length
      }
      if (ch === '/' && text[index + 1] === '/') return text.length
      if (ch === '/' && text[index + 1] === '*') {
        const end = text.indexOf('*/', index + 2)
        return end < 0 ? text.length : end + 2
      }
      if (ch === '#' || (ch === '-' && text[index + 1] === '-')) return text.length
      if (ch === '{' && text[index + 1] === '-') {
        const end = text.indexOf('-}', index + 2)
        return end < 0 ? text.length : end + 2
      }
      if (ch === '(' && text[index + 1] === '*') {
        const end = text.indexOf('*)', index + 2)
        return end < 0 ? text.length : end + 2
      }
      return -1
    }

    /** Columns of leading whitespace; a tab counts as two, as in most editors. */
    function indentWidth(text) {
      let width = 0
      for (const ch of text) {
        if (ch === ' ') width += 1
        else if (ch === '\t') width += 2
        else break
      }
      return width
    }

    /**
     * Last position of a line that is neither whitespace, a string nor a
     * comment; -1 for a blank or comment-only line.
     */
    function lastCodeIndex(text) {
      let last = -1
      for (let i = 0; i < text.length; i += 1) {
        const skip = skipLiteral(text, i)
        if (skip >= 0) {
          i = skip - 1
          continue
        }
        if (!/\s/.test(text[i])) last = i
      }
      return last
    }

    /**
     * Position of the bracket that closes the opener at `from`, counting nested
     * brackets of the same kind and skipping strings and comments.
     * @returns the absolute position, or -1 when the block never closes.
     */
    function matchingBracket(doc, from) {
      const text = doc.sliceString(from)
      const open = text[0]
      const close = FOLD_PAIRS.get(open)
      let depth = 0
      for (let i = 0; i < text.length; i += 1) {
        const skip = skipLiteral(text, i)
        if (skip >= 0) {
          i = skip - 1
          continue
        }
        if (text[i] === open) depth += 1
        else if (text[i] === close) {
          depth -= 1
          if (depth === 0) return from + i
        }
      }
      return -1
    }

    /**
     * Folding for languages without a syntax tree: legacy stream modes only
     * highlight, so a fold comes from a bracket scan or, failing that, from the
     * indentation of the block that follows the line — the same two rules a
     * text editor uses when it has no parser for the file.
     */
    const streamFold = foldService.of((state, lineStart) => {
      const doc = state.doc
      const line = doc.lineAt(lineStart)
      if (line.text.trim() === '') return null
      const last = lastCodeIndex(line.text)
      if (last < 0) return null

      const opener = line.text[last]
      if (FOLD_PAIRS.has(opener)) {
        const open = line.from + last
        const close = matchingBracket(doc, open)
        if (close > open + 1 && doc.sliceString(open + 1, close).trim() !== '') {
          return { from: open + 1, to: close }
        }
      }

      const width = indentWidth(line.text)
      let next = line.number + 1
      while (next <= doc.lines && doc.line(next).text.trim() === '') next += 1
      if (next > doc.lines) return null
      const first = doc.line(next)
      if (indentWidth(first.text) <= width) return null
      let lastLine = first
      for (let number = first.number + 1; number <= doc.lines; number += 1) {
        const candidate = doc.line(number)
        if (candidate.text.trim() === '') continue
        if (indentWidth(candidate.text) <= width) break
        lastLine = candidate
      }
      return lastLine.to > line.to ? { from: line.to, to: lastLine.to } : null
    })

    /**
     * Legacy stream mode as a CodeMirror language extension. The mode builds no
     * syntax tree, so it also carries the stream-mode fold service.
     */
    function streamLanguage(mode) {
      return [StreamLanguage.define(mode), streamFold]
    }

    /**
     * INI-family stream mode (`.editorconfig`, `.env`, `.ini`, `.cfg`, `.conf`,
     * `.properties`). The shipped properties mode reports a whole `[section]`
     * line as one `header` token, so the brackets cannot be coloured apart from
     * the name; this mode keeps `[` and `]` as their own bracket tokens and
     * leaves the name, the separator and the value untagged (plain ink).
     */
    const iniConfig = {
      name: 'bpnd-ini',
      startState: () => ({ mode: 'key' }),
      token(stream, state) {
        if (stream.sol()) {
          stream.eatSpace()
          state.mode = 'key'
          const first = stream.peek()
          // `peek()` reports the end of the line as `undefined`.
          if (first == null) {
            stream.skipToEnd()
            return null
          }
          if (first === ';' || first === '#' || first === '!') {
            stream.skipToEnd()
            return 'comment'
          }
          if (first === '[') {
            stream.next()
            state.mode = 'section'
            return 'bracket'
          }
        }
        if (state.mode === 'section') {
          if (stream.eat(']')) {
            state.mode = 'key'
            return 'bracket'
          }
          if (stream.match(/^[^\]]+/)) return null
          stream.next()
          return null
        }
        if (state.mode === 'key') {
          if (stream.eat('=') || stream.eat(':')) {
            state.mode = 'value'
            return null
          }
          if (stream.eatSpace()) return null
          if (stream.match(/^[^=:\s]+/)) return 'def'
          stream.next()
          return null
        }
        stream.skipToEnd()
        return null
      },
    }

    /**
     * `.gitattributes` stream mode: `<pattern> attr[=value] ...`. The reference
     * colours only the attribute names that carry a value (`text` and `eol` in
     * `* text=auto eol=lf`); bare attributes (`binary`), values, the `=`
     * separator and the pattern itself keep the plain ink.
     */
    const gitAttributesConfig = {
      name: 'bpnd-gitattributes',
      startState: () => ({ first: true }),
      token(stream, state) {
        if (stream.sol()) {
          state.first = true
          stream.eatSpace()
          if (stream.peek() === '#') {
            stream.skipToEnd()
            return 'comment'
          }
        }
        if (stream.eatSpace()) return null
        if (stream.eol()) {
          stream.skipToEnd()
          return null
        }
        if (stream.match(/^[^\s=]+/) === null) {
          stream.next()
          return null
        }
        if (state.first) {
          state.first = false
          return null
        }
        return stream.peek() === '=' ? 'attribute' : null
      },
    }

    /** Batch words that behave as control flow (pink), like `if` and `for`. */
    const BATCH_KEYWORDS = new Set(['if', 'else', 'for', 'goto', 'not', 'defined', 'errorlevel', 'in', 'do'])
    /** Batch words that read as commands (blue), including the quoted `exist`, `off`, `nul`. */
    const BATCH_COMMANDS = new Set([
      'echo', 'set', 'setlocal', 'endlocal', 'call', 'start', 'mkdir', 'md', 'rd', 'rmdir',
      'del', 'erase', 'copy', 'move', 'ren', 'rename', 'type', 'dir', 'cd', 'chdir', 'pushd',
      'popd', 'pause', 'cls', 'exit', 'shift', 'exist', 'nul', 'on', 'off', 'path', 'chcp',
      'ver', 'title', 'color', 'find', 'findstr', 'where', 'attrib', 'xcopy', 'robocopy', 'break',
    ])

    /**
     * Batch stream mode (`.bat`, `.cmd`). The reference colours command words and
     * the `exist`/`off`/`nul` words blue, `if`/`for` pink, `%VAR%` light blue and
     * quoted strings orange; inside `set "X=..."` the whole content is a variable
     * (light blue) with only the quotes orange. Flags and plain text stay ink.
     */
    const batchConfig = {
      name: 'bpnd-batch',
      startState: () => ({ command: null, quote: null }),
      token(stream, state) {
        if (stream.sol()) {
          state.command = null
          state.quote = null
          stream.eatSpace()
          if (stream.match(/^::/)) {
            stream.skipToEnd()
            return 'comment'
          }
          if (stream.match(/^@?rem\b/iu)) {
            stream.skipToEnd()
            return 'comment'
          }
        }
        if (state.quote !== null) {
          const body = state.quote
          if (stream.match(/^"/)) {
            state.quote = null
            return 'string'
          }
          if (body === 'string' && stream.match(/^%[^%\s]*%/)) return 'variable'
          if (stream.match(/^[^"%]+/)) return body
          stream.next()
          return body
        }
        if (stream.eatSpace()) return null
        if (stream.eol()) {
          stream.skipToEnd()
          return null
        }
        const ch = stream.peek()
        if (ch === '"') {
          stream.next()
          state.quote = state.command === 'set' ? 'variable' : 'string'
          return 'string'
        }
        if (ch === '%') {
          if (stream.match(/^%[^%\s]*%/)) return 'variable'
          stream.next()
          return null
        }
        if (ch === '>' || ch === '<') {
          stream.next()
          return null
        }
        const word = stream.match(/^[^\s"%<>]+/)
        if (word === null) {
          stream.next()
          return null
        }
        const text = word[0].replace(/^@/, '').toLowerCase()
        const first = state.command === null
        if (first) state.command = text
        if (BATCH_KEYWORDS.has(text)) return 'controlKeyword'
        if (BATCH_COMMANDS.has(text)) return 'def'
        return first ? 'def' : null
      },
    }

    /** CodeMirror language support chosen by file name and extension. */
    function languageExtension(path) {
      const base = nameOf(path).toLowerCase()
      // Files whose role is clear from the name rather than the extension.
      if (base === 'dockerfile' || base.startsWith('dockerfile.')) return streamLanguage(dockerFile)
      if (base === 'cmakelists.txt') return streamLanguage(cmake)
      if (base === '.gitattributes') return streamLanguage(gitAttributesConfig)
      if (base === '.env' || base.startsWith('.env.')) return streamLanguage(iniConfig)
      if (base === '.editorconfig') return streamLanguage(iniConfig)
      switch (extensionOf(path)) {
        case 'bat':
        case 'cmd': return batchLanguage()
        case 'js':
        case 'mjs':
        case 'cjs': return javascriptLanguage()
        case 'jsx': return javascriptLanguage({ jsx: true })
        case 'ts': return javascriptLanguage({ typescript: true })
        case 'tsx': return javascriptLanguage({ typescript: true, jsx: true })
        case 'c':
        case 'h':
        case 'cc':
        case 'cpp':
        case 'cxx':
        case 'hpp':
        case 'hh':
        case 'hxx': return cppLanguage()
        case 'cs': return csharpLanguage()
        case 'java': return javaLanguage()
        case 'sqf': return cppLanguage()
        case 'kt':
        case 'kts': return kotlinLanguage()
        case 'scala': return scalaLanguage()
        case 'dart': return dartLanguage()
        case 'swift': return swiftLanguage()
        case 'json':
        case 'jsonc': return jsonLanguage()
        case 'xml':
        case 'svg':
        case 'csproj':
        case 'xaml':
        case 'props':
        case 'targets':
        case 'ps1xml':
        case 'xsd': return xmlLanguage()
        case 'html':
        case 'htm': return htmlLanguage()
        case 'css': return cssLanguage()
        case 'scss': return sassLanguage()
        case 'less': return cssLanguage()
        case 'sass': return sassLanguage({ indented: true })
        case 'md':
        case 'markdown': return markdownLanguage()
        case 'yml':
        case 'yaml': return yamlLanguage()
        case 'ps1':
        case 'psm1':
        case 'psd1': return powershellLanguage()
        case 'sh':
        case 'bash':
        case 'zsh':
        case 'ksh': return streamLanguage(shell)
        case 'py':
        case 'pyw':
        case 'pyi': return pythonLanguage()
        case 'go': return goLanguage()
        case 'rs': return rustLanguage()
        case 'lua': return streamLanguage(lua)
        case 'pl':
        case 'pm': return streamLanguage(perl)
        case 'rb':
        case 'rake':
        case 'gemspec': return streamLanguage(ruby)
        case 'php':
        case 'phtml': return phpLanguage()
        case 'clj':
        case 'cljs':
        case 'cljc':
        case 'edn': return streamLanguage(clojure)
        case 'groovy':
        case 'gradle': return groovyLanguage()
        case 'sql': return sqlLanguage()
        case 'toml': return tomlLanguage
        case 'ini':
        case 'cfg':
        case 'conf':
        case 'properties': return streamLanguage(iniConfig)
        case 'cmake': return streamLanguage(cmake)
        case 'diff':
        case 'patch': return streamLanguage(diff)
        case 'r': return streamLanguage(r)
        case 'jl': return streamLanguage(julia)
        case 'vb': return streamLanguage(vb)
        case 'vbs': return streamLanguage(vbScript)
        case 'pas':
        case 'pp': return streamLanguage(pascal)
        case 'hs': return streamLanguage(haskell)
        case 'erl':
        case 'hrl': return streamLanguage(erlang)
        case 'tcl': return streamLanguage(tcl)
        case 'dockerfile': return streamLanguage(dockerFile)
        default: return []
      }
    }

    /**
     * The lint extension pair for one document: the debounced source and the
     * marker column. Enforce Script shares `.c`/`.h` with C/C++ and the C++
     * grammar rejects its `modded class` and `override void` forms, so such a
     * file is left without diagnostics instead of showing false errors.
     */
    function lintExtensions(path, t) {
      if (!lintEnabledFor(path)) return []
      const cFamily = C_FAMILY_EXTENSIONS.has(extensionOf(path))
      const source = (view) => {
        if (cFamily) {
          const text = view.state.doc.sliceString(0, view.state.doc.length)
          if (ENFORCE_MARKER.test(text)) return []
        }
        return syntaxDiagnostics(view.state, t, path)
      }
      return [
        linter(source, { delay: LINT_DELAY_MS }),
        lintGutter(),
        // Lets the theme tighten the line-number gutter only when this editor
        // actually has the lint column on its left.
        EditorView.editorAttributes.of({ class: 'bpnd-lint-on' }),
      ]
    }

    /**
     * One line of code around a diagnostic. Very long lines are capped for the
     * list; the panel scrolls horizontally when a row is wider than it.
     */
    function lintSnippet(state, from) {
      const line = state.doc.lineAt(from)
      let snippet = line.text
      if (snippet.length > 500) {
        const column = from - line.from
        const start = Math.max(0, Math.min(column - 100, snippet.length - 500))
        snippet = `${start > 0 ? '…' : ''}${snippet.slice(start, start + 500)}${start + 500 < line.text.length ? '…' : ''}`
      }
      snippet = snippet.trim()
      return snippet === '' ? '…' : snippet
    }

    /** The problem-list rows of the current lint state, in document order. */
    function lintItemsOf(state) {
      const items = []
      forEachDiagnostic(state, (diagnostic, from, to) => {
        const line = state.doc.lineAt(from)
        items.push({
          from,
          to,
          line: line.number,
          column: from - line.from + 1,
          message: diagnostic.message,
          code: lintSnippet(state, from),
        })
      })
      return items
    }

    /** Whether the page currently shows the dark DSH theme. */
    function isDarkTheme() {
      try {
        return document.body?.hasAttribute('data-ds-dark-theme') === true
      } catch {
        return false
      }
    }

    /** Track the DSH color scheme: the tree icons redraw when it switches. */
    function useDarkTheme() {
      const [dark, setDark] = useState(isDarkTheme)
      useEffect(() => {
        const update = () => setDark(isDarkTheme())
        const observer = new MutationObserver(update)
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] })
        update()
        return () => observer.disconnect()
      }, [])
      return dark
    }

    /**
     * Palette roles of `syntax-palette.json` — the Cursor / VS Code "Default Dark
     * Modern" and "Default Light Modern" token colours. Lezer tags are mapped
     * onto these roles, so one table covers every language the plugin can read.
     */
    const SYNTAX_ROLES = {
      dark: {
        foreground: '#f9fafb',
        comment: '#6a9955',
        string: '#ce9178',
        escape: '#d7ba7d',
        regexp: '#d16969',
        number: '#b5cea8',
        constant: '#569cd6',
        userConstant: '#4fc1ff',
        keyword: '#569cd6',
        controlKeyword: '#c586c0',
        operator: '#d4d4d4',
        function: '#dcdcaa',
        type: '#4ec9b0',
        variable: '#9cdcfe',
        property: '#9cdcfe',
        propertyJson: '#9cdcfe',
        tag: '#569cd6',
        tagPunctuation: '#808080',
        attribute: '#9cdcfe',
        cssSelector: '#d7ba7d',
        cssTag: '#d7ba7d',
        cssProperty: '#9cdcfe',
        unit: '#b5cea8',
        preprocessor: '#569cd6',
        label: '#c8c8c8',
        invalid: '#f44747',
        heading: '#569cd6',
        strong: '#569cd6',
        emphasis: '#f9fafb',
      },
      light: {
        foreground: '#0f1115',
        comment: '#008000',
        string: '#a31515',
        escape: '#ee0000',
        regexp: '#811f3f',
        number: '#098658',
        constant: '#0000ff',
        userConstant: '#0070c1',
        keyword: '#0000ff',
        controlKeyword: '#af00db',
        operator: '#000000',
        function: '#795e26',
        type: '#267f99',
        variable: '#001080',
        property: '#001080',
        propertyJson: '#0451a5',
        tag: '#800000',
        tagPunctuation: '#800000',
        attribute: '#e50000',
        cssSelector: '#800000',
        cssTag: '#800000',
        cssProperty: '#e50000',
        unit: '#098658',
        preprocessor: '#0000ff',
        label: '#000000',
        invalid: '#cd3131',
        heading: '#800000',
        strong: '#000080',
        emphasis: '#0f1115',
      },
    }

    /** Lezer tag → role, one rule per role of the reference palette. */
    function syntaxRoleRules(colors) {
      return [
        { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: colors.comment },
        { tag: [tags.string, tags.special(tags.string)], color: colors.string },
        { tag: tags.escape, color: colors.escape },
        { tag: tags.regexp, color: colors.regexp },
        { tag: tags.number, color: colors.number },
        { tag: [tags.bool, tags.null, tags.self], color: colors.constant },
        { tag: tags.constant(tags.variableName), color: colors.userConstant },
        { tag: [tags.keyword, tags.modifier, tags.definitionKeyword, tags.operatorKeyword], color: colors.keyword },
        { tag: tags.controlKeyword, color: colors.controlKeyword },
        { tag: [tags.operator, tags.arithmeticOperator, tags.logicOperator, tags.bitwiseOperator, tags.compareOperator, tags.definitionOperator, tags.updateOperator], color: colors.operator },
        { tag: [tags.function(tags.variableName), tags.function(tags.definition(tags.variableName)), tags.function(tags.propertyName)], color: colors.function },
        { tag: [tags.typeName, tags.standard(tags.typeName), tags.className, tags.namespace], color: colors.type },
        { tag: [tags.variableName, tags.propertyName, tags.definition(tags.variableName), tags.definition(tags.propertyName)], color: colors.variable },
        { tag: tags.attributeName, color: colors.attribute },
        { tag: tags.tagName, color: colors.tag },
        { tag: tags.angleBracket, color: colors.tagPunctuation },
        { tag: tags.unit, color: colors.unit },
        { tag: [tags.meta, tags.processingInstruction], color: colors.preprocessor },
        { tag: tags.labelName, color: colors.label },
        { tag: tags.invalid, color: colors.invalid },
        { tag: tags.heading, color: colors.heading, fontWeight: 'bold' },
        { tag: tags.strong, color: colors.strong, fontWeight: 'bold' },
        { tag: tags.emphasis, color: colors.emphasis, fontStyle: 'italic' },
        { tag: [tags.link, tags.url], color: colors.function },
        { tag: tags.character, color: colors.constant },
      ]
    }

    /**
     * Deliberate deltas where one Lezer tag covers two reference scopes: a CSS
     * selector shares `tagName` with an HTML tag, and a JSON key is a
     * `propertyName` whose light colour differs from a JavaScript property.
     */
    const SYNTAX_OVERRIDES = {
      css: {
        dark: [
          { tag: [tags.tagName, tags.className, tags.labelName], color: '#d7ba7d' },
          { tag: tags.propertyName, color: '#9cdcfe' },
          { tag: tags.atom, color: '#dcdcaa' },
          { tag: tags.color, color: '#ce9178' },
          { tag: tags.variableName, color: '#9cdcfe' },
        ],
        light: [
          { tag: [tags.tagName, tags.className, tags.labelName], color: '#800000' },
          { tag: tags.propertyName, color: '#e50000' },
          { tag: tags.atom, color: '#795e26' },
          { tag: tags.color, color: '#0451a5' },
          { tag: tags.variableName, color: '#e50000' },
        ],
      },
      json: {
        dark: [
          { tag: tags.propertyName, color: '#9cdcfe' },
        ],
        light: [
          { tag: tags.propertyName, color: '#0451a5' },
        ],
      },
      batch: {
        dark: [
          { tag: tags.definition(tags.variableName), color: '#dcdcaa' },
        ],
        light: [
          { tag: tags.definition(tags.variableName), color: '#795e26' },
        ],
      },
    }

    /** Palette family of a file, or null when the base roles suffice. */
    function syntaxGroupOf(path) {
      switch (extensionOf(path)) {
        case 'json':
        case 'jsonc': return 'json'
        case 'css':
        case 'scss':
        case 'less': return 'css'
        case 'bat':
        case 'cmd': return 'batch'
        default: return null
      }
    }

    // A HighlightStyle allocates a style module, so each (family, theme) pair is
    // built once and shared by every document that needs it.
    const syntaxStyles = new Map()
    function syntaxStyleFor(path, dark) {
      const group = syntaxGroupOf(path)
      const key = `${group ?? ''}|${dark ? 'dark' : 'light'}`
      let style = syntaxStyles.get(key)
      if (style === undefined) {
        const colors = dark ? SYNTAX_ROLES.dark : SYNTAX_ROLES.light
        const overrides = group === null ? [] : (SYNTAX_OVERRIDES[group]?.[dark ? 'dark' : 'light'] ?? [])
        style = HighlightStyle.define([...syntaxRoleRules(colors), ...overrides])
        syntaxStyles.set(key, style)
      }
      return style
    }

    /** Columns of leading whitespace, with tabs expanded by `tabSize`. */
    function indentColumns(text, tabSize) {
      let columns = 0
      for (const ch of text) {
        if (ch === ' ') columns += 1
        else if (ch === '\t') columns += tabSize
        else break
      }
      return columns
    }

    /**
     * Indentation step of the document: the smallest positive change between
     * the leading indents of neighbouring lines. Two-space and four-space files
     * each resolve to their own step; mixed files fall back to the smaller one.
     */
    function indentStep(doc, tabSize) {
      let step = 0
      let previous = 0
      const limit = Math.min(doc.lines, 400)
      for (let number = 1; number <= limit; number += 1) {
        const columns = indentColumns(doc.line(number).text, tabSize)
        if (columns === 0) continue
        if (previous > 0) {
          const delta = Math.abs(columns - previous)
          if (delta > 0 && (step === 0 || delta < step)) step = delta
        }
        previous = columns
      }
      if (step <= 1) return 2
      return Math.min(step, 8)
    }

    /**
     * Vertical indent guides. The background gradient paints only inside the
     * leading whitespace: the painted area is exactly as wide as the
     * indentation, so guides never run under the code.
     */
    const indentGuides = ViewPlugin.fromClass(class {
      constructor(view) {
        this.decorations = buildIndentGuides(view)
      }

      update(update) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildIndentGuides(update.view)
        }
      }
    }, { decorations: (value) => value.decorations })

    /** One line decoration per visible line that has indentation. */
    function buildIndentGuides(view) {
      const state = view.state
      const step = indentStep(state.doc, state.tabSize)
      const builder = new RangeSetBuilder()
      const cache = new Map()
      const decoration = (count) => {
        let found = cache.get(count)
        if (found === undefined) {
          found = Decoration.line({
            class: 'bpnd-guide',
            attributes: { style: `--bpnd-guide-count:${count};--bpnd-guide-unit:${step}ch` },
          })
          cache.set(count, found)
        }
        return found
      }
      for (const range of view.visibleRanges) {
        let pos = range.from
        while (pos <= range.to) {
          const line = state.doc.lineAt(pos)
          const count = Math.floor(indentColumns(line.text, state.tabSize) / step)
          if (count > 0) builder.add(line.from, line.from, decoration(count))
          pos = line.to + 1
        }
      }
      return builder.finish()
    }

    /**
     * Chevron marker for the fold gutter. Drawn as an SVG so the size does not
     * depend on font metrics and the box stays square while rotated.
     */
    function foldMarker(open, t) {
      const box = document.createElement('span')
      box.className = open ? 'bpnd-fold-marker-box' : 'bpnd-fold-marker-box bpnd-fold-marker-box-closed'
      const label = t(open ? 'foldLine' : 'unfoldLine')
      box.setAttribute('data-bpnd-tip', label)
      box.setAttribute('aria-label', label)
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('viewBox', '0 0 16 16')
      svg.setAttribute('aria-hidden', 'true')
      svg.setAttribute('class', open ? 'bpnd-fold-marker bpnd-fold-marker-open' : 'bpnd-fold-marker')
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', 'M4.5 2 L11 8 L4.5 14')
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', 'currentColor')
      path.setAttribute('stroke-width', '1.8')
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-linejoin', 'round')
      svg.appendChild(path)
      box.appendChild(svg)
      return box
    }

    /** CodeMirror theme matching the panel: transparent, inherits color and zoom. */
    function editorTheme(dark) {
      const errorInk = dark ? '#ff7b72' : '#d1242f'
      const guideInk = dark ? 'rgba(255,255,255,.13)' : 'rgba(0,0,0,.13)'
      return EditorView.theme({
        // The reference editor paints its own canvas; the plain-text ink comes
        // from the Harness-scale token so documents read like the rest of the
        // app in both schemes.
        '&': { height: '100%', backgroundColor: dark ? '#1f1f1f' : '#ffffff', color: 'var(--bpnd-ink, #0f1115)', fontSize: 'inherit' },
        '&.cm-focused': { outline: 'none' },
        '.cm-scroller': {
          fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace",
          lineHeight: '1.6',
          overflow: 'auto',
        },
        '.cm-content': { padding: '.35em 0', caretColor: 'currentColor' },
        '.cm-line': { padding: '0 1.4em 0 .25em' },
        '.cm-gutters': {
          backgroundColor: 'transparent',
          border: 'none',
          // Gutters are chrome, not text: a drag that starts on a fold chevron
          // used to select the line numbers below it.
          userSelect: 'none',
          color: 'var(--bpnd-ink-3, #81858c)',
        },
        '.cm-lineNumbers .cm-gutterElement': { padding: '0 .25em 0 .9em' },
        '.cm-foldGutter .cm-gutterElement': {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0 .05em',
          cursor: 'pointer',
          opacity: '0',
          transition: 'opacity .18s ease',
        },
        '.cm-foldGutter:hover .cm-gutterElement': { opacity: '1' },
        '.cm-foldGutter .cm-gutterElement:has(.bpnd-fold-marker-box-closed)': { opacity: '1' },
        '.bpnd-fold-marker-box': {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '1em',
          height: '1em',
          color: 'inherit',
        },
        '.bpnd-fold-marker': {
          width: '100%',
          height: '100%',
          opacity: '.5',
          transform: 'rotate(0deg)',
          transition: 'transform .12s ease, opacity .12s ease',
        },
        '.bpnd-fold-marker-open': { transform: 'rotate(90deg)' },
        '.cm-foldGutter .cm-gutterElement:hover .bpnd-fold-marker': { opacity: '.9' },
        '.cm-foldPlaceholder': {
          backgroundColor: dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)',
          border: 'none',
          borderRadius: '3px',
          color: 'inherit',
          padding: '0 .3em',
          margin: '0 .1em',
        },
        '.cm-line.bpnd-guide': {
          backgroundImage: `repeating-linear-gradient(to right, ${guideInk} 0 1px, transparent 1px var(--bpnd-guide-unit, 2ch))`,
          backgroundRepeat: 'no-repeat',
          backgroundOrigin: 'content-box',
          backgroundPosition: '0 0',
          backgroundSize: 'calc(var(--bpnd-guide-count, 0) * var(--bpnd-guide-unit, 2ch) + 1px) 100%',
        },
        '.cm-activeLineGutter': {
          backgroundColor: 'transparent',
          color: dark ? 'rgba(255,255,255,.75)' : 'rgba(0,0,0,.72)',
        },
        '.cm-activeLine': { backgroundColor: dark ? 'rgba(255,255,255,.055)' : 'rgba(0,0,0,.045)' },
        '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer > .cm-selectionBackground, .cm-content ::selection': {
          backgroundColor: (dark ? '#3a77d3' : 'rgba(120,175,255,.55)') + ' !important',
        },
        '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'currentColor' },
        '.cm-selectionMatch': { backgroundColor: 'rgba(112,168,255,.18)' },
        '.cm-searchMatch': { backgroundColor: 'rgba(246,190,96,.3)' },
        '.cm-gutter-lint': { order: '-1', width: '.85em', padding: '0 .1em 0 .35em' },
        '.cm-gutter-lint .cm-gutterElement': {
          padding: '0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-start',
        },
        '&.bpnd-lint-on .cm-lineNumbers .cm-gutterElement': { paddingLeft: '.3em' },
        '.cm-lint-marker': { width: '.36em', height: '.36em' },
        '.cm-lint-marker-error': {
          content: '""',
          backgroundImage: 'none',
          backgroundColor: errorInk,
          border: 'none',
          borderRadius: '50%',
        },
        '.cm-lintRange-error': {
          backgroundImage: 'none',
          textDecoration: `underline wavy ${errorInk}`,
          textUnderlineOffset: '2px',
        },
        '.cm-tooltip-lint': { color: 'inherit' },
        '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
          backgroundColor: 'rgba(112,168,255,.2)',
          outline: '1px solid rgba(112,168,255,.45)',
        },
        '.cm-panels': { backgroundColor: dark ? '#232327' : '#fff', color: 'inherit' },
        '.cm-tooltip': { backgroundColor: dark ? '#232327' : '#fff', border: '1px solid rgba(127,127,127,.35)' },
      }, { dark })
    }

    /**
     * One editable document. The Host reads the whole file with its encoding
     * metadata; CodeMirror owns the buffer. Ctrl/Cmd+S saves through the Host,
     * which refuses the write when the file changed after it was read.
     */
    /** One raster or SVG document rendered as an image, read in bounded windows. */
    function ImageView({ sessionId, path, active, remote, t, signal }) {
      const [status, setStatus] = useState('loading')
      const [url, setUrl] = useState('')
      const [bytes, setBytes] = useState(undefined)
      const [dimensions, setDimensions] = useState(undefined)
      const [error, setError] = useState('')
      const [scale, setScale] = useState(1)
      const [custom, setCustom] = useState(false)
      const scrollerRef = useRef(null)
      const scaleRef = useRef(1)
      const dimsRef = useRef(undefined)
      const customRef = useRef(false)
      scaleRef.current = scale
      customRef.current = custom

      const fitScale = useCallback((dims) => {
        const scroller = scrollerRef.current
        if (scroller === null || dims === undefined || dims.width <= 0 || dims.height <= 0) return 1
        const style = getComputedStyle(scroller)
        const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
        const availW = scroller.clientWidth - padX
        const availH = scroller.clientHeight - padY
        if (availW <= 1 || availH <= 1) return 1
        return Math.min(1, availW / dims.width, availH / dims.height)
      }, [])

      const applyFit = useCallback(() => {
        const next = fitScale(dimsRef.current)
        scaleRef.current = next
        customRef.current = false
        setCustom(false)
        setScale(next)
      }, [fitScale])

      const zoomTo = useCallback((next) => {
        const scroller = scrollerRef.current
        const current = scaleRef.current
        if (scroller === null || !Number.isFinite(current) || current <= 0) return
        const clamped = Math.max(0.05, Math.min(8, next))
        if (clamped === current) return
        const centerX = scroller.scrollLeft + scroller.clientWidth / 2
        const centerY = scroller.scrollTop + scroller.clientHeight / 2
        const ratio = clamped / current
        scaleRef.current = clamped
        customRef.current = true
        setCustom(true)
        setScale(clamped)
        requestAnimationFrame(() => {
          scroller.scrollLeft = centerX * ratio - scroller.clientWidth / 2
          scroller.scrollTop = centerY * ratio - scroller.clientHeight / 2
        })
      }, [])

      useEffect(() => {
        let alive = true
        let objectUrl
        setStatus('loading')
        setUrl('')
        setError('')
        setBytes(undefined)
        setDimensions(undefined)
        void (async () => {
          const data = await readImageBytesWhenConnected(remote, sessionId, path, signal)
          if (!alive) return
          if (data.tooLarge === true) {
            setStatus('tooLarge')
            return
          }
          if (data.error !== undefined) {
            setError(data.code === 'workspace-file/not-found' ? 'notFound' : 'readFailed')
            setStatus('error')
            return
          }
          const blob = new Blob([data.bytes], { type: IMAGE_MIME[extensionOf(path)] ?? 'application/octet-stream' })
          objectUrl = URL.createObjectURL(blob)
          setUrl(objectUrl)
          setBytes(data.size)
          setStatus('ready')
        })()
        return () => {
          alive = false
          if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
        }
      }, [remote, sessionId, path, signal, t])

      // Wheel zoom and container-fit follow the visible image area.
      useEffect(() => {
        if (status !== 'ready') return undefined
        const scroller = scrollerRef.current
        if (scroller === null) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 0.5 : 0.0015
          zoomTo(scaleRef.current * Math.exp(-event.deltaY * unit))
        }
        scroller.addEventListener('wheel', onWheel, { passive: false })
        let observer
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(() => {
            if (!customRef.current) applyFit()
          })
          observer.observe(scroller)
        }
        return () => {
          scroller.removeEventListener('wheel', onWheel)
          if (observer !== undefined) observer.disconnect()
        }
      }, [status, zoomTo, applyFit])

      // A tab opened in the background measures zero; fit it once it is visible.
      useEffect(() => {
        if (!active || status !== 'ready' || customRef.current) return undefined
        const frame = requestAnimationFrame(() => applyFit())
        return () => cancelAnimationFrame(frame)
      }, [active, status, applyFit])

      const onImageLoad = (event) => {
        const width = event.currentTarget.naturalWidth
        const height = event.currentTarget.naturalHeight
        if (width <= 0 || height <= 0) return
        const dims = { width, height }
        dimsRef.current = dims
        setDimensions(dims)
        applyFit()
      }

      if (status === 'error') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice is-error' }, uiText(t, error === '' ? 'readFailed' : error)),
          h('div', { className: 'bpnd-notice-sub' }, path))
      }
      if (status === 'tooLarge') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice is-error' }, t('imageTooLarge')),
          h('div', { className: 'bpnd-notice-sub' }, path))
      }
      if (status === 'loading') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice' }, t('loading')))
      }

      const meta = []
      if (bytes !== undefined) meta.push(formatBytes(bytes))
      if (dimensions !== undefined) meta.push(`${dimensions.width}×${dimensions.height}`)
      const imageStyle = dimensions === undefined
        ? { maxWidth: 'none', maxHeight: 'none' }
        : {
          width: `${dimensions.width * scale}px`,
          height: `${dimensions.height * scale}px`,
          maxWidth: 'none',
          maxHeight: 'none',
        }
      return h('div', { className: 'bpnd-image-body' },
        h('div', { className: 'bpnd-image-tools' },
          h('button', {
            type: 'button', className: 'bpnd-image-tool', title: t('zoomOut'),
            onClick: () => zoomTo(scaleRef.current / 1.25),
          }, '−'),
          h('span', { className: 'bpnd-image-zoom' }, `${Math.round(scale * 100)}%`),
          h('button', {
            type: 'button', className: 'bpnd-image-tool', title: t('zoomIn'),
            onClick: () => zoomTo(scaleRef.current * 1.25),
          }, '+'),
          h('button', {
            type: 'button', className: 'bpnd-image-tool',
            onClick: applyFit,
          }, t('fit')),
          h('button', {
            type: 'button', className: 'bpnd-image-tool',
            title: '100%',
            onClick: () => zoomTo(1),
          }, '100%'),
        ),
        h('div', { className: 'bpnd-image-scroll', ref: scrollerRef },
          h('div', { className: 'bpnd-image-canvas' },
            h('img', {
              src: url,
              alt: nameOf(path),
              style: imageStyle,
              onLoad: onImageLoad,
              onError: () => {
                setStatus('error')
                setError('readFailed')
              },
            }))),
        h('div', { className: 'bpnd-status' },
          h('span', { className: 'bpnd-status-path', title: path }, path),
          h('span', { className: 'bpnd-status-meta' }, meta.join(' · ')),
        ),
      )
    }

    /** The PDF worker travels in the bundle as base64 and starts from a blob URL. */
    let pdfWorkerReady = false

    function ensurePdfWorker() {
      if (pdfWorkerReady) return
      pdfWorkerReady = true
      const binary = atob(PDF_WORKER_BASE64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(
        new Blob([bytes], { type: 'text/javascript' }),
      )
    }

    /** PDF preview: pdf.js renders every page into its own canvas. */
    function PdfView({ sessionId, path, remote, t, signal }) {
      const [status, setStatus] = useState('loading')
      const [error, setError] = useState('')
      const [pages, setPages] = useState(0)
      const [scale, setScale] = useState(1.2)
      const [bytes, setBytes] = useState(undefined)
      const hostRef = useRef(null)
      const docRef = useRef(null)

      useEffect(() => {
        let alive = true
        let doc
        setStatus('loading')
        setError('')
        setPages(0)
        setBytes(undefined)
        docRef.current = null
        void (async () => {
          const data = await readImageBytesWhenConnected(remote, sessionId, path, signal)
          if (!alive) return
          if (data.tooLarge === true) {
            setStatus('tooLarge')
            return
          }
          if (data.error !== undefined) {
            setError(data.code === 'workspace-file/not-found' ? 'notFound' : 'readFailed')
            setStatus('error')
            return
          }
          ensurePdfWorker()
          try {
            doc = await pdfjs.getDocument({ data: data.bytes, isEvalSupported: false }).promise
            if (!alive) {
              void doc.destroy()
              return
            }
            docRef.current = doc
            setBytes(data.size)
            setPages(doc.numPages)
            setStatus('ready')
          } catch (cause) {
            if (!alive) return
            setError(String(cause?.message ?? cause) || 'readFailed')
            setStatus('error')
          }
        })()
        return () => {
          alive = false
          docRef.current = null
          if (doc !== undefined) void doc.destroy()
        }
      }, [remote, sessionId, path, signal, t])

      // Redraw the whole document whenever the zoom changes: the pages share a
      // single scale, and a canvas per page keeps scrolling cheap.
      useEffect(() => {
        if (status !== 'ready') return undefined
        const host = hostRef.current
        const doc = docRef.current
        if (host === null || doc === null) return undefined
        let cancelled = false
        host.textContent = ''
        void (async () => {
          for (let number = 1; number <= doc.numPages; number += 1) {
            if (cancelled) return
            const page = await doc.getPage(number)
            const viewport = page.getViewport({ scale })
            const canvas = document.createElement('canvas')
            canvas.className = 'bpnd-pdf-page'
            canvas.width = Math.max(1, Math.floor(viewport.width))
            canvas.height = Math.max(1, Math.floor(viewport.height))
            host.appendChild(canvas)
            const context = canvas.getContext('2d')
            if (context === null) return
            await page.render({ canvasContext: context, viewport }).promise
            page.cleanup()
          }
        })()
        return () => { cancelled = true }
      }, [status, scale, pages])

      if (status === 'loading') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice' }, t('loading')))
      }
      if (status === 'tooLarge') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice' }, t('tooLarge')))
      }
      if (status === 'error') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice is-error' }, uiText(t, error)))
      }

      const meta = []
      if (bytes !== undefined) meta.push(formatBytes(bytes))
      if (pages > 0) meta.push(`${pages}`)
      return h('div', { className: 'bpnd-image-body' },
        h('div', { className: 'bpnd-image-tools' },
          h('button', {
            type: 'button', className: 'bpnd-image-tool', title: t('zoomOut'),
            onClick: () => setScale((value) => Math.max(0.2, value / 1.25)),
          }, '\u2212'),
          h('span', { className: 'bpnd-image-zoom' }, `${Math.round(scale * 100)}%`),
          h('button', {
            type: 'button', className: 'bpnd-image-tool', title: t('zoomIn'),
            onClick: () => setScale((value) => Math.min(6, value * 1.25)),
          }, '+'),
          h('button', {
            type: 'button', className: 'bpnd-image-tool', title: '100%',
            onClick: () => setScale(1),
          }, '100%'),
          h('span', { className: 'bpnd-image-zoom' }, `${pages}`),
        ),
        h('div', { className: 'bpnd-image-scroll' },
          h('div', { className: 'bpnd-pdf-host', ref: hostRef })),
        h('div', { className: 'bpnd-status' },
          h('span', { className: 'bpnd-status-path', title: path }, path),
          h('span', { className: 'bpnd-status-meta' }, meta.join(' \u00b7 ')),
        ),
      )
    }

    /** Route images to their own view; everything else uses the text editor. */
    function FileDoc(props) {
      const kind = viewKindOf(props.path)
      if (kind === 'image') return h(ImageView, props)
      if (kind === 'pdf') return h(PdfView, props)
      return h(TextDoc, props)
    }

    function TextDoc({ sessionId, docId, path, active, remote, t, signal, zoom, contentZoom, gotoRequest, onDirtyChange, registerSaver, insertChatRefs, docCache, savePulse, onSaved, onClose }) {
      const [status, setStatus] = useState('loading')
      const [error, setError] = useState('')
      const [encoding, setEncoding] = useState('utf8')
      const [eol, setEol] = useState('lf')
      const [bytes, setBytes] = useState(undefined)
      const [cursor, setCursor] = useState(null)
      const [dirty, setDirty] = useState(false)
      const [saving, setSaving] = useState(false)
      const [saveError, setSaveError] = useState('')
      const [conflict, setConflict] = useState(false)
      const [justSaved, setJustSaved] = useState(false)
      const [selectionAction, setSelectionAction] = useState(null)
      const [addDialog, setAddDialog] = useState(null)
      const [externalNotice, setExternalNotice] = useState(null)
      const [editorMenu, setEditorMenu] = useState(null)
      const editorMenuRef = useRef(null)
      const [canPaste, setCanPaste] = useState(false)

      // The editor's own context menu closes on an outside press or Escape.
      useEffect(() => {
        if (editorMenu === null) return undefined
        const onDown = (event) => {
          if (event.target instanceof Element && event.target.closest('.bpnd-editor-menu') !== null) return
          setEditorMenu(null)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setEditorMenu(null)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [editorMenu])
      // Keep the menu inside the editor viewport, not just inside the window:
      // a right-click near the bottom-right corner of the plugin would
      // otherwise draw the lower items outside the panel and the application.
      useLayoutEffect(() => {
        if (editorMenu === null) return
        const menu = editorMenuRef.current
        const host = cmWrap.current
        if (menu === null || host === null) return
        const hostRect = host.getBoundingClientRect()
        const menuRect = menu.getBoundingClientRect()
        const edge = 4
        const maxLeft = hostRect.width - menuRect.width - edge
        const maxTop = hostRect.height - menuRect.height - edge
        const left = maxLeft < edge ? 0 : Math.max(edge, Math.min(editorMenu.left, maxLeft))
        const top = maxTop < edge ? 0 : Math.max(edge, Math.min(editorMenu.top, maxTop))
        if (left !== editorMenu.left || top !== editorMenu.top) {
          setEditorMenu({ ...editorMenu, left, top })
        }
      }, [editorMenu])
      const kind = viewKindOf(path)
      useAttachedRoots()
      const attachedAccess = attachedRootForPath(path)
      const readOnly = attachedAccess !== undefined && attachedAccess.root.writable !== true
      const isCsv = CSV_EXTENSIONS.has(extensionOf(path))
      const canPreview = kind === 'markdown' || kind === 'html' || isCsv
      const [mode, setMode] = useState(kind === 'markdown' ? 'preview' : 'source')
      const effectiveMode = canPreview ? mode : 'source'
      const [previewText, setPreviewText] = useState('')
      const [findOpen, setFindOpen] = useState(false)
      const [findReplaceOpen, setFindReplaceOpen] = useState(false)
      const [findQuery, setFindQuery] = useState('')
      const [findReplaceText, setFindReplaceText] = useState('')
      const [findCase, setFindCase] = useState(false)
      const [findWhole, setFindWhole] = useState(false)
      const [findRegex, setFindRegex] = useState(false)
      const [findStats, setFindStats] = useState({ total: 0, index: 0, capped: false })
      const [findRevision, setFindRevision] = useState(0)
      const [lintItems, setLintItems] = useState([])
      const [lintPanelOpen, setLintPanelOpen] = useState(false)
      const [lintActive, setLintActive] = useState(-1)
      const [problemsHeight, setProblemsHeight] = useState(null)
      const container = useRef(null)
      const cmWrap = useRef(null)
      const viewRef = useRef(null)
      const readOnlyCompartment = useRef(new Compartment()).current
      const tRef = useRef(t)
      tRef.current = t
      const savedDocRef = useRef(undefined)
      const restoreRef = useRef(undefined)
      const pulseSeqRef = useRef(savePulse?.seq ?? 0)
      const reconcileTimer = useRef(undefined)
      const cacheTimer = useRef(undefined)
      const lintSignatureRef = useRef('')
      /** Text carried by the current drag, restored when the browser moves it. */
      const dragRef = useRef(null)
      const lintActiveRef = useRef(-1)
      const problemsRef = useRef(null)
      /** Sequence of the chat link this document already jumped to. */
      const gotoHandledRef = useRef(-1)
      const problemsPanelRef = useRef(null)
      const findInputRef = useRef(null)
      const findOpenRef = useRef(false)
      const findHandlers = useRef({ open: () => {}, toggle: () => {}, step: () => {}, close: () => {} })
      const findStateRef = useRef({ query: '', replace: '', caseSensitive: false, wholeWord: false, regexp: false })
      const saveRef = useRef(null)
      const hashRef = useRef('')
      const textRef = useRef('')
      const loadedRef = useRef(false)
      const dirtyRef = useRef(false)
      const savingRef = useRef(false)
      const suppressDirty = useRef(false)
      const alive = useRef(true)
      const pathRef = useRef(path)
      const zoomRef = useRef(zoom)
      const contentZoomRef = useRef(contentZoom)
      const encodingRef = useRef(encoding)
      const eolRef = useRef(eol)
      const bytesRef = useRef(bytes)
      /** Remote modification time the loaded buffer was read at, for change polling. */
      const mtimeRef = useRef(undefined)
      const externalNoticeRef = useRef(externalNotice)
      const dirtyListener = useRef(onDirtyChange)
      pathRef.current = path
      zoomRef.current = zoom
      contentZoomRef.current = contentZoom
      encodingRef.current = encoding
      eolRef.current = eol
      bytesRef.current = bytes
      externalNoticeRef.current = externalNotice
      dirtyListener.current = onDirtyChange
      findOpenRef.current = findOpen
      findStateRef.current = {
        query: findQuery,
        replace: findReplaceText,
        caseSensitive: findCase,
        wholeWord: findWhole,
        regexp: findRegex,
      }

      const previewHtml = useMemo(() => (
        kind === 'markdown' && effectiveMode === 'preview' ? renderMarkdown(previewText) : ''
      ), [kind, effectiveMode, previewText])

      /**
       * Dirty means "differs from the last loaded/saved text", not "was edited
       * at least once". The baseline is the CodeMirror Text at load/save/reload;
       * a manual revert or undo back to it clears the marker.
       */
      const reconcileDirty = useCallback(() => {
        const view = viewRef.current
        const baseline = savedDocRef.current
        if (view === null || baseline === undefined || !dirtyRef.current) return
        const doc = view.state.doc
        if (doc.length !== baseline.length) return
        if (!doc.eq(baseline)) return
        dirtyRef.current = false
        setDirty(false)
        dirtyListener.current?.(docId, false)
      }, [docId])

      const scheduleReconcile = useCallback(() => {
        if (reconcileTimer.current !== undefined) clearTimeout(reconcileTimer.current)
        reconcileTimer.current = setTimeout(() => {
          reconcileTimer.current = undefined
          reconcileDirty()
        }, 160)
      }, [reconcileDirty])

      const cacheDirtyBuffer = useCallback((view) => {
        if (docCache === undefined || view === null) return
        if (dirtyRef.current && savedDocRef.current !== undefined) {
          docCache.current.set(docId, {
            dirty: true,
            text: view.state.doc.toString(),
            saved: savedDocRef.current,
            hash: hashRef.current,
            encoding: encodingRef.current,
            eol: eolRef.current,
            bytes: bytesRef.current,
            selection: view.state.selection,
            scroll: view.scrollDOM.scrollTop,
            notice: externalNoticeRef.current,
          })
        } else {
          docCache.current.delete(docId)
        }
      }, [docId, docCache])

      /** Adopt `doc` as the saved baseline and clear any pending check. */
      const markClean = useCallback((doc) => {
        docCache?.current?.delete(docId)
        savedDocRef.current = doc
        if (reconcileTimer.current !== undefined) {
          clearTimeout(reconcileTimer.current)
          reconcileTimer.current = undefined
        }
        if (dirtyRef.current) {
          dirtyRef.current = false
          setDirty(false)
          dirtyListener.current?.(docId, false)
        }
      }, [docId, docCache])

      const makeFindQuery = useCallback(() => {
        const current = findStateRef.current
        return new SearchQuery({
          search: current.query,
          caseSensitive: current.caseSensitive,
          wholeWord: current.wholeWord,
          regexp: current.regexp,
          replace: current.replace,
        })
      }, [])

      const selectFindMatch = useCallback((match) => {
        const view = viewRef.current
        if (view === null) return
        view.dispatch({
          selection: { anchor: match.from, head: match.to },
          effects: EditorView.scrollIntoView(match.from, { y: 'nearest' }),
          userEvent: 'select.search',
        })
      }, [])

      const nextFindMatch = useCallback((query) => {
        const view = viewRef.current
        if (view === null) return undefined
        const from = view.state.selection.main.to
        const next = query.getCursor(view.state, from).next()
        if (!next.done) return next.value
        const first = query.getCursor(view.state).next()
        return first.done ? undefined : first.value
      }, [])

      const prevFindMatch = useCallback((query) => {
        const view = viewRef.current
        if (view === null) return undefined
        const from = view.state.selection.main.from
        let last
        for (let cursor = query.getCursor(view.state, 0, from);;) {
          const next = cursor.next()
          if (next.done) break
          last = next.value
        }
        if (last !== undefined) return last
        for (let cursor = query.getCursor(view.state);;) {
          const next = cursor.next()
          if (next.done) break
          last = next.value
        }
        return last
      }, [])

      const applyFind = useCallback((selectFirst) => {
        const view = viewRef.current
        if (view === null) return
        const query = makeFindQuery()
        view.dispatch({ effects: setSearchQuery.of(query) })
        if (selectFirst && query.valid && query.search !== '') {
          const selection = view.state.selection.main
          let keep = false
          if (!selection.empty) {
            for (let cursor = query.getCursor(view.state, selection.from, selection.to);;) {
              const next = cursor.next()
              if (next.done) break
              if (next.value.from === selection.from && next.value.to === selection.to) {
                keep = true
                break
              }
            }
          }
          if (!keep) {
            const match = nextFindMatch(query)
            if (match !== undefined) selectFindMatch(match)
          }
        }
        setFindRevision((value) => value + 1)
      }, [makeFindQuery, nextFindMatch, selectFindMatch])

      const stepFind = useCallback((direction) => {
        const view = viewRef.current
        if (view === null) return
        const query = makeFindQuery()
        if (!query.valid || query.search === '') return
        view.dispatch({ effects: setSearchQuery.of(query) })
        const match = direction > 0 ? nextFindMatch(query) : prevFindMatch(query)
        if (match !== undefined) selectFindMatch(match)
        setFindRevision((value) => value + 1)
      }, [makeFindQuery, nextFindMatch, prevFindMatch, selectFindMatch])

      const runReplace = useCallback((all) => {
        const view = viewRef.current
        if (view === null) return
        const query = makeFindQuery()
        if (!query.valid || query.search === '') return
        view.dispatch({ effects: setSearchQuery.of(query) })
        if (all) replaceAll(view)
        else replaceNext(view)
        setFindRevision((value) => value + 1)
      }, [makeFindQuery])

      const openFind = useCallback((withReplace) => {
        const view = viewRef.current
        setFindOpen(true)
        if (withReplace) setFindReplaceOpen(true)
        if (view !== null) {
          const selection = view.state.selection.main
          if (!selection.empty) {
            const text = view.state.sliceDoc(selection.from, selection.to)
            if (text !== '' && text.length <= 200 && !text.includes('\n')) setFindQuery(text)
          }
        }
        requestAnimationFrame(() => {
          const input = findInputRef.current
          if (input !== null) {
            input.focus()
            input.select()
          }
        })
      }, [])

      const closeFind = useCallback(() => {
        setFindOpen(false)
        setFindStats({ total: 0, index: 0, capped: false })
        const view = viewRef.current
        if (view !== null) {
          // The built-in panel is never mounted, so the match highlighting is
          // dropped by clearing the query instead of closing that panel.
          view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '' })) })
          view.focus()
        }
      }, [])

      /** Ctrl/Cmd+F and the toolbar magnifier: open when hidden, hide when open. */
      const toggleFind = useCallback(() => {
        if (findOpenRef.current) closeFind()
        else openFind(false)
      }, [openFind, closeFind])

      /** Show one problem in the editor and keep its list row in view. */
      const revealProblem = useCallback((index, focusEditor = true) => {
        const view = viewRef.current
        const item = lintItems[index]
        if (view === null || item === undefined) return
        lintActiveRef.current = index
        setLintActive(index)
        view.dispatch({
          selection: { anchor: item.from, head: item.to },
          effects: EditorView.scrollIntoView(item.from, { y: 'center' }),
        })
        if (focusEditor) view.focus()
        requestAnimationFrame(() => {
          const list = problemsRef.current
          if (list === null) return
          const row = list.children[index]
          if (row !== undefined) row.scrollIntoView({ block: 'nearest' })
        })
      }, [lintItems])

      /** Step through the problem list with the widget and list arrows. */
      const jumpProblem = useCallback((direction, focusEditor = true) => {
        if (lintItems.length === 0) return
        const current = lintActiveRef.current
        const next = current < 0 || current >= lintItems.length
          ? (direction > 0 ? 0 : lintItems.length - 1)
          : (current + direction + lintItems.length) % lintItems.length
        revealProblem(next, focusEditor)
      }, [lintItems, revealProblem])

      const onProblemsKeyDown = useCallback((event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          jumpProblem(1, false)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          jumpProblem(-1, false)
        } else if (event.key === 'Enter') {
          event.preventDefault()
          revealProblem(Math.max(0, lintActiveRef.current), true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setLintPanelOpen(false)
          viewRef.current?.focus()
        }
      }, [jumpProblem, revealProblem])

      /** Drag the top edge of the problems panel to change its height. */
      const startProblemsResize = useCallback((event) => {
        if (event.button !== 0) return
        const panel = problemsPanelRef.current
        if (panel === null) return
        event.preventDefault()
        const handle = event.currentTarget
        const startY = event.clientY
        const startHeight = panel.getBoundingClientRect().height
        const parentHeight = panel.parentElement?.clientHeight ?? startHeight
        const maxHeight = Math.max(96, parentHeight - 48)
        setProblemsHeight(startHeight)
        document.body.style.userSelect = 'none'
        try { handle.setPointerCapture(event.pointerId) } catch {}
        const move = (moveEvent) => {
          const next = startHeight + (startY - moveEvent.clientY)
          setProblemsHeight(Math.min(maxHeight, Math.max(72, next)))
        }
        const finish = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', finish)
          try { handle.releasePointerCapture(event.pointerId) } catch {}
          document.body.style.userSelect = ''
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', finish)
      }, [])

      // Keep the highlighted row valid while the list changes.
      useEffect(() => {
        if (lintItems.length === 0) {
          if (lintPanelOpen) setLintPanelOpen(false)
          return
        }
        if (lintActiveRef.current >= lintItems.length) {
          const index = lintItems.length - 1
          lintActiveRef.current = index
          setLintActive(index)
        }
      }, [lintItems, lintPanelOpen])

      // Opening the panel hands the keyboard to the list: arrows browse errors.
      useEffect(() => {
        if (!lintPanelOpen) return undefined
        const frame = requestAnimationFrame(() => {
          const list = problemsRef.current
          if (list === null) return
          list.focus()
          const row = list.children[lintActiveRef.current]
          if (row !== undefined) row.scrollIntoView({ block: 'nearest' })
        })
        return () => cancelAnimationFrame(frame)
      }, [lintPanelOpen])

      findHandlers.current = { open: openFind, toggle: toggleFind, step: stepFind, close: closeFind }

      useEffect(() => {
        const view = viewRef.current
        if (!findOpen) {
          // No built-in panel is mounted: hiding it with CSS gave it a zero
          // rectangle, and CodeMirror then treated that rectangle as a covered
          // margin that clipped the scroll box to zero (runaway drag-scroll).
          setFindStats({ total: 0, index: 0, capped: false })
          return undefined
        }
        if (view === null) return undefined
        applyFind(true)
        return undefined
      }, [findOpen, findQuery, findCase, findWhole, findRegex, applyFind])

      useEffect(() => {
        if (!findOpen) return undefined
        const view = viewRef.current
        if (view === null || findQuery === '') {
          setFindStats({ total: 0, index: 0, capped: false })
          return undefined
        }
        const timer = setTimeout(() => {
          const currentView = viewRef.current
          if (currentView === null) return
          const query = makeFindQuery()
          if (!query.valid) {
            setFindStats({ total: 0, index: 0, capped: false })
            return
          }
          let total = 0
          let capped = false
          const matches = []
          for (let cursor = query.getCursor(currentView.state);;) {
            const next = cursor.next()
            if (next.done) break
            total += 1
            if (matches.length < FIND_MATCH_LIMIT) matches.push(next.value)
            else {
              capped = true
              break
            }
          }
          const selection = currentView.state.selection.main
          let index = 0
          for (let position = 0; position < matches.length; position += 1) {
            if (matches[position].from === selection.from && matches[position].to === selection.to) {
              index = position + 1
              break
            }
          }
          setFindStats({ total, index, capped })
        }, 120)
        return () => clearTimeout(timer)
      }, [findOpen, findQuery, findCase, findWhole, findRegex, findRevision, makeFindQuery])

      useEffect(() => {
        if (!findOpen) return undefined
        const frame = requestAnimationFrame(() => {
          const input = findInputRef.current
          if (input !== null) {
            input.focus()
            input.select()
          }
        })
        return () => cancelAnimationFrame(frame)
      }, [findOpen])


      /** Read the whole file as raw bytes and decode it for the editor. */
      const readContent = useCallback(async () => {
        const ssh = parseSshPath(pathRef.current)
        if (ssh !== null) {
          const parts = []
          let offset = 0
          let total
          try {
            for (;;) {
              if (signal?.aborted) return { error: 'readFailed', code: 'request-failed' }
              const result = await sshBridge('fs', {
                id: ssh.connectionId,
                sub: 'read',
                path: ssh.path,
                offset,
                length: PAGE_CHUNK,
              }, sessionId)
              if (!result?.ok) return { error: readErrorValue({ code: result?.code }), code: result?.code }
              let page
              try {
                page = JSON.parse(result.text)
              } catch {
                return { error: 'readFailed', code: 'read-failed' }
              }
              if (typeof page.bytes === 'number') total = page.bytes
              if (total !== undefined && total > EDIT_LIMIT) {
                return { tooLarge: true, code: 'workspace-file/too-large' }
              }
              let data
              try {
                data = page.data
                  ? Uint8Array.from(atob(page.data), (char) => char.charCodeAt(0))
                  : new Uint8Array()
              } catch {
                return { error: 'readFailed', code: 'read-failed' }
              }
              parts.push(data)
              offset += data.length
              if (offset > EDIT_LIMIT) return { tooLarge: true, code: 'workspace-file/too-large' }
              if (page.eof === true || data.length === 0) break
            }
          } catch {
            return { error: 'readFailed', code: 'request-failed' }
          }
          const length = parts.reduce((sum, part) => sum + part.length, 0)
          const combined = new Uint8Array(length)
          let at = 0
          for (const part of parts) {
            combined.set(part, at)
            at += part.length
          }
          const decoded = decodeBytes(combined)
          if (decoded === undefined) return { error: 'notText', code: 'workspace-file/not-text' }
          const text = normalizeNewlines(decoded.text)
          let mtime
          try {
            const info = await sshBridge('fs', { id: ssh.connectionId, sub: 'stat', path: ssh.path }, sessionId)
            if (info?.ok) {
              const value = JSON.parse(info.text)
              if (typeof value?.mtime === 'number') mtime = value.mtime
            }
          } catch { /* mtime is only a change hint */ }
          return {
            text,
            hash: textFingerprint(text),
            encoding: decoded.encoding,
            eol: detectEol(decoded.text),
            bytes: total ?? length,
            mtime,
          }
        }
        if (typeof remote?.workspaceFiles?.readBytes !== 'function') return { error: 'readFailed', code: 'unavailable' }
        const parts = []
        let offset = 0
        let total
        try {
          for (;;) {
            const result = await remote.workspaceFiles.readBytes(
              sessionId,
              pathRef.current,
              { range: { offset, length: PAGE_CHUNK } },
              signal,
            )
            if (!result || result.ok !== true) {
              const error = result?.error ?? { message: 'error' }
              return { error: readErrorValue(error), code: error.code }
            }
            const page = result.value
            if (page === undefined || page === null) return { error: 'readFailed', code: 'read-failed' }
            if (typeof page.bytes === 'number') total = page.bytes
            if (total !== undefined && total > EDIT_LIMIT) {
              return { tooLarge: true, code: 'workspace-file/too-large' }
            }
            const data = asBytes(page.data)
            if (data === undefined) return { error: 'readFailed', code: 'read-failed' }
            parts.push(data)
            offset += data.length
            if (offset > EDIT_LIMIT) return { tooLarge: true, code: 'workspace-file/too-large' }
            if (page.eof === true || data.length === 0
              || (total !== undefined && offset >= total)) break
          }
        } catch (cause) {
          return { error: String(cause?.message ?? cause) || 'readFailed', code: 'request-failed' }
        }
        const length = parts.reduce((sum, part) => sum + part.length, 0)
        const combined = new Uint8Array(length)
        let at = 0
        for (const part of parts) {
          combined.set(part, at)
          at += part.length
        }
        const decoded = decodeBytes(combined)
        if (decoded === undefined) return { error: 'notText', code: 'workspace-file/not-text' }
        const text = normalizeNewlines(decoded.text)
        return {
          text,
          hash: textFingerprint(text),
          encoding: decoded.encoding,
          eol: detectEol(decoded.text),
          bytes: total ?? length,
        }
      }, [remote, sessionId, signal, t])
      const readRef = useRef(readContent)
      readRef.current = readContent

      // Read the whole file as bytes. A rename keeps this component mounted, so
      // the load never depends on the path. A dirty buffer cached by an unmount
      // (a split remounts the left group) wins over the disk version.
      useEffect(() => {
        alive.current = true
        loadedRef.current = false
        const cleanup = () => {
          alive.current = false
          if (reconcileTimer.current !== undefined) {
            clearTimeout(reconcileTimer.current)
            reconcileTimer.current = undefined
          }
        }
        const cached = docCache?.current?.get(docId)
        if (cached !== undefined && cached.dirty === true) {
          textRef.current = cached.text
          setPreviewText(cached.text)
          hashRef.current = cached.hash
          setEncoding(cached.encoding)
          setEol(cached.eol)
          setBytes(cached.bytes)
          dirtyRef.current = true
          setDirty(true)
          if (cached.notice !== null && cached.notice !== undefined) setExternalNotice(cached.notice)
          restoreRef.current = cached
          loadedRef.current = true
          setStatus('ready')
          return cleanup
        }
        restoreRef.current = undefined
        setStatus('loading')
        void (async () => {
          const data = await readRef.current()
          if (!alive.current) return
          if (data.tooLarge === true) {
            setStatus('readonly')
            return
          }
          if (data.error !== undefined) {
            setError(data.error)
            setStatus('error')
            return
          }
          textRef.current = data.text
          setPreviewText(data.text)
          hashRef.current = data.hash
          setEncoding(data.encoding)
          setEol(data.eol)
          setBytes(data.bytes)
          if (typeof data.mtime === 'number') mtimeRef.current = data.mtime
          loadedRef.current = true
          setStatus('ready')
        })()
        return cleanup
        // The session is the only input that replaces the buffer; a path change
        // is a rename and must keep the edited text and undo history.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [sessionId])

      // A restored SSH document may mount before its connection is back: retry
      // the initial read for a couple of minutes instead of staying in error.
      useEffect(() => {
        if (status !== 'error' || parseSshPath(path) === null) return undefined
        let attempts = 0
        let cancelled = false
        const timer = window.setInterval(async () => {
          attempts += 1
          if (attempts > 40) {
            window.clearInterval(timer)
            return
          }
          const data = await readRef.current()
          if (cancelled || !alive.current || data.error !== undefined || data.tooLarge === true) return
          window.clearInterval(timer)
          textRef.current = data.text
          setPreviewText(data.text)
          hashRef.current = data.hash
          setEncoding(data.encoding)
          setEol(data.eol)
          setBytes(data.bytes)
          if (typeof data.mtime === 'number') mtimeRef.current = data.mtime
          loadedRef.current = true
          setStatus('ready')
        }, 3000)
        return () => {
          cancelled = true
          window.clearInterval(timer)
        }
      }, [status, path])

      /** Position the floating "Add to Chat" button at the live selection. */
      const refreshSelection = useCallback((view) => {
        if (view === null || !view.hasFocus) {
          setSelectionAction(null)
          return
        }
        const range = view.state.selection.main
        if (range.empty) {
          setSelectionAction(null)
          return
        }
        const wrap = cmWrap.current
        if (wrap === null) {
          setSelectionAction(null)
          return
        }
        let start
        try {
          start = view.coordsAtPos(range.from)
        } catch {
          start = null
        }
        if (start === null) {
          setSelectionAction(null)
          return
        }
        const rect = wrap.getBoundingClientRect()
        const line = view.defaultLineHeight || BASE_PX * (zoomRef.current ?? 1) * BASE_SCALE * (contentZoomRef.current ?? 1)
        const gap = Math.round(line * 2.2)
        const maxLeft = Math.max(4, rect.width - Math.round(line * 9))
        const left = Math.max(4, Math.min(start.left - rect.left, maxLeft))
        const preferred = start.top - rect.top > gap + 6 ? start.top - rect.top - gap : start.bottom - rect.top + 6
        const top = Math.max(4, Math.min(preferred, rect.height - gap))
        setSelectionAction({ left, top })
      }, [])

      // One editor per ready document. The keymap holds Ctrl/Cmd+S.
      useEffect(() => {
        if (status !== 'ready' || container.current === null) return undefined
        const themeCompartment = new Compartment()
        const themeExtensions = () => [
          editorTheme(isDarkTheme()),
          syntaxHighlighting(syntaxStyleFor(path, isDarkTheme())),
        ]
        const updateListener = EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            if (suppressDirty.current) suppressDirty.current = false
            // A copy drag out of the editor is undone in the dragend handler;
            // its transient removal must not mark the document dirty.
            else if (dragRef.current !== null && dragRef.current.internal === false) {
              scheduleReconcile()
            }
            else {
              if (!dirtyRef.current) {
                dirtyRef.current = true
                setDirty(true)
                dirtyListener.current?.(docId, true)
              }
              scheduleReconcile()
            }
            if (cacheTimer.current !== undefined) clearTimeout(cacheTimer.current)
            cacheTimer.current = setTimeout(() => {
              cacheTimer.current = undefined
              if (viewRef.current !== null) cacheDirtyBuffer(viewRef.current)
            }, 220)
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head
            const line = update.state.doc.lineAt(head)
            setCursor({ line: line.number, column: head - line.from + 1 })
            refreshSelection(update.view)
            if (findOpenRef.current) setFindRevision((value) => value + 1)
          }
          // The linter publishes its diagnostics in a transaction; the list
          // reaches the status bar and the problems panel without polling.
          const diagnosticsChanged = update.transactions.some(
            (transaction) => transaction.effects.some((effect) => effect.is(setDiagnosticsEffect)),
          )
          if (update.docChanged || diagnosticsChanged) {
            const items = lintItemsOf(update.state)
            const signature = items
              .map((item) => `${item.from}:${item.to}:${item.line}:${item.message}`)
              .join('|')
            if (signature !== lintSignatureRef.current) {
              lintSignatureRef.current = signature
              setLintItems(items)
            }
          }
        })
        const view = new EditorView({
          state: EditorState.create({
            doc: textRef.current,
            extensions: [
              lineNumbers(),
              highlightActiveLineGutter(),
              codeFolding({ placeholderText: '\u2026' }),
              foldGutter({ markerDOM: (open) => foldMarker(open, t) }),
              indentGuides,
              highlightSpecialChars(),
              history(),
              drawSelection(),
              dropCursor(),
              indentOnInput(),
              bracketMatching(),
              closeBrackets(),
              rectangularSelection(),
              highlightActiveLine(),
              highlightSelectionMatches(),
              EditorState.allowMultipleSelections.of(true),
              EditorView.domEventHandlers({
                contextmenu: (event, view) => {
                  const host = cmWrap.current
                  if (host === null) return false
                  event.preventDefault()
                  const rect = host.getBoundingClientRect()
                  setEditorMenu({
                    left: event.clientX - rect.left,
                    top: event.clientY - rect.top,
                  })
                  // Paste only makes sense when the clipboard holds text; a
                  // denied read leaves the item enabled, since the state is
                  // then unknown rather than empty.
                  setCanPaste(false)
                  void navigator.clipboard?.readText()
                    .then((text) => { if (text !== '') setCanPaste(true) })
                    .catch(() => { setCanPaste(true) })
                  return true
                },
                blur: (_event, view) => {
                  setSelectionAction(null)
                  reconcileDirty()
                  cacheDirtyBuffer(view)
                  return false
                },
                dragstart: (event, view) => {
                  const range = view.state.selection.main
                  dragRef.current = range.empty
                    ? null
                    : {
                      from: range.from,
                      to: range.to,
                      text: view.state.sliceDoc(range.from, range.to),
                      internal: false,
                    }
                  return false
                },
                drop: () => {
                  if (dragRef.current !== null) dragRef.current.internal = true
                  return false
                },
                dragend: (event, view) => {
                  const drag = dragRef.current
                  dragRef.current = null
                  if (drag === null || drag.internal) return false
                  // A drop into another editable is a native move: the browser
                  // removes the dragged text from the document. Put it back so
                  // the gesture behaves as a copy for the chat composer.
                  const doc = view.state.doc
                  const intact = doc.length >= drag.to &&
                    doc.sliceString(drag.from, drag.to) === drag.text
                  if (intact) return false
                  const insertAt = Math.min(drag.from, doc.length)
                  suppressDirty.current = true
                  view.dispatch({
                    changes: { from: insertAt, insert: drag.text },
                    selection: { anchor: insertAt, head: insertAt + drag.text.length },
                  })
                  return false
                },
              }),
              search({
                top: true,
                createPanel: () => {
                  // The visible find UI is React; this panel only makes the
                  // search state "open" so CodeMirror paints the match marks.
                  const dom = document.createElement('div')
                  dom.className = 'bpnd-find-panel'
                  dom.style.display = 'none'
                  return { dom }
                },
              }),
              keymap.of([
                { key: 'Mod-f', preventDefault: true, run: () => { findHandlers.current.toggle(); return true } },
                { key: 'Mod-h', preventDefault: true, run: () => { findHandlers.current.open(true); return true } },
                { key: 'F3', preventDefault: true, run: () => { findHandlers.current.step(1); return true } },
                { key: 'Shift-F3', preventDefault: true, run: () => { findHandlers.current.step(-1); return true } },
                { key: 'Escape', run: () => { if (!findOpenRef.current) return false; findHandlers.current.close(); return true } },
                { key: 'Mod-s', preventDefault: true, run: () => { void saveRef.current?.(); return true } },
                indentWithTab,
                ...closeBracketsKeymap,
                ...defaultKeymap,
                ...historyKeymap,
              ...foldKeymap,
              ]),
              languageExtension(pathRef.current),
              ...lintExtensions(pathRef.current, (key) => tRef.current(key)),
              themeCompartment.of(themeExtensions()),
              readOnlyCompartment.of(readOnly
                ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
                : []),
              updateListener,
            ],
          }),
          parent: container.current,
        })
        viewRef.current = view
        const restore = restoreRef.current
        restoreRef.current = undefined
        savedDocRef.current = restore?.saved ?? view.state.doc
        if (restore !== undefined) {
          dirtyRef.current = true
          setDirty(true)
          if (restore.selection !== undefined) view.dispatch({ selection: restore.selection })
          if (typeof restore.scroll === 'number') {
            requestAnimationFrame(() => {
              if (viewRef.current === view) view.scrollDOM.scrollTop = restore.scroll
            })
          }
        }
        if (reconcileTimer.current !== undefined) {
          clearTimeout(reconcileTimer.current)
          reconcileTimer.current = undefined
        }
        if (cacheTimer.current !== undefined) {
          clearTimeout(cacheTimer.current)
          cacheTimer.current = undefined
        }
        const onScroll = () => setSelectionAction(null)
        view.scrollDOM.addEventListener('scroll', onScroll, { passive: true })
        const observer = new MutationObserver(() => {
          view.dispatch({ effects: themeCompartment.reconfigure(themeExtensions()) })
        })
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] })
        return () => {
          observer.disconnect()
          view.scrollDOM.removeEventListener('scroll', onScroll)
          if (cacheTimer.current !== undefined) {
            clearTimeout(cacheTimer.current)
            cacheTimer.current = undefined
          }
          cacheDirtyBuffer(view)
          view.destroy()
          viewRef.current = null
        }
      }, [status, refreshSelection, scheduleReconcile, reconcileDirty, cacheDirtyBuffer])

      // Toggling write access on the attached root immediately updates open
      // documents: read-only roots cannot be edited, writable ones can.
      useEffect(() => {
        const view = viewRef.current
        if (view === null) return
        view.dispatch({
          effects: readOnlyCompartment.reconfigure(readOnly
            ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
            : []),
        })
      }, [readOnly, readOnlyCompartment])

      // Another area saved the same file: refresh clean copies in place; a dirty
      // copy keeps its buffer and offers an explicit reload.
      useEffect(() => {
        if (savePulse === null || savePulse.seq <= pulseSeqRef.current) return
        if (savePulse.docId === docId || savePulse.path !== pathRef.current) return
        if (status !== 'ready') return
        const view = viewRef.current
        if (view === null) return
        pulseSeqRef.current = savePulse.seq
        if (dirtyRef.current) {
        setExternalNotice({ kind: 'changed', text: 'savedElsewhere' })
          return
        }
        if (typeof savePulse.hash === 'string') hashRef.current = savePulse.hash
        if (typeof savePulse.encoding === 'string') setEncoding(savePulse.encoding)
        if (typeof savePulse.eol === 'string') setEol(savePulse.eol)
        if (typeof savePulse.bytes === 'number') setBytes(savePulse.bytes)
        if (view.state.doc.toString() !== savePulse.text) {
          const scrollTop = view.scrollDOM.scrollTop
          const selection = view.state.selection.main
          const anchor = Math.min(selection.anchor, savePulse.text.length)
          const head = Math.min(selection.head, savePulse.text.length)
          suppressDirty.current = true
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: savePulse.text },
            selection: { anchor, head },
          })
          requestAnimationFrame(() => {
            if (viewRef.current === view) view.scrollDOM.scrollTop = scrollTop
          })
        }
        setPreviewText(savePulse.text)
        markClean(view.state.doc)
        setExternalNotice(null)
      }, [savePulse, status, docId, t, markClean])

      // A `#L` target from the chat: once this document is loaded and visible,
      // put the caret on the line and scroll it into view. A Markdown/HTML file
      // that opened in Preview switches to Source only for a real line target,
      // or the line would be hidden. The target is handled once: `effectiveMode`
      // is a dependency, so re-running the effect made every later switch back
      // to Preview flip the document to Source again.
      useEffect(() => {
        if (!active || gotoRequest === undefined) return
        const seq = gotoRequest.seq ?? -1
        if (gotoHandledRef.current === seq) return
        if (canPreview && effectiveMode !== 'source' && gotoRequest.line > 1) {
          setMode('source')
          return
        }
        if (status !== 'ready') return
        const view = viewRef.current
        if (view === null) return
        const lineNumber = Math.min(Math.max(1, gotoRequest.line), view.state.doc.lines)
        const line = view.state.doc.line(lineNumber)
        const column = Math.min(Math.max(1, gotoRequest.column ?? 1), line.length + 1)
        const pos = line.from + column - 1
        gotoHandledRef.current = seq
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: 'center' }),
        })
        view.focus()
      }, [gotoRequest, active, status, canPreview, effectiveMode])

      // A hidden editor cannot measure itself; zoom changes move the selection,
      // so remeasure and reposition the floating action as well.
      useEffect(() => {
        if (!active) {
          setSelectionAction(null)
          return undefined
        }
        const view = viewRef.current
        if (view === null) return undefined
        const frame = requestAnimationFrame(() => {
          view.requestMeasure()
          refreshSelection(view)
        })
        return () => cancelAnimationFrame(frame)
      }, [active, status, zoom, refreshSelection])

      const save = useCallback(async (force) => {
        const view = viewRef.current
        if (view === null || savingRef.current) return false
        if (readOnly) {
          setSaveError('readOnly')
          return false
        }
        const savedDoc = view.state.doc
        const savedText = savedDoc.toString()
        savingRef.current = true
        setSaving(true)
        setSaveError('')
        try {
          const ssh = parseSshPath(path)
          let response
          if (ssh !== null) {
            const result = await sshBridge('fs', {
              id: ssh.connectionId,
              sub: 'write',
              path: ssh.path,
              content: savedText,
              expectedHash: hashRef.current,
              force: force === true,
            }, sessionId)
            response = result?.ok === true
              ? { ok: true, text: result.text }
              : { ok: false, code: result?.code }
          } else {
            response = await runFileAction(remote, sessionId, {
              action: 'write',
              path,
              content: savedText,
              expectedHash: hashRef.current,
              force: force === true,
            })
          }
          if (!alive.current) return false
          if (!response.ok) {
            if (response.code === 'conflict') setConflict(true)
          else setSaveError(saveErrorKey(response.code))
            return false
          }
          let data
          try {
            data = JSON.parse(response.text)
          } catch {
            data = undefined
          }
          if (data !== undefined) {
            if (typeof data.hash === 'string') hashRef.current = data.hash
            if (typeof data.bytes === 'number') setBytes(data.bytes)
            if (typeof data.encoding === 'string') setEncoding(data.encoding)
            if (typeof data.eol === 'string') setEol(data.eol)
          }
          savedDocRef.current = savedDoc
          if (reconcileTimer.current !== undefined) {
            clearTimeout(reconcileTimer.current)
            reconcileTimer.current = undefined
          }
          const currentDoc = view.state.doc
          const clean = currentDoc.length === savedDoc.length && currentDoc.eq(savedDoc)
          if (clean) {
            if (dirtyRef.current) {
              dirtyRef.current = false
              setDirty(false)
              dirtyListener.current?.(docId, false)
            }
          } else if (!dirtyRef.current) {
            // The user kept typing while the write was in flight: the saved
            // baseline is the sent text, the newer buffer is still dirty.
            dirtyRef.current = true
            setDirty(true)
            dirtyListener.current?.(docId, true)
          }
          setConflict(false)
          setJustSaved(true)
          setExternalNotice(null)
          onSaved?.({
            docId,
            path,
            text: savedText,
            hash: typeof data?.hash === 'string' ? data.hash : textFingerprint(savedText),
            encoding: typeof data?.encoding === 'string' ? data.encoding : encodingRef.current,
            eol: typeof data?.eol === 'string' ? data.eol : eolRef.current,
            bytes: typeof data?.bytes === 'number' ? data.bytes : bytesRef.current,
          })
          return true
        } finally {
          savingRef.current = false
          if (alive.current) setSaving(false)
        }
      }, [path, remote, sessionId, t, docId, onSaved, readOnly])
      saveRef.current = save

      /** Insert one selection reference as a native composer chip. */
      const pushReference = useCallback((info) => {
        // An SSH selection travels as the clickable resource address with the
        // range as its `#L…` fragment; the local path keeps the `@path#L…` token
        // that the core file source understands.
        const ssh = parseSshPath(info.path)
        const address = ssh === null ? null : sshAddressOf(`${ssh.connectionId}`, `${ssh.path}#${info.range ?? ''}`)
        const reference = {
          // A dedicated source serializes the full range to the model; the
          // core file source would send only the path.
          source: 'bpnd-ide',
          ref: address ?? info.token,
          label: info.label,
          appearance: 'file',
          clipboardText: address ?? info.token,
        }
        const ok = typeof insertChatRefs === 'function' ? insertChatRefs(sessionId, [reference]) : false
        if (!ok) {
        setSaveError('chatUnavailable')
          return false
        }
        setSelectionAction(null)
        setAddDialog(null)
        setSaveError('')
        return true
      }, [insertChatRefs, sessionId, t])

      const addSelectionToChat = useCallback(() => {
        const view = viewRef.current
        if (view === null) return
        const info = selectionReference(view.state, pathRef.current)
        if (info === undefined) {
          setSelectionAction(null)
          return
        }
        if (dirtyRef.current) {
          setAddDialog({ ...info, busy: false })
          return
        }
        pushReference(info)
      }, [pushReference])

      const saveAndAdd = useCallback(async () => {
        const dialog = addDialog
        if (dialog === null || dialog.busy) return
        setAddDialog({ ...dialog, busy: true })
        const saved = await save()
        if (!saved) {
          setAddDialog(null)
          return
        }
        pushReference(dialog)
      }, [addDialog, save, pushReference])

      const switchToPreview = useCallback(() => {
        if (!canPreview) return
        const view = viewRef.current
        if (view !== null) setPreviewText(view.state.doc.toString())
        setSelectionAction(null)
        setMode('preview')
      }, [canPreview])

      const switchToSource = useCallback(() => {
        setMode('source')
        const view = viewRef.current
        if (view !== null) requestAnimationFrame(() => view.requestMeasure())
      }, [])

      // Replacement for a dirty buffer on disk: hash and line endings reset.
      const reload = useCallback(async () => {
        const data = await readContent()
        if (data.error !== undefined) {
          setConflict(false)
          setSaveError(data.error)
          return
        }
        if (data.tooLarge === true) {
          setConflict(false)
          setSaveError('editorTooLarge')
          return
        }
        hashRef.current = data.hash
        setEncoding(data.encoding)
        setEol(data.eol)
        setBytes(data.bytes)
        if (typeof data.mtime === 'number') mtimeRef.current = data.mtime
        setPreviewText(data.text)
        const view = viewRef.current
        if (view !== null && view.state.doc.toString() !== data.text) {
          suppressDirty.current = true
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: data.text } })
        }
        if (view !== null) {
          markClean(view.state.doc)
        } else {
          dirtyRef.current = false
          setDirty(false)
          dirtyListener.current?.(docId, false)
        }
        setConflict(false)
        setSaveError('')
        setExternalNotice(null)
      }, [path, readContent, markClean])

      // The panel saves this buffer before closing the tab.
      useEffect(() => {
        registerSaver(docId, save)
        return () => registerSaver(docId, null)
      }, [docId, path, save, registerSaver])

      /** Pull the disk version when the open file changes outside the panel. */
      const syncFromDisk = useCallback(async () => {
        const view = viewRef.current
        if (view === null || savingRef.current || status !== 'ready') return
        const data = await readContent()
        if (!alive.current || viewRef.current !== view) return
        if (data.tooLarge === true) {
          setExternalNotice({ kind: 'error', text: 'editorTooLarge' })
          return
        }
        if (data.error !== undefined) {
          setExternalNotice({
            kind: data.code === 'workspace-file/not-found' ? 'deleted' : 'error',
            text: data.code === 'workspace-file/not-found' ? 'externalDeleted' : data.error,
          })
          return
        }
        const current = view.state.doc.toString()
        if (current === data.text) {
          markClean(view.state.doc)
          hashRef.current = data.hash
          setEncoding(data.encoding)
          setEol(data.eol)
          setBytes(data.bytes)
          if (typeof data.mtime === 'number') mtimeRef.current = data.mtime
          setPreviewText(data.text)
          setExternalNotice(null)
          return
        }
        if (dirtyRef.current) {
          setExternalNotice({ kind: 'changed', text: 'externalChanged' })
          return
        }
        // The buffer is clean: replace it in place, keeping the caret and scroll.
        const head = Math.min(view.state.selection.main.head, data.text.length)
        const scrollTop = view.scrollDOM.scrollTop
        suppressDirty.current = true
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: data.text },
          selection: { anchor: head },
        })
        requestAnimationFrame(() => {
          if (viewRef.current === view) view.scrollDOM.scrollTop = scrollTop
        })
        markClean(view.state.doc)
        hashRef.current = data.hash
        setEncoding(data.encoding)
        setEol(data.eol)
        setBytes(data.bytes)
        if (typeof data.mtime === 'number') mtimeRef.current = data.mtime
        setPreviewText(data.text)
        setExternalNotice(null)
      }, [readContent, status, t, markClean])
      const syncRef = useRef(syncFromDisk)
      syncRef.current = syncFromDisk

      // SFTP has no change feed, so a remote document polls its stat and reuses
      // the local sync path: a clean buffer picks the new text up in place, a
      // dirty one gets the reload banner instead of losing its edits.
      useEffect(() => {
        if (status !== 'ready') return undefined
        const ssh = parseSshPath(path)
        if (ssh === null) return undefined
        let cancelled = false
        const tick = async () => {
          if (document.visibilityState === 'hidden') return
          const result = await sshBridge('fs', { id: ssh.connectionId, sub: 'stat', path: ssh.path }, sessionId)
          if (cancelled || !result?.ok) return
          let value
          try {
            value = JSON.parse(result.text)
          } catch {
            return
          }
          if (typeof value?.mtime !== 'number' || value.mtime === mtimeRef.current) return
          mtimeRef.current = value.mtime
          await syncRef.current?.()
        }
        const timer = window.setInterval(() => { void tick() }, 5000)
        const onVisible = () => {
          if (document.visibilityState === 'visible') void tick()
        }
        document.addEventListener('visibilitychange', onVisible)
        window.addEventListener('focus', onVisible)
        return () => {
          cancelled = true
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
          window.removeEventListener('focus', onVisible)
        }
      }, [status, path, sessionId])

      // One watcher per open document: external edits show up without reopening
      // the tab, and a dirty buffer keeps its content with a reload banner.
      useEffect(() => {
        setExternalNotice(null)
      }, [path])

      useEffect(() => {
        if (status !== 'ready') return undefined
        // The local workspace watcher cannot follow a remote SSH path.
        if (parseSshPath(path) !== null) return undefined
        const changes = remote?.workspaceFiles?.changes
        if (typeof changes !== 'function') return undefined
        const controller = new AbortController()
        let timer
        const schedule = () => {
          clearTimeout(timer)
          timer = setTimeout(() => { void syncRef.current?.() }, 150)
        }
        void (async () => {
          try {
            for await (const frame of changes(sessionId, path, controller.signal)) {
              if (controller.signal.aborted) return
              if (frame === null || frame === undefined || frame.kind !== 'change') continue
              if (frame.change?.absent === true) {
        setExternalNotice({ kind: 'deleted', text: 'externalDeleted' })
              } else {
                schedule()
              }
            }
          } catch (error) {
            if (!controller.signal.aborted) console.warn('[bpnd-ide] file watch unavailable', path, error)
          }
        })()
        return () => {
          controller.abort()
          clearTimeout(timer)
        }
      }, [status, sessionId, remote, path, t])

      useEffect(() => {
        if (!justSaved) return undefined
        const timer = setTimeout(() => setJustSaved(false), 1600)
        return () => clearTimeout(timer)
      }, [justSaved])

      // Esc hides the floating action; the add dialog closes the same way.
      useEffect(() => {
        if (selectionAction === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setSelectionAction(null)
        }
        document.addEventListener('keydown', onKey, true)
        return () => { document.removeEventListener('keydown', onKey, true) }
      }, [selectionAction])

      useEffect(() => {
        if (addDialog === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !addDialog.busy) setAddDialog(null)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [addDialog])

      useEffect(() => {
        if (!conflict) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setConflict(false)
        }
        document.addEventListener('keydown', onKey)
        return () => { document.removeEventListener('keydown', onKey) }
      }, [conflict])

      // Diagnostics are produced with the dictionary of the active language:
      // re-run the linter after a language switch so messages follow the UI.
      useEffect(() => {
        const view = viewRef.current
        if (view !== null) forceLinting(view)
      }, [t])

      if (status === 'error') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice is-error' }, uiText(t, error === '' ? 'readFailed' : error)),
          h('div', { className: 'bpnd-notice-sub' }, path))
      }
      if (status === 'loading') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice' }, t('loading')))
      }
      if (status === 'readonly') {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-readonly-note' }, t('editorTooLarge')),
          h(PagedView, { sessionId, path, remote, t, signal }))
      }

      const meta = []
      if (cursor !== null) meta.push(`Ln ${cursor.line}, Col ${cursor.column}`)
      meta.push(ENCODING_LABELS[encoding] ?? encoding, EOL_LABELS[eol] ?? eol)
      if (dirty) meta.push(t('unsaved'))
      else if (justSaved) meta.push(t('saved'))
      if (saving) meta.push(t('saving'))
      if (readOnly) meta.push(t('readOnly'))
      if (bytes !== undefined) meta.push(formatBytes(bytes))

      const findInvalid = findRegex && findQuery !== '' && !makeFindQuery().valid
      const findCountText = findQuery === ''
        ? ''
        : findStats.total === 0
          ? t('noResults')
          : `${findStats.index} / ${findStats.total}${findStats.capped ? '+' : ''}`
      const findView = findOpen
        ? h('div', { className: 'bpnd-find', role: 'search' },
          h('div', { className: 'bpnd-find-row' },
            h('button', {
              type: 'button',
              className: 'bpnd-find-btn bpnd-find-gutter',
              title: t('toggleReplace'),
              'aria-label': t('toggleReplace'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => setFindReplaceOpen((value) => !value),
            }, h(FindChevronIcon, { open: findReplaceOpen })),
            h('input', {
              ref: findInputRef,
              className: 'bpnd-find-input',
              type: 'text',
              value: findQuery,
              placeholder: t('findPlaceholder'),
              'aria-label': t('findPlaceholder'),
              onChange: (event) => setFindQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  stepFind(event.shiftKey ? -1 : 1)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeFind()
                } else if (event.key === 'F3') {
                  event.preventDefault()
                  stepFind(event.shiftKey ? -1 : 1)
                } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
                  event.preventDefault()
                  closeFind()
                }
              },
            }),
            h('div', { className: 'bpnd-find-controls' },
            h('span', { className: 'bpnd-find-count', 'aria-live': 'polite' }, findCountText),
            h('button', {
              type: 'button',
              className: 'bpnd-find-btn' + (findCase ? ' is-active' : ''),
              title: t('matchCase'),
              'aria-label': t('matchCase'),
              'aria-pressed': findCase,
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => setFindCase((value) => !value),
            }, 'Aa'),
            h('button', {
              type: 'button',
              className: 'bpnd-find-btn' + (findWhole ? ' is-active' : ''),
              title: t('wholeWord'),
              'aria-label': t('wholeWord'),
              'aria-pressed': findWhole,
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => setFindWhole((value) => !value),
            }, 'ab'),
            h('button', {
              type: 'button',
              className: 'bpnd-find-btn' + (findRegex ? ' is-active' : '') + (findInvalid ? ' is-invalid' : ''),
              title: t('useRegex'),
              'aria-label': t('useRegex'),
              'aria-pressed': findRegex,
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => setFindRegex((value) => !value),
            }, '.*'),
            h('button', {
              type: 'button', className: 'bpnd-find-btn',
              title: t('previousMatch'), 'aria-label': t('previousMatch'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => stepFind(-1),
            }, h(FindArrowIcon, null)),
            h('button', {
              type: 'button', className: 'bpnd-find-btn',
              title: t('nextMatch'), 'aria-label': t('nextMatch'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => stepFind(1),
            }, h(FindArrowIcon, { down: true })),
            h('button', {
              type: 'button', className: 'bpnd-find-btn',
              title: t('closeFind'), 'aria-label': t('closeFind'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: closeFind,
            }, h(FindCloseIcon, null)),
            ),
          ),
          findReplaceOpen ? h('div', { className: 'bpnd-find-row' },
            h('span', { className: 'bpnd-find-gutter' }),
            h('input', {
              className: 'bpnd-find-input',
              type: 'text',
              value: findReplaceText,
              placeholder: t('replacePlaceholder'),
              'aria-label': t('replacePlaceholder'),
              onChange: (event) => setFindReplaceText(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  runReplace(false)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeFind()
                } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
                  event.preventDefault()
                  closeFind()
                }
              },
            }),
            h('div', { className: 'bpnd-find-controls' },
            h('button', {
              type: 'button',
              className: 'bpnd-find-btn',
              disabled: findQuery === '' || findInvalid,
              title: t('replaceOne'),
              'aria-label': t('replaceOne'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => runReplace(false),
            }, h(ReplaceIcon, null)),
            h('button', {
              type: 'button',
              className: 'bpnd-find-btn',
              disabled: findQuery === '' || findInvalid,
              title: t('replaceAll'),
              'aria-label': t('replaceAll'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => runReplace(true),
            }, h(ReplaceAllIcon, null)),
            ),
          ) : null,
        )
        : null

      const conflictDialog = conflict
        ? h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('saveConflictTitle')),
            h('div', { className: 'bpnd-dialog-sub' }, path),
            h('div', { className: 'bpnd-dialog-warning' }, t('saveConflictBody')),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn',
                onClick: () => { void reload() },
              }, t('reloadFromDisk')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-danger',
                onClick: () => { setConflict(false); void save(true) },
              }, t('overwrite')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn',
                onClick: () => setConflict(false),
              }, t('cancel')),
            ),
          ),
        )
        : null

      const addDialogView = addDialog === null
        ? null
        : h(DialogLayer, null,
          h('div', { className: 'bpnd-dialog', role: 'dialog', 'aria-modal': 'true' },
            h('div', { className: 'bpnd-dialog-title' }, t('unsavedReferenceTitle')),
            h('div', { className: 'bpnd-dialog-sub', title: addDialog.path }, addDialog.label),
            h('div', { className: 'bpnd-dialog-warning' }, t('unsavedReferenceBody')),
            h('div', { className: 'bpnd-dialog-actions' },
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: addDialog.busy,
                onClick: () => pushReference(addDialog),
              }, t('addWithoutSaving')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn is-primary', disabled: addDialog.busy,
                onClick: () => { void saveAndAdd() },
              }, addDialog.busy ? t('saving') : t('saveAndAdd')),
              h('button', {
                type: 'button', className: 'bpnd-dialog-btn', disabled: addDialog.busy,
                onClick: () => setAddDialog(null),
              }, t('cancel')),
            ),
          ),
        )

      const problemRows = lintPanelOpen
        ? lintItems.map((item, index) => h('div', {
          key: `${item.from}:${item.to}:${index}`,
          className: 'bpnd-problem' + (index === lintActive ? ' is-active' : ''),
          role: 'option',
          'aria-selected': index === lintActive,
          onClick: () => revealProblem(index, true),
        },
          h('span', { className: 'bpnd-problem-line' }, `Ln ${item.line}:${item.column}`),
          h('span', { className: 'bpnd-problem-message', title: item.message }, item.message),
          h('span', { className: 'bpnd-problem-code', title: item.code }, item.code),
        ))
        : null

      const problemsStyle = problemsHeight === null
        ? undefined
        : { height: `${problemsHeight}px`, maxHeight: 'none' }
      const problemsListStyle = problemsHeight === null && lintItems.length > 10
        ? { maxHeight: '19em' }
        : undefined

      const problemsPanel = lintPanelOpen && lintItems.length > 0
        ? h('div', {
          className: 'bpnd-problems',
          ref: problemsPanelRef,
          style: problemsStyle,
          role: 'region',
          'aria-label': `${t('problems')}: ${lintItems.length}`,
        },
          h('div', {
            className: 'bpnd-problems-resize',
            role: 'separator',
            'aria-orientation': 'horizontal',
            'aria-label': t('resizeProblems'),
            onPointerDown: startProblemsResize,
            onDoubleClick: () => setProblemsHeight(null),
          }),
          h('div', { className: 'bpnd-problems-head' },
            h('span', { className: 'bpnd-problems-title' }, `${t('problems')}: ${lintItems.length}`),
            h('button', {
              type: 'button',
              className: 'bpnd-problems-close',
              title: t('closeTab'),
              'aria-label': t('closeTab'),
              onClick: () => {
                setLintPanelOpen(false)
                viewRef.current?.focus()
              },
            }, h(FindCloseIcon, null)),
          ),
          h('div', {
            className: 'bpnd-problems-list',
            ref: problemsRef,
            style: problemsListStyle,
            role: 'listbox',
            'aria-label': `${t('problems')}: ${lintItems.length}`,
            tabIndex: 0,
            onKeyDown: onProblemsKeyDown,
          }, problemRows),
        )
        : null

      const selectionEmpty = viewRef.current === null || viewRef.current.state.selection.main.empty
      const canUndo = viewRef.current !== null && undoDepth(viewRef.current.state) > 0
      const canRedo = viewRef.current !== null && redoDepth(viewRef.current.state) > 0

      // The table shows a bounded slice: a huge CSV must not build thousands of
      // DOM nodes while the source stays editable next to it.
      const CSV_PREVIEW_ROWS = 2000
      const csvRows = isCsv ? parseCsv(previewText) : []
      const csvHeader = csvRows.length > 0 ? csvRows[0] : null
      const csvBody = csvRows.slice(1, CSV_PREVIEW_ROWS + 1)
      const csvTruncated = csvRows.length > CSV_PREVIEW_ROWS + 1

      const runEditorCommand = (command) => {
        const view = viewRef.current
        setEditorMenu(null)
        if (view === null) return
        command(view)
        view.focus()
      }

      const copyOrCutSelection = (cut) => {
        const view = viewRef.current
        setEditorMenu(null)
        if (view === null) return
        const range = view.state.selection.main
        if (range.empty) return
        const text = view.state.sliceDoc(range.from, range.to)
        void navigator.clipboard?.writeText(text).catch(() => {})
        if (cut) view.dispatch({ changes: { from: range.from, to: range.to, insert: '' } })
        view.focus()
      }

      const pasteFromClipboard = () => {
        const view = viewRef.current
        setEditorMenu(null)
        if (view === null) return
        void navigator.clipboard?.readText()
          .then((text) => {
            if (text === '') return
            view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' })
            view.focus()
          })
          .catch(() => {})
      }

      return h('div', { className: 'bpnd-editor-body' },
        h('div', { className: 'bpnd-doc-toolbar' },
          h('div', { className: 'bpnd-doc-toolbar-left' },
            h('button', {
              type: 'button',
              className: 'bpnd-tool-btn',
              title: t('findPlaceholder'),
              'aria-label': t('findPlaceholder'),
              disabled: effectiveMode !== 'source',
              onClick: () => toggleFind(),
            }, h(SearchIcon, null)),
            parseSshPath(path) !== null && (status === 'ready' || status === 'readonly')
              ? h('button', {
                type: 'button',
                className: 'bpnd-tool-btn',
                title: t('reloadFromDisk'),
                'aria-label': t('reloadFromDisk'),
                onClick: () => {
                  if (dirtyRef.current) {
        setExternalNotice({ kind: 'changed', text: 'externalChanged' })
                    return
                  }
                  void reload()
                },
              }, h(RefreshIcon))
              : null,
          ),
          canPreview ? h('div', { className: 'bpnd-doc-toolbar-actions' },
            h('button', {
              type: 'button',
              className: 'bpnd-view-btn' + (effectiveMode === 'source' ? ' is-active' : ''),
              onClick: switchToSource,
            }, t('source')),
            h('button', {
              type: 'button',
              className: 'bpnd-view-btn' + (effectiveMode === 'preview' ? ' is-active' : ''),
              onClick: switchToPreview,
            }, kind === 'html' ? t('browser') : (isCsv ? t('table') : t('preview'))),
          ) : null,
        ),
        externalNotice === null ? null : h('div', {
          className: 'bpnd-external-note' + (externalNotice.kind === 'error' ? ' is-error' : ''),
        },
          h('span', { className: 'bpnd-external-text' }, uiText(t, externalNotice.text)),
          externalNotice.kind === 'changed'
            ? h('button', {
              type: 'button', className: 'bpnd-external-action',
              onClick: () => { void reload() },
            }, t('reloadFromDisk'))
            : null,
          h('button', {
            type: 'button', className: 'bpnd-external-dismiss',
            title: t('cancel'), 'aria-label': t('cancel'),
            onClick: () => setExternalNotice(null),
          }, '×'),
        ),
        h('div', {
          className: 'bpnd-cm-wrap',
          ref: cmWrap,
          style: effectiveMode === 'source' ? undefined : { display: 'none' },
        },
          findView,
          h('div', { className: 'bpnd-cm', ref: container }),
          selectionAction === null ? null : h('button', {
            type: 'button',
            className: 'bpnd-add-to-chat',
            style: {
              left: `${selectionAction.left}px`,
              top: `${selectionAction.top}px`,
              fontSize: `${BASE_PX * zoom * BASE_SCALE * contentZoom}px`,
            },
            onMouseDown: (event) => event.preventDefault(),
            onClick: addSelectionToChat,
          }, t('addToChat')),
          editorMenu === null ? null : h('div', {
            className: 'bpnd-menu bpnd-editor-menu',
            role: 'menu',
            ref: editorMenuRef,
            style: {
              left: `${editorMenu.left}px`,
              top: `${editorMenu.top}px`,
              right: 'auto',
              maxHeight: 'calc(100% - 8px)',
              overflowY: 'auto',
            },
          },
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              disabled: !canUndo,
              onClick: () => runEditorCommand(undo),
            }, t('undo')),
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              disabled: !canRedo,
              onClick: () => runEditorCommand(redo),
            }, t('redo')),
            h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              disabled: selectionEmpty,
              onClick: () => copyOrCutSelection(true),
            }, t('cut')),
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              disabled: selectionEmpty,
              onClick: () => copyOrCutSelection(false),
            }, t('copy')),
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              disabled: !canPaste,
              onClick: pasteFromClipboard,
            }, t('paste')),
            h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => runEditorCommand(selectAll),
            }, t('selectAll')),
            h('div', { className: 'bpnd-menu-sep', role: 'separator' }),
            h('button', {
              type: 'button', role: 'menuitem', className: 'bpnd-menu-item',
              onClick: () => {
                setEditorMenu(null)
                onClose?.()
              },
            }, t('closeTabMenu')),
          ),
        ),
        effectiveMode === 'preview' && kind === 'markdown'
          ? h('div', {
            className: 'bpnd-preview bpnd-md',
            dangerouslySetInnerHTML: { __html: previewHtml },
          })
          : null,
        effectiveMode === 'preview' && kind === 'html'
          ? h('div', { className: 'bpnd-preview is-html' },
            h('iframe', {
              className: 'bpnd-html-frame',
              sandbox: 'allow-scripts allow-forms allow-popups allow-modals',
              srcDoc: previewText,
              title: path,
            }))
          : null,
        effectiveMode === 'preview' && isCsv
          ? h('div', { className: 'bpnd-preview bpnd-csv' },
            h('table', null,
              csvHeader === null ? null : h('thead', null,
                h('tr', null, csvHeader.map((cell, index) => h('th', { key: `h${index}` }, cell)))),
              h('tbody', null, csvBody.map((cells, rowIndex) => h('tr', { key: `r${rowIndex}` },
                cells.map((cell, cellIndex) => h('td', { key: `c${cellIndex}` }, cell))))),
            ),
            csvTruncated
              ? h('div', { className: 'bpnd-csv-note' }, t('truncated'))
              : null)
          : null,
          saveError === '' ? null : h('div', { className: 'bpnd-inline-error' }, uiText(t, saveError)),
        problemsPanel,
        h('div', { className: 'bpnd-status' },
          h('span', { className: 'bpnd-status-path', title: path }, path),
          lintItems.length > 0
            ? h('div', {
              className: 'bpnd-status-lint',
              role: 'group',
              'aria-label': `${t('syntaxErrors')}: ${lintItems.length}`,
            },
              h('span', { className: 'bpnd-status-lint-dot', 'aria-hidden': 'true' }),
              h('span', { className: 'bpnd-status-lint-count' }, `${t('syntaxErrors')}: ${lintItems.length}`),
              h('button', {
                type: 'button',
                className: 'bpnd-status-lint-nav' + (lintPanelOpen ? ' is-active' : ''),
                title: lintPanelOpen ? t('hideProblems') : t('showProblems'),
                'aria-label': lintPanelOpen ? t('hideProblems') : t('showProblems'),
                'aria-expanded': lintPanelOpen,
                onClick: () => setLintPanelOpen((open) => !open),
              }, h(LintListIcon, null)),
              h('button', {
                type: 'button',
                className: 'bpnd-status-lint-nav',
                title: t('previousError'),
                'aria-label': t('previousError'),
                onClick: () => jumpProblem(-1),
              }, h(LintArrowIcon, null)),
              h('button', {
                type: 'button',
                className: 'bpnd-status-lint-nav',
                title: t('nextError'),
                'aria-label': t('nextError'),
                onClick: () => jumpProblem(1),
              }, h(LintArrowIcon, { down: true })),
            )
            : null,
          h('span', { className: 'bpnd-status-meta' }, meta.join(' · ')),
        ),
        conflictDialog,
        addDialogView,
      )
    }

    /**
     * One open document, read page by page through the core `workspaceFiles`
     * Remote: line-numbered text and a footer with the loaded size. Reading more
     * is on scroll near the end or on the button. Used for files too large to
     * edit.
     */
    function PagedView({ sessionId, path, remote, t, signal }) {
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

      const load = useCallback(async (offset) => {
        if (busyRef.current) return false
        busyRef.current = true
        setBusy(true)
        try {
          const result = await remote.workspaceFiles.read(sessionId, path, { offset }, signal)
          if (!alive.current) return false
          if (!result || result.ok !== true) {
            setError(result?.error ?? { code: 'error' })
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
      }, [path, remote, sessionId, signal, t])
      const loadRef = useRef(load)
      useEffect(() => { loadRef.current = load }, [load])

      // A document's path never changes, so this reads the file once.
      useEffect(() => {
        alive.current = true
        pagesRef.current = []
        eofRef.current = false
        setPages([])
        setEof(false)
        setError(undefined)
        setStatus('loading')
        setBytes(undefined)
        void loadRef.current(1)
        return () => { alive.current = false }
      }, [sessionId, path])

      const tail = pages.at(-1)
      const loadedThrough = tail === undefined ? 0 : tail.offset + tail.lines - 1

      const loadNext = useCallback(() => {
        if (eofRef.current || busyRef.current) return
        const last = pagesRef.current.at(-1)
        void loadRef.current(last === undefined ? 1 : last.offset + last.lines)
      }, [])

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

      if (status === 'error' && pages.length === 0) {
        return h('div', { className: 'bpnd-editor-body' },
          h('div', { className: 'bpnd-notice is-error' }, readError(t, error)),
          h('div', { className: 'bpnd-notice-sub' }, path))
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
              className: 'bpnd-line',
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
          h('span', { className: 'bpnd-status-path', title: path }, path),
          h('span', { className: 'bpnd-status-meta' },
            `${loadedThrough}${eof ? '' : '+'} ${t('lines')}`,
            bytes === undefined ? null : ` · ${formatBytes(bytes)}`,
            ` · ${t('readOnly')}`,
          ),
        ),
      )
    }

    /** Catch a render failure inside the panel instead of leaving a blank area. */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error, info) {
        console.error('[bpnd-ide] panel render failed', error, info)
        clientDebugLog('ui.panel-error-boundary', {
          error,
          componentStack: info?.componentStack ?? '',
        }, 'error', true)
      }

      render() {
        if (this.state.error !== null) {
          const t = typeof this.props.t === 'function' ? this.props.t : fallbackT
          return h('div', { className: 'bpnd-panel' },
            h('div', { className: 'bpnd-notice is-error' }, t('panelRenderFailed')),
            h('pre', { className: 'bpnd-error-stack' }, String(this.state.error?.stack ?? this.state.error)),
            h('button', {
              type: 'button',
              className: 'bpnd-dialog-btn',
              onClick: () => location.reload(),
            }, t('reload')))
        }
        return this.props.children
      }
    }

    /**
     * The Session-header button that opens this page. It registers into the
     * same utilities seat as the shipped Schedule entry, so the icon appears
     * beside them as soon as the plugin is installed.
     */
    function HeaderAction({ sessionId, t }) {
      const [hover, setHover] = useState(false)
      return h('button', {
        type: 'button',
        className: 'bpnd-header-btn',
        title: t('title'),
        'aria-label': t('title'),
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onClick: () => {
          const sidebar = pluginContext?.get?.('sidebarRight')
          if (sidebar === undefined) return
          let active
          let expanded = false
          try {
            active = typeof sidebar.active === 'function' ? sidebar.active() : undefined
            expanded = typeof sidebar.isExpanded === 'function' && sidebar.isExpanded() === true
          } catch {
            active = undefined
            expanded = false
          }
          // Same gesture as the Workbench button: our active tab collapses the
          // column, any other state opens or focuses it.
          if (active !== undefined && active.kind === KIND && expanded && typeof sidebar.hide === 'function') {
            sidebar.hide(active.id)
            return
          }
          if (typeof sidebar.openTabIn === 'function') sidebar.openTabIn(sessionId, KIND)
          else if (typeof sidebar.openTab === 'function') sidebar.openTab(KIND)
        },
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 24, height: 24, padding: 0, margin: 0,
          border: '1px solid transparent', borderRadius: 6,
          background: hover ? 'rgba(127,127,127,.16)' : 'transparent',
          color: 'inherit', cursor: 'pointer',
        },
      }, h(BrandIcon, { size: 16 }))
    }

    /** One tab of this type is the IDE page; a file link is a one-shot trampoline. */
    function Panel(props) {
      const t = typeof props.t === 'function' ? props.t : fallbackT
      // The seat always binds useTabInfo; it supplies the occurrence signal the
      // reads are cancelled with.
      const info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
      // A tab opened from a file address (a chat link) carries that address as
      // its content id; it hands the target to the IDE page and disappears.
      const address = info?.tab?.navigation?.address ?? info?.tab?.contentId
      const linkTarget = useMemo(
        () => linkTargetOf(address, props.sessionId),
        [address, props.sessionId],
      )
      const linkSent = useRef(false)
      const [restore, setRestore] = useState(undefined)
      const [revision, setRevision] = useState(0)
      const restoreRef = useRef(undefined)
      restoreRef.current = restore
      const tabVisible = info?.tab?.visible !== false

      // The workspace state is shared by all sessions. Refresh it whenever the
      // tab becomes visible again (a retained hidden tab would otherwise keep
      // its stale tabs); a changed state remounts the IDE with fresh data.
      useEffect(() => {
        if (!tabVisible) return undefined
        let cancelled = false
        void (async () => {
          let stored = {}
          try {
            const result = await runFileAction(props.remote, props.sessionId, {
              action: 'ui-state',
              op: 'get',
            }, 10000)
            if (result?.ok) {
              const parsed = JSON.parse(result.text)
              if (parsed !== null && typeof parsed === 'object'
                && parsed.state !== null && typeof parsed.state === 'object') {
                stored = parsed.state
              }
            }
          } catch { /* an older host: browser storage is the fallback */ }
          if (cancelled) return
          const previous = restoreRef.current
          if (previous === undefined) {
            setRestore(stored)
            return
          }
          if (JSON.stringify(previous) === JSON.stringify(stored)) return
          setRestore(stored)
          setRevision((value) => value + 1)
        })()
        return () => { cancelled = true }
      }, [props.remote, props.sessionId, tabVisible])

      useEffect(() => {
        if (linkTarget === null || linkSent.current) return
        linkSent.current = true
        deliverLinkTarget(props.sessionId, linkTarget)
        // Close the trampoline first, then reveal the page with this tab's own
        // actions. Asking dockkit to open the page while the trampoline is
        // still alive could reuse that tab and drop it with the close.
        const actions = info?.tab?.actions
        actions?.close()
        if (actions !== undefined) setTimeout(() => actions.openTab(KIND), 0)
      }, [linkTarget, info, props.sessionId])

      if (linkTarget !== null) return null
      if (restore === undefined) return null
      return h(PanelBoundary, { t }, h(IdePanel, {
        key: `${props.sessionId}:${revision}`,
        sessionId: props.sessionId,
        remote: props.remote,
        t,
        signal: info?.tab?.signal,
        insertChatRefs: props.insertChatRefs,
        restore,
        tabVisible,
      }))
    }

    /** The tab chip: the brand mark and the name, like the shipped tabs' chips. */
    function TabTitle() {
      return h('span', {
        className: 'bpnd-tab-title',
        style: { display: 'inline-flex', alignItems: 'center', gap: '.35em' },
      }, h(BrandIcon, { size: 16 }), TITLE)
    }

    const CSS = `
      .bpnd-panel { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; color-scheme: light; color: var(--bpnd-ink, #0f1115); font: inherit; font-size: ${BASE_PX}px;
        --bpnd-error: #d1242f; --bpnd-ok: #1a7f37; --bpnd-warn: #9a6700; --bpnd-accent: var(--dsw-alias-link, #4176e6);
        --bpnd-safe-on: #3d8b5f; --bpnd-safe-off: #b24a4a;
        --bpnd-primary: #0969da; --bpnd-primary-hover: #0550ae;
        --bpnd-danger: #cf222e; --bpnd-danger-hover: #a40e26;
        --bpnd-dialog-bg: #ffffff; --bpnd-dialog-border: rgba(0,0,0,.12); --bpnd-dialog-shadow: 0 12px 32px rgba(0,0,0,.25);
        --bpnd-pop-bg: #ffffff; --bpnd-pop-fg: #0f1115; --bpnd-pop-border: rgba(0,0,0,.15);
        --bpnd-backdrop: rgba(0,0,0,.35);
        /* Ink and control scale of the Harness UI: primary/secondary/tertiary
           text, icon ink, interaction fills. The panel lives in the same
           document, so the Harness tokens resolve live when present; the
           fallbacks are the matching Harness light values. */
        --bpnd-ink: var(--dsw-alias-label-primary, #0f1115);
        --bpnd-ink-2: var(--dsw-alias-label-secondary, #61666b);
        --bpnd-ink-3: var(--dsw-alias-label-tertiary, #81858c);
        --bpnd-icon: var(--dsw-alias-menu-icon, #353638);
        --bpnd-hover: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
        --bpnd-active-fill: var(--dsw-alias-button-ghost-active-fill, #ebeef2);
        --bpnd-active-border: var(--dsw-alias-button-ghost-active-border, #979da6);
        --bpnd-scroll-jump-bg: rgba(255,255,255,.72); --bpnd-scroll-jump-border: rgba(0,0,0,.14);
        --bpnd-scroll-jump-shadow: 0 2px 8px rgba(0,0,0,.14);
      }
      body[data-ds-dark-theme] .bpnd-panel { color-scheme: dark;
        --bpnd-error: #ff7b72; --bpnd-ok: #7ee787; --bpnd-warn: #d29922; --bpnd-accent: var(--dsw-alias-link, #7aaaff);
        --bpnd-safe-on: #6fae86; --bpnd-safe-off: #cf7d7d;
        --bpnd-primary: #2f6feb; --bpnd-primary-hover: #3b7bf7;
        --bpnd-danger: #c93c37; --bpnd-danger-hover: #d94a45;
        --bpnd-dialog-bg: #232327; --bpnd-dialog-border: rgba(255,255,255,.12); --bpnd-dialog-shadow: 0 12px 32px rgba(0,0,0,.55);
        --bpnd-pop-bg: #232327; --bpnd-pop-fg: #f9fafb; --bpnd-pop-border: rgba(255,255,255,.12);
        --bpnd-backdrop: rgba(0,0,0,.45);
        --bpnd-ink: var(--dsw-alias-label-primary, #f9fafb);
        --bpnd-ink-2: var(--dsw-alias-label-secondary, #cfd3d6);
        --bpnd-ink-3: var(--dsw-alias-label-tertiary, #adb2b8);
        --bpnd-icon: var(--dsw-alias-menu-icon, #ebeef2);
        --bpnd-hover: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08));
        --bpnd-active-fill: var(--dsw-alias-button-ghost-active-fill, #43454a);
        --bpnd-active-border: var(--dsw-alias-button-ghost-active-border, #81858c);
        --bpnd-scroll-jump-bg: rgba(35,35,39,.72); --bpnd-scroll-jump-border: rgba(255,255,255,.16);
        --bpnd-scroll-jump-shadow: 0 2px 8px rgba(0,0,0,.4);
      }
      .bpnd-head { display: flex; align-items: center; gap: .5em; padding: .6em .9em .45em; border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-title { flex: 1 1 auto; min-width: 0; font-weight: 400; font-size: .82em; color: var(--bpnd-ink-2, #61666b); line-height: 1.25; overflow-wrap: anywhere; }
      .bpnd-zoom { margin-left: auto; display: flex; align-items: center; gap: 2px; }
      .bpnd-zbtn, .bpnd-zval { background: transparent; border: 1px solid rgba(127,127,127,.3); color: inherit; border-radius: 5px; font: inherit; font-size: .88em; line-height: 1.4; cursor: pointer; padding: 0 .4em; }
      .bpnd-zbtn { min-width: 1.6em; text-align: center; }
      .bpnd-zval { min-width: 3.2em; }
      .bpnd-zbtn:hover, .bpnd-zval:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-menu-wrap { position: relative; display: flex; align-items: center; margin-left: .15em; }
      .bpnd-menu-btn { background: transparent; border: 1px solid transparent; color: var(--bpnd-icon, #353638); border-radius: 5px; font: inherit; font-size: 1.05em; line-height: 1; cursor: pointer; padding: 0 .3em .12em; min-width: 1.7em; text-align: center; }
      .bpnd-menu-btn:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); border-color: rgba(127,127,127,.3); }
      .bpnd-menu-btn.is-open { background: var(--bpnd-active-fill, #ebeef2); border-color: var(--bpnd-active-border, #979da6); }
      .bpnd-menu { position: absolute; top: calc(100% + .35em); right: 0; z-index: 40; min-width: 17em; padding: .3em; border-radius: 6px; border: 1px solid var(--bpnd-pop-border, rgba(0,0,0,.12)); background: var(--bpnd-pop-bg, #fff); color: var(--bpnd-pop-fg, inherit); box-shadow: var(--bpnd-dialog-shadow, 0 10px 28px rgba(0,0,0,.18)); font-size: var(--bpnd-menu-zoom, 1em); }
      .bpnd-head-menu { min-width: 28em; max-width: min(44em, calc(100vw - 1em)); max-height: min(80vh, 42em); overflow-y: auto; }
      .bpnd-menu-item { display: flex; align-items: center; width: 100%; background: transparent; border: 0; color: inherit; font: inherit; line-height: 2.15em; text-align: left; padding: 0 .7em; border-radius: 4px; cursor: pointer; white-space: nowrap; }
      .bpnd-menu-item-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .bpnd-menu-item:hover, .bpnd-menu-item:focus-visible { background: var(--bpnd-hover, rgba(38,49,72,.06)); outline: none; }
      .bpnd-menu-sep { height: 1px; margin: .3em .4em; background: rgba(127,127,127,.2); }
      .bpnd-menu-title { padding: .15em .7em .3em; font-size: .82em; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-menu-zoom { padding: .1em .45em .35em .7em; }
      .bpnd-menu-zoom-block { padding: .05em 0 .15em; }
      .bpnd-menu-zoom-row { display: flex; align-items: center; gap: .8em; min-height: 1.85em; padding: .05em .7em; }
      .bpnd-menu-zoom-label { flex: 1 1 auto; min-width: 0; font-size: .84em; line-height: 1.3; color: var(--bpnd-ink-2, #61666b); white-space: nowrap; }
      .bpnd-menu-zoom-row .bpnd-menu-zoom { flex: 0 0 auto; margin-left: auto; padding: 0; }
      .bpnd-menu-zoom .bpnd-zoom { margin-left: 0; }
      .bpnd-menu-check { flex: 0 0 auto; width: 1.2em; text-align: center; color: var(--bpnd-icon, #353638); }
      .bpnd-menu-check-after { width: auto; margin-left: auto; padding-left: 1em; }
      .bpnd-editor-menu { min-width: 11em; right: auto; }
      .bpnd-menu-item:disabled { opacity: .45; cursor: default; }
      .bpnd-menu-item:disabled:hover { background: transparent; }
      .bpnd-ctx-menu { position: fixed; right: auto; min-width: 12em; z-index: 60; max-height: calc(100vh - 8px); overflow-y: auto; font-size: var(--bpnd-menu-zoom, 1em); }
      .bpnd-dialog-backdrop { position: absolute; inset: 0; z-index: 55; display: flex; overflow: auto; padding: 1em; background: var(--bpnd-backdrop, rgba(0,0,0,.35)); }
      .bpnd-dialog { width: min(22em, 92%); box-sizing: border-box; margin: auto; padding: .9em; border-radius: 8px; border: 1px solid var(--bpnd-dialog-border, rgba(0,0,0,.12)); background: var(--bpnd-dialog-bg, #fff); box-shadow: var(--bpnd-dialog-shadow, 0 12px 32px rgba(0,0,0,.25)); font-size: var(--bpnd-menu-zoom, 1em); }
      .bpnd-dialog-title { font-size: 1em; font-weight: 600; margin-bottom: .6em; }
      .bpnd-dialog-sub { margin: -.35em 0 .55em; font-size: .8em; color: var(--bpnd-ink-2, #61666b); overflow-wrap: break-word; }
      .bpnd-dialog-warning { margin: .2em 0 .4em; font-size: .9em; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-dialog-list { max-height: 9em; overflow-y: auto; margin: .2em 0 .4em; font-size: .85em; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-dialog-list > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-dialog-check { display: flex; align-items: center; gap: .4em; margin-top: .5em; font-size: .9em; color: var(--bpnd-ink, #0f1115); cursor: pointer; }
      .bpnd-dialog-input { width: 100%; box-sizing: border-box; background: transparent; border: 1px solid rgba(127,127,127,.4); border-radius: 5px; color: inherit; font: inherit; padding: .4em .6em; outline: none; }
      .bpnd-dialog-input:focus { border-color: var(--bpnd-accent, rgba(112,168,255,.95)); }
      .bpnd-dialog-error { margin-top: .45em; color: var(--bpnd-error, #d1242f); font-size: .9em; }
      .bpnd-log-progress { height: 6px; margin: .7em 0 .35em; border-radius: 3px; background: rgba(127,127,127,.25); overflow: hidden; }
      .bpnd-log-progress > span { display: block; height: 100%; background: var(--bpnd-primary, #0969da); transition: width .15s ease; }
      .bpnd-pwd-wrap { position: relative; display: flex; align-items: center; margin: .35em 0 .6em; }
      .bpnd-pwd-wrap .bpnd-dialog-input { padding-right: 2.4em; }
      .bpnd-pwd-eye { position: absolute; right: .3em; top: 50%; transform: translateY(-50%); width: 1.9em; height: 1.9em; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--bpnd-icon, #353638); cursor: pointer; }
      .bpnd-pwd-eye:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-pwd-eye[aria-pressed="true"] { background: var(--bpnd-active-fill, #ebeef2); }
      .bpnd-dialog-actions { display: flex; justify-content: flex-end; gap: .5em; margin-top: .8em; }
      .bpnd-dialog-btn { background: transparent; border: 1px solid rgba(127,127,127,.35); color: inherit; border-radius: 5px; font: inherit; font-size: .95em; padding: .25em .9em; cursor: pointer; }
      .bpnd-dialog-btn:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-dialog-btn.is-primary { background: var(--bpnd-primary, rgba(112,168,255,.92)); border-color: transparent; color: #fff; }
      .bpnd-dialog-btn.is-primary:hover:not(:disabled) { background: var(--bpnd-primary-hover, rgba(112,168,255,1)); }
      .bpnd-dialog-btn.is-danger { background: var(--bpnd-danger, rgba(229,83,75,.95)); border-color: transparent; color: #fff; }
      .bpnd-dialog-btn.is-danger:hover:not(:disabled) { background: var(--bpnd-danger-hover, rgb(229,83,75)); }
      .bpnd-dialog-btn:disabled { opacity: .5; cursor: default; }
      .bpnd-workbench { display: flex; flex: 1 1 auto; min-height: 0; min-width: 0; }
      /* The narrow left rail is about one icon wide; its window buttons sit at
         the bottom, above the status bar. */
      .bpnd-rail { flex: 0 0 auto; display: flex; flex-direction: column; width: 2.2em; box-sizing: border-box; border-right: 1px solid rgba(127,127,127,.18); background: rgba(127,127,127,.04); }
      .bpnd-rail-actions { margin-top: auto; display: flex; flex-direction: column; align-items: center; gap: .25em; padding: .35em 0 .8em; }
      .bpnd-rail-btn { display: inline-flex; align-items: center; justify-content: center; width: 1.8em; height: 1.8em; min-width: 0; padding: 0; box-sizing: border-box; }
      .bpnd-terminal-pane { flex: 0 0 auto; min-height: 100px; max-height: 72vh; display: flex; flex-direction: column; box-sizing: border-box; border: 1px solid rgba(127,127,127,.28); background: rgba(127,127,127,.04); }
      .bpnd-terminal-pane.is-hidden { display: none; }
      .bpnd-terminal-pane.is-collapsed { height: auto; min-height: 0; max-height: none; }
      .bpnd-terminal-pane.is-collapsed .bpnd-terminal-layout { display: none; }
      .bpnd-terminal-layout, .bpnd-agent-layout { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; }
      .bpnd-terminal-area, .bpnd-agent-area { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; position: relative; }
      .bpnd-terminal-area.is-drop-target, .bpnd-agent-area.is-drop-target { outline: 1px solid var(--bpnd-accent, #4176e6); outline-offset: -1px; }
      .bpnd-area-head { display: flex; align-items: center; flex: 0 0 auto; min-width: 0; border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-area-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; padding: 0 .15em; margin-left: auto; }
      .bpnd-terminal-empty { color: var(--bpnd-ink-3, #81858c); padding: .6em .7em; font-size: .85em; }
      .bpnd-agent-pane { flex: 0 0 auto; height: 210px; min-height: 90px; max-height: 72vh; display: flex; flex-direction: column; box-sizing: border-box; border: 1px solid rgba(127,127,127,.28); background: rgba(127,127,127,.05); }
      .bpnd-agent-pane.is-collapsed { height: auto; min-height: 0; max-height: none; }
      .bpnd-agent-head, .bpnd-terminal-head { display: flex; align-items: center; gap: .5em; padding: .3em .6em; border-bottom: 1px solid rgba(127,127,127,.2); min-width: 0; }
      .bpnd-agent-head.is-strip, .bpnd-terminal-head.is-strip { cursor: pointer; border-bottom: 0; }
      .bpnd-pane-icon { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; color: var(--bpnd-icon, #353638); font-size: 1.05em; line-height: 1; }
      .bpnd-agent-commands-icon { display: inline-flex; align-items: center; justify-content: center; line-height: 1; }
      .bpnd-agent-title, .bpnd-terminal-title { flex: 0 1 auto; min-width: 0; font-size: .85em; font-weight: 600; color: var(--bpnd-ink, #0f1115); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-agent-count, .bpnd-terminal-count { flex: 0 0 auto; font-size: .75em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-agent-strip-session, .bpnd-terminal-strip-session { flex: 0 1 auto; min-width: 0; font-size: .78em; color: var(--bpnd-ink-3, #81858c); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-agent-actions, .bpnd-terminal-actions { margin-left: auto; display: flex; align-items: center; gap: .1em; flex: 0 0 auto; }
      .bpnd-agent-toggle, .bpnd-agent-close, .bpnd-agent-log-toggle, .bpnd-terminal-toggle, .bpnd-terminal-close { appearance: none; border: 0; background: transparent; color: var(--bpnd-icon, #353638); cursor: pointer; width: 1.6em; height: 1.6em; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; padding: 0; line-height: 1; }
      .bpnd-agent-toggle:hover, .bpnd-agent-close:hover, .bpnd-agent-log-toggle:hover, .bpnd-terminal-toggle:hover, .bpnd-terminal-close:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-agent-log-toggle { width: auto; padding: 0 .35em; gap: .25em; font: inherit; }
      .bpnd-agent-log-toggle.is-on { background: var(--bpnd-active-fill, #ebeef2); color: var(--bpnd-ink, #0f1115); }
      .bpnd-agent-log-label { font-size: .68em; font-weight: 600; line-height: 1; letter-spacing: .02em; white-space: nowrap; }
      .bpnd-agent-log-safe { flex: 0 0 auto; color: var(--bpnd-safe-on, #3d8b5f); }
      .bpnd-agent-log-safe.is-off { color: var(--bpnd-safe-off, #b24a4a); }
      .bpnd-agent-log-toggle:disabled { opacity: .45; cursor: default; }
      .bpnd-agent-log-toggle:disabled:hover { background: transparent; }
      .bpnd-agent-tabs { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: .2em; padding: .25em .5em; overflow-x: auto; overflow-y: hidden; }
      .bpnd-agent-tab-wrap { flex: 0 0 auto; display: inline-flex; align-items: stretch; max-width: 17em; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--bpnd-ink-2, #61666b); font: inherit; font-size: .8em; line-height: 1.5; }
      .bpnd-agent-tab-wrap:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); color: var(--bpnd-ink, #0f1115); }
      .bpnd-agent-tab-wrap.is-active { background: var(--bpnd-active-fill, #ebeef2); border-color: var(--bpnd-active-border, #979da6); color: var(--bpnd-ink, #0f1115); }
      .bpnd-agent-tab { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: .35em; max-width: 14em; padding: .2em .25em .2em .55em; border: 0; border-radius: 4px 0 0 4px; background: transparent; color: inherit; font: inherit; line-height: 1.5; cursor: pointer; white-space: nowrap; }
      .bpnd-agent-tab-fold { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 1.7em; padding: 0; border: 0; border-radius: 0 4px 4px 0; background: transparent; color: inherit; font: inherit; cursor: pointer; line-height: 1; opacity: .8; }
      .bpnd-agent-tab-fold:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); opacity: 1; }
      .bpnd-agent-tab-fold:disabled { opacity: .35; cursor: default; }
      .bpnd-agent-tab-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-agent-tab-count { flex: 0 0 auto; font-size: .9em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-agent-tab-wrap.is-active .bpnd-agent-tab-count { color: var(--bpnd-ink-2, #61666b); }
      .bpnd-agent-tab-run { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; background: var(--bpnd-warn, #d29922); }
      .bpnd-agent-log-notice { flex: 0 0 auto; display: flex; align-items: flex-start; gap: .4em; padding: .3em .6em; border-bottom: 1px solid rgba(127,127,127,.16); color: var(--bpnd-ink-3, #81858c); font-size: .74em; line-height: 1.35; }
      .bpnd-agent-log-notice-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
      .bpnd-agent-log-notice-close { flex: 0 0 auto; appearance: none; border: 0; background: transparent; color: var(--bpnd-icon, #353638); width: 1.5em; height: 1.5em; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; padding: 0; font: inherit; line-height: 1; cursor: pointer; }
      .bpnd-agent-log-notice-close:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-agent-scroll { position: relative; display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; min-height: 0; }
      .bpnd-agent-list { flex: 1 1 auto; min-height: 0; overflow: auto; padding: .4em .6em .6em; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .78em; line-height: 1.4; background: #ffffff; }
      .bpnd-scroll-jump { position: absolute; right: 2.3em; bottom: 1.1em; z-index: 3; display: flex; flex-direction: column; gap: 1px; padding: 1px; border: 1px solid var(--bpnd-scroll-jump-border, rgba(0,0,0,.14)); border-radius: 999px; background: var(--bpnd-scroll-jump-bg, rgba(255,255,255,.72)); box-shadow: var(--bpnd-scroll-jump-shadow, 0 2px 8px rgba(0,0,0,.14)); opacity: .46; backdrop-filter: blur(2px); transition: opacity .14s ease; font-size: .5em; transform: scale(.75); transform-origin: bottom right; }
      .bpnd-scroll-jump:hover, .bpnd-scroll-jump:focus-within { opacity: .96; }
      .bpnd-scroll-jump-btn { display: inline-flex; align-items: center; justify-content: center; width: 1.75em; height: 1.75em; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--bpnd-icon, #353638); line-height: 1; cursor: pointer; }
      .bpnd-scroll-jump-btn:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-scroll-jump-btn:disabled { opacity: .28; cursor: default; }
      .bpnd-scroll-jump-btn:focus-visible { outline: 1px solid var(--bpnd-accent, #4176e6); outline-offset: -1px; }
      [data-ds-dark-theme] .bpnd-agent-list { background: #1f1f1f; }
      .bpnd-agent-entry { padding: .35em 0 .5em; border-bottom: 1px solid rgba(127,127,127,.14); }
      .bpnd-agent-entry:last-child { border-bottom: 0; }
      .bpnd-agent-cmd-row { display: flex; align-items: flex-start; gap: .4em; padding: .3em .45em; border-radius: 4px; background: var(--bpnd-active-fill, #ebeef2); }
      .bpnd-agent-fold { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 1.5em; height: 1.5em; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--bpnd-icon, #353638); cursor: pointer; line-height: 1; }
      .bpnd-agent-fold:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-agent-fold svg { transition: transform .12s ease; transform: rotate(90deg); }
      .bpnd-agent-entry.is-folded .bpnd-agent-fold svg { transform: rotate(0deg); }
      .bpnd-agent-fold.is-empty { visibility: hidden; }
      .bpnd-agent-cmd { flex: 1 1 auto; min-width: 0; font-weight: 600; color: var(--bpnd-ink, #0f1115); white-space: pre-wrap; word-break: break-word; }
      .bpnd-agent-copy-btns { flex: 0 0 auto; display: inline-flex; align-items: center; gap: .15em; }
      .bpnd-agent-copy { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 1.5em; height: 1.5em; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--bpnd-icon, #353638); cursor: pointer; line-height: 1; }
      .bpnd-agent-copy:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-agent-copy svg { display: block; }
      .bpnd-agent-meta { margin: .25em .45em 0 2.35em; color: var(--bpnd-ink-2, #61666b); font-size: .9em; line-height: 1.4; white-space: normal; word-break: break-word; }
      .bpnd-agent-entry.is-error .bpnd-agent-meta { color: var(--bpnd-error, #e5534b); opacity: 1; }
      .bpnd-agent-entry.is-running .bpnd-agent-meta { color: var(--bpnd-warn, #d29922); opacity: 1; }
      .bpnd-agent-out { margin: .25em 0 0; padding: 0 .45em 0 2.35em; white-space: pre-wrap; word-break: break-word; color: var(--bpnd-ink, #0f1115); }
      .bpnd-agent-empty { color: var(--bpnd-ink-3, #81858c); padding: .4em 0; }
      .bpnd-terminal-tabs { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: .2em; padding: .15em .45em; overflow-x: auto; overflow-y: hidden; }
      .bpnd-terminal-tab { display: inline-flex; align-items: center; gap: .2em; border-radius: .3em; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-terminal-tab.is-active { color: var(--bpnd-ink, #0f1115); background: var(--bpnd-active-fill, #ebeef2); }
      .bpnd-terminal-tab.is-dragging, .bpnd-agent-tab-wrap.is-dragging { opacity: .55; }
      .bpnd-terminal-tab-label { border: 0; background: transparent; color: inherit; font: inherit; font-size: .8em; padding: .2em .4em; cursor: pointer; white-space: nowrap; }
      .bpnd-terminal-tab-close { border: 0; background: transparent; color: inherit; font: inherit; line-height: 1; padding: 0 .25em; cursor: pointer; }
      .bpnd-terminal-tab-close:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-terminal-new { flex: 0 0 auto; border: 0; background: transparent; color: var(--bpnd-icon, #353638); font: inherit; font-size: .95em; padding: 0 .4em; cursor: pointer; }
      .bpnd-terminal-new:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-terminal-body { flex: 1 1 auto; position: relative; min-height: 0; background: #ffffff; }
      [data-ds-dark-theme] .bpnd-terminal-body { background: #1f1f1f; }
      .bpnd-term-slot { position: absolute; inset: 0; padding: 3px 4px; display: none; }
      .bpnd-term-slot.is-active { display: block; }
      .bpnd-term-wrap { position: relative; width: 100%; height: 100%; }
      .bpnd-term-host { width: 100%; height: 100%; }
      .bpnd-term-host .xterm { height: 100%; }
      .bpnd-term-host .xterm .xterm-viewport { background-color: transparent; }
      .bpnd-statusbar { flex: 0 0 auto; display: flex; align-items: center; box-sizing: border-box; height: 2em; padding: 0 .9em; border-top: 1px solid rgba(127,127,127,.2); background: rgba(127,127,127,.04); overflow: hidden; white-space: nowrap; font-size: .7em; }
      .bpnd-status-msg { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
      .bpnd-status-action { flex: 0 0 auto; margin-left: .6em; border: 0; border-radius: .3em; background: transparent; color: var(--bpnd-accent, #70a8ff); font: inherit; padding: .08em .45em; cursor: pointer; }
      .bpnd-status-action:hover { background: rgba(112,168,255,.16); }
      .bpnd-status-selection { flex: 0 0 auto; margin-left: auto; padding-left: .9em; color: var(--bpnd-ink-3, #81858c); white-space: nowrap; }
      .bpnd-status-msg.is-error { color: var(--bpnd-error, #e5534b); }
      .bpnd-status-msg.is-ok { color: var(--bpnd-ok, #7ccf8a); }
      .bpnd-status-msg.is-warn { color: var(--bpnd-ink-2, #61666b); }
      .bpnd-drop-hint { position: fixed; left: 50%; bottom: 18%; transform: translateX(-50%); z-index: 90; pointer-events: none; padding: .45em .95em; border-radius: 6px; background: var(--bpnd-primary, rgba(112,168,255,.95)); color: #fff; box-shadow: 0 6px 20px rgba(0,0,0,.25); white-space: nowrap; }
      .bpnd-tree-pane { display: flex; flex-direction: column; flex: 0 0 auto; min-width: 200px; max-width: 60%; min-height: 0; }
      .bpnd-tree { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0; }
      .bpnd-tree.is-drop-root { background: rgba(112,168,255,.06); box-shadow: inset 0 0 0 1px rgba(112,168,255,.25); }
      .bpnd-tree.is-drop-root-copy { background: rgba(124,207,138,.06); box-shadow: inset 0 0 0 1px rgba(124,207,138,.25); }
      .bpnd-marquee { position: fixed; z-index: 40; pointer-events: none; border: 1px solid rgba(112,168,255,.8); background: rgba(112,168,255,.12); border-radius: 2px; }
      .bpnd-splitter { flex: 0 0 5px; cursor: col-resize; background: rgba(127,127,127,.12); transition: background .12s ease; }
      .bpnd-splitter:hover, .bpnd-panel.is-resizing .bpnd-splitter { background: rgba(127,127,127,.35); }
      .bpnd-panel.is-resizing { user-select: none; }
      .bpnd-panel.is-resizing.is-cols { cursor: col-resize; }
      .bpnd-panel.is-resizing.is-rows { cursor: row-resize; }
      .bpnd-editor-column { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; }
      .bpnd-editor-pane { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; box-sizing: border-box; border: 1px solid rgba(127,127,127,.28); }
      .bpnd-dock-slot { display: flex; flex-direction: column; flex: 0 0 auto; width: 100%; min-width: 0; min-height: 0; }
      .bpnd-panel.bpnd-dock-root { flex: 0 0 auto; width: 100%; height: auto; min-width: 0; min-height: 0; }
      [data-composer-dock]:has(.bpnd-chat-dock-host) { flex-wrap: wrap; row-gap: 4px; }
      .bpnd-chat-dock-host { display: block; flex: 0 0 100%; order: 1000; width: 100%; max-width: 100%; min-width: 0; }
      .bpnd-dock-return-bar { display: flex; justify-content: center; padding: .3em .6em; border-top: 1px solid rgba(127,127,127,.2); }
      .bpnd-dock-return { display: inline-flex; align-items: center; justify-content: center; gap: .35em; border: 1px solid rgba(127,127,127,.28); border-radius: 4px; background: transparent; color: var(--bpnd-ink-2, #61666b); font: inherit; font-size: .8em; line-height: 1.5; padding: .15em .75em; cursor: pointer; }
      .bpnd-dock-return:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); color: var(--bpnd-ink, #0f1115); }
      .bpnd-terminal-splitter, .bpnd-agent-splitter { flex: 0 0 5px; cursor: row-resize; background: rgba(127,127,127,.12); transition: background .12s ease; }
      .bpnd-terminal-splitter:hover, .bpnd-panel.is-terminal-resizing .bpnd-terminal-splitter,
      .bpnd-agent-splitter:hover, .bpnd-panel.is-agent-resizing .bpnd-agent-splitter { background: rgba(127,127,127,.35); }
      .bpnd-panel.is-terminal-resizing, .bpnd-panel.is-agent-resizing { user-select: none; cursor: row-resize; }
      .bpnd-area-splitter { flex: 0 0 5px; background: rgba(127,127,127,.12); transition: background .12s ease; }
      .bpnd-area-splitter.is-row { cursor: col-resize; }
      .bpnd-area-splitter.is-column { cursor: row-resize; }
      .bpnd-area-splitter:hover, .bpnd-panel.is-resizing .bpnd-area-splitter { background: rgba(112,168,255,.45); }
      .bpnd-layout-root { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; }
      .bpnd-layout-root > * { flex: 1 1 auto; min-width: 0; min-height: 0; }
      .bpnd-layout { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; }
      .bpnd-layout.is-row { flex-direction: row; }
      .bpnd-layout.is-column { flex-direction: column; }
      .bpnd-layout-cell { display: flex; min-width: 0; min-height: 0; }
      .bpnd-layout-cell > * { flex: 1 1 auto; min-width: 0; min-height: 0; }
      .bpnd-layout-splitter { flex: 0 0 5px; background: rgba(127,127,127,.12); transition: background .12s ease; }
      .bpnd-layout-splitter.is-row { cursor: col-resize; }
      .bpnd-layout-splitter.is-column { cursor: row-resize; }
      .bpnd-layout-splitter:hover, .bpnd-panel.is-resizing .bpnd-layout-splitter { background: rgba(112,168,255,.45); }
      .bpnd-group { display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; }
      .bpnd-group.is-active { box-shadow: inset 0 0 0 1px rgba(127,127,127,.18); }
      .bpnd-group-tabs { height: 2.2em; min-height: 2.2em; box-sizing: border-box; }
      /* The split buttons live beside the scrolling strip, not over it: inside the
         scroller they stuck to its right edge and covered the last tab. */
      .bpnd-group-header { display: flex; align-items: stretch; flex: 0 0 auto; height: 2.2em; min-width: 0; background: #f8f8f8; border-bottom: 1px solid #e5e5e5; }
      [data-ds-dark-theme] .bpnd-group-header { background: #181818; border-bottom-color: #2b2b2b; }
      .bpnd-group-tabs .bpnd-doc-tab { line-height: 1; height: 100%; }
      .bpnd-group-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; padding: 0 .15em; height: 100%; box-sizing: border-box; background: #f8f8f8; border-left: 1px solid rgba(127,127,127,.18); }
      [data-ds-dark-theme] .bpnd-group-actions { background: #181818; }
      .bpnd-group-action { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; background: transparent; border: 0; color: var(--bpnd-ink-2, #61666b); cursor: pointer; font: inherit; font-size: 1em; line-height: 1; padding: .35em; width: 2em; height: 2em; border-radius: 4px; box-sizing: border-box; }
      .bpnd-group-action:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-group-action:disabled { opacity: .4; cursor: default; }
      .bpnd-group-bodies { min-width: 0; }
      .bpnd-group-empty { padding: 1em .5em; }
      /* Tab strip of the reference editor: a #181818 bar, the active tab painted
         in the editor colour with a blue cap, no separators between tabs. */
      .bpnd-doc-tabs { display: flex; flex: 1 1 auto; min-width: 0; align-items: stretch; overflow-x: auto; overflow-y: hidden; background: #f8f8f8; scrollbar-width: thin; }
      [data-ds-dark-theme] .bpnd-doc-tabs { background: #181818; }
      .bpnd-doc-tab { display: flex; align-items: center; gap: .35em; max-width: 15em; padding: 0 .3em 0 .8em; font-size: 1em; line-height: 2.2em; cursor: pointer; user-select: none; white-space: nowrap; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-doc-tab:hover { background: #e8e8e8; color: var(--bpnd-ink, #0f1115); }
      [data-ds-dark-theme] .bpnd-doc-tab:hover { background: #2a2d2e; }
      .bpnd-doc-tab.is-active { background: #ffffff; color: var(--bpnd-ink, #0f1115); box-shadow: inset 0 2px 0 var(--bpnd-accent, #4176e6); }
      [data-ds-dark-theme] .bpnd-doc-tab.is-active { background: #1f1f1f; }
      .bpnd-doc-tab.is-active:hover { background: #ffffff; }
      [data-ds-dark-theme] .bpnd-doc-tab.is-active:hover { background: #1f1f1f; }
      /* Tabs of a non-focused group fade together with their label, so the
         focused group's tab is obvious; the editor body keeps full contrast. */
      .bpnd-group:not(.is-active) .bpnd-doc-tab { opacity: .72; }
      .bpnd-group:not(.is-active) .bpnd-doc-tab.is-active { opacity: .88; }
      .bpnd-group:not(.is-active) .bpnd-doc-tab:hover { opacity: 1; }
      .bpnd-doc-name { min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-doc-dirty { flex: 0 0 auto; color: var(--bpnd-error, #d1242f); font-size: .9em; line-height: 1; }
      .bpnd-doc-save { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; background: transparent; border: 0; color: var(--bpnd-icon, #353638); cursor: pointer; font: inherit; line-height: 1; padding: .15em .22em; border-radius: 3px; }
      .bpnd-doc-save:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      /* Like the reference: the close mark belongs to the active tab, and shows
         up on hover for the others. */
      .bpnd-doc-close { flex: 0 0 auto; background: transparent; border: 0; color: inherit; opacity: 0; cursor: pointer; font: inherit; line-height: 1; padding: .15em .25em; border-radius: 3px; }
      .bpnd-doc-tab:hover .bpnd-doc-close, .bpnd-doc-tab.is-active .bpnd-doc-close { opacity: .75; }
      .bpnd-doc-close:hover { opacity: 1; background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-doc-bodies { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; font-size: var(--bpnd-content-zoom, 1em); }
      .bpnd-doc-body { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
      .bpnd-empty { display: flex; flex: 1 1 auto; flex-direction: column; align-items: center; justify-content: center; gap: .45em; padding: 2em; text-align: center; }
      .bpnd-empty-title { font-size: 1em; font-weight: 600; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-empty-sub { font-size: .85em; max-width: 26em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-toolbar { display: flex; align-items: center; justify-content: space-between; gap: .5em; padding: .5em .9em .3em; }
      /* Keep the status dot and the session title as one left-aligned group so
         the gap does not depend on the title length; buttons stay on the right. */
      .bpnd-att-ssh-head { justify-content: flex-start; }
      .bpnd-att-ssh-head .bpnd-tool-btns { margin-left: auto; }
      .bpnd-att-ssh-head .bpnd-tool-btns .bpnd-menu-btn svg { display: inline-block; vertical-align: middle; }
      .bpnd-ssh-head-main { display: flex; align-items: center; gap: .5em; flex: 1 1 auto; min-width: 0; }
      .bpnd-ssh-head-main.is-draggable { cursor: grab; }
      .bpnd-ssh-head-main.is-draggable:active { cursor: grabbing; }
      .bpnd-ssh-head-main .bpnd-root { max-width: 100%; }
      .bpnd-tool-btns { display: flex; align-items: center; gap: .1em; flex: 0 0 auto; max-width: 0; opacity: 0; overflow: hidden; pointer-events: none; }
      .bpnd-tree > .bpnd-toolbar:hover .bpnd-tool-btns,
      .bpnd-tree:has(> .bpnd-rows > .bpnd-local-block:hover) > .bpnd-toolbar .bpnd-tool-btns,
      .bpnd-tree > .bpnd-toolbar:has(:focus-visible) .bpnd-tool-btns,
      .bpnd-tree:has(> .bpnd-rows > .bpnd-local-block :focus-visible) > .bpnd-toolbar .bpnd-tool-btns,
      .bpnd-attached-root:hover .bpnd-tool-btns,
      .bpnd-attached-root:has(:focus-visible) .bpnd-tool-btns,
      .bpnd-attached-ssh:hover .bpnd-tool-btns,
      .bpnd-attached-ssh:has(:focus-visible) .bpnd-tool-btns {
        max-width: 100%; opacity: 1; pointer-events: auto;
      }
      .bpnd-tool-btns .bpnd-menu-btn { font-size: ${1.05 * 1.5 * 0.8}em; }
      .bpnd-root { max-width: 70%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; font-size: .85em; color: var(--bpnd-ink, #0f1115); }
      .bpnd-toolbar > .bpnd-root { max-width: 100%; }
      .bpnd-rows { display: flex; flex-direction: column; overflow: auto; min-height: 0; flex: 1 1 auto; padding: .15em 0 .9em; }
      .bpnd-rows > * { flex: 0 0 auto; }
      .bpnd-local-block { display: flex; flex-direction: column; min-width: 0; }
      /* One row of empty space closes each tree area: a comfortable place to
         drop a dragged entry onto that area's root. */
      .bpnd-tail { flex: 0 0 auto; height: ${pxEm(27.95)}; margin: .1em .35em .25em; border-radius: 5px; border: 1px dashed transparent; transition: background .12s ease, border-color .12s ease; }
      .bpnd-tail.is-drop { border-color: rgba(112,168,255,.4); background: rgba(112,168,255,.07); }
      .bpnd-tail.is-drop-copy { border-color: rgba(124,207,138,.45); background: rgba(124,207,138,.08); }
      .bpnd-att-tail { margin: .1em .35em .35em; }
      .bpnd-attached { display: block; padding-bottom: .4em; }
      /* Collapsed SSH trees stay compact so blocks follow each other; an open
         tree may still take the remaining height. Every connected tree ends
         with one empty row, like the local tree's tail. */
      .bpnd-attached-ssh { flex: 0 0 auto; }
      .bpnd-attached-ssh.is-open { flex: 1 0 auto; }
      /* The empty tail and the gap up to the next separator still belong to
         the block visually, so hovering there must keep its actions shown. */
      .bpnd-attached-root, .bpnd-attached-ssh { position: relative; }
      .bpnd-attached-ssh::after,
      .bpnd-attached-root:has(+ .bpnd-attached-root)::after,
      .bpnd-attached:not(.bpnd-attached-ssh) > .bpnd-attached-root:last-child::after {
        content: '';
        position: absolute;
        left: 0;
        right: 0;
        bottom: -1em;
        height: 1em;
        z-index: 1;
      }
      .bpnd-attached:not(.bpnd-attached-ssh) > .bpnd-attached-root:last-child::after {
        bottom: -1.4em;
        height: 1.4em;
      }
      .bpnd-att-sep { height: 0; margin: .95em .6em .75em; border-top: 1px solid rgba(127,127,127,.32); }
      /* Match the top offset of the local workspace header: the SSH title row
         starts half an em below its separator, as the local one does from the
         panel edge. */
      .bpnd-attached-ssh > .bpnd-att-sep { margin-bottom: 0; }
      .bpnd-connection-tabs { display: flex; align-items: center; gap: .15em; margin: .7em .6em 0; border-bottom: 1px solid rgba(127,127,127,.28); }
      .bpnd-connection-tab { margin-bottom: -1px; padding: .25em .55em; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--bpnd-ink-3, #81858c); font: inherit; font-size: .85em; font-weight: 600; cursor: pointer; }
      .bpnd-connection-tab:hover { color: var(--bpnd-ink, #0f1115); background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-connection-tab.is-active { color: var(--bpnd-ink, #0f1115); border-bottom-color: var(--bpnd-ink-2, #61666b); }
      .bpnd-mcp-panel { display: flex; flex-direction: column; gap: .15em; flex: 0 0 auto; padding-bottom: .5em; }
      .bpnd-mcp-toolbar { display: flex; align-items: center; gap: .35em; padding: .35em .6em .2em; }
      .bpnd-mcp-heading { flex: 1 1 auto; min-width: 0; font-size: .85em; font-weight: 600; color: var(--bpnd-ink, #0f1115); }
      .bpnd-mcp-tool { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; font-size: .78em; padding: .16em .55em; }
      .bpnd-mcp-tool svg { width: 1em; height: 1em; }
      .bpnd-mcp-hint { padding: 0 .85em .2em; font-size: .72em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-mcp-error { padding: .15em .85em .3em; font-size: .8em; color: var(--bpnd-error, #e5534b); overflow-wrap: anywhere; }
      .bpnd-mcp-empty { padding: .55em .85em .7em; font-size: .8em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-mcp-list { display: flex; flex-direction: column; gap: .35em; padding: .15em .5em 0; }
      .bpnd-mcp-card { display: flex; flex-direction: column; gap: .22em; padding: .45em .55em; border: 1px solid rgba(127,127,127,.28); border-radius: 6px; background: rgba(127,127,127,.035); }
      .bpnd-mcp-card-head { display: flex; align-items: center; gap: .4em; }
      .bpnd-mcp-card-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: .85em; font-weight: 600; }
      .bpnd-mcp-badge { flex: 0 0 auto; font-size: .7em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-mcp-url { font-size: .72em; color: var(--bpnd-ink-3, #81858c); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-mcp-status { display: flex; align-items: center; gap: .35em; font-size: .76em; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-mcp-actions { display: flex; flex-wrap: wrap; gap: .25em; margin-top: .12em; }
      .bpnd-mcp-actions .bpnd-dialog-btn { font-size: .76em; padding: .14em .55em; }
      .bpnd-mcp-link { display: inline-block; width: max-content; max-width: 100%; color: var(--bpnd-accent, #4176e6); font-size: .78em; text-decoration: none; overflow-wrap: anywhere; }
      .bpnd-mcp-link:hover { text-decoration: underline; }
      .bpnd-mcp-link-button { border: 0; background: transparent; font: inherit; font-size: .78em; padding: 0; cursor: pointer; }
      .bpnd-mcp-link-button:disabled { opacity: .5; cursor: default; }
      .bpnd-mcp-field { display: flex; flex-direction: column; gap: .18em; margin-top: .45em; }
      .bpnd-mcp-label { font-size: .8em; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-mcp-dialog .bpnd-dialog-sub { margin: .2em 0 0; }
      .bpnd-mcp-chat { display: flex; flex-direction: column; gap: .25em; width: 100%; max-width: var(--dsh-composer-card-max-width, 912px); margin-inline: auto; font-size: .8em; }
      .bpnd-mcp-chat-host { display: block; flex: 0 0 auto; box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; padding-inline: var(--dsh-composer-side-clearance, 16px); }
      .bpnd-mcp-chat-bar { display: flex; align-items: center; flex-wrap: wrap; gap: .35em; padding: 0; }
      .bpnd-mcp-chat-toggle { font-size: .82em; padding: .16em .6em; }
      .bpnd-mcp-chat-more { flex: 0 0 auto; border: 0; border-radius: 4px; background: transparent; color: var(--bpnd-ink-3, #81858c); font: inherit; font-size: .8em; padding: .16em .45em; cursor: pointer; }
      .bpnd-mcp-chat-more:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); color: var(--bpnd-ink, #0f1115); }
      .bpnd-mcp-chip { display: inline-flex; align-items: center; gap: .3em; max-width: 100%; font-size: .8em; color: var(--bpnd-ink-2, #61666b); white-space: nowrap; }
      .bpnd-mcp-chip-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .bpnd-mcp-priority-star { flex: 0 0 auto; border: 0; border-radius: 3px; background: transparent; color: var(--bpnd-ink-3, #81858c); font: inherit; font-size: 1em; line-height: 1; padding: .15em .3em; cursor: pointer; opacity: .7; }
      .bpnd-mcp-priority-star:hover:not(:disabled) { color: var(--bpnd-ink, #0f1115); opacity: 1; background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-mcp-priority-star.is-on { color: var(--bpnd-warn, #d29922); opacity: 1; }
      .bpnd-mcp-priority-star:disabled { opacity: .35; cursor: default; }
      .bpnd-mcp-detach { flex: 0 0 auto; border: 0; border-radius: 3px; background: transparent; color: var(--bpnd-ink-3, #81858c); font: inherit; font-size: 1em; line-height: 1; padding: .05em .2em; cursor: pointer; opacity: .7; }
      .bpnd-mcp-detach:hover:not(:disabled) { color: var(--bpnd-ink, #0f1115); background: var(--bpnd-hover, rgba(38,49,72,.06)); opacity: 1; }
      .bpnd-mcp-detach:disabled { opacity: .35; cursor: default; }
      .bpnd-mcp-chat-list { display: flex; flex-direction: column; gap: .2em; margin: 0 .15em; padding: .25em; border: 1px solid rgba(127,127,127,.25); border-radius: 5px; background: rgba(127,127,127,.035); max-height: 12em; overflow: auto; }
      .bpnd-mcp-chat-row { display: flex; align-items: center; flex-wrap: wrap; gap: .35em; }
      .bpnd-mcp-chat-choice { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: .35em; border: 0; background: transparent; color: inherit; font: inherit; padding: .2em .3em; border-radius: 4px; text-align: left; cursor: pointer; }
      .bpnd-mcp-chat-choice:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-mcp-chat-choice:disabled { opacity: .5; cursor: default; }
      .bpnd-mcp-chat-mark { flex: 0 0 auto; width: .9em; color: var(--bpnd-ink, #0f1115); }
      .bpnd-mcp-chat-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-mcp-chat-auth { flex: 0 0 auto; font-size: .85em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-mcp-chat .bpnd-mcp-error { padding: .15em .25em .1em; }
      .bpnd-mcp-chat-detail { flex: 1 0 100%; min-width: 0; padding: 0 .3em; color: var(--bpnd-ink-3, #81858c); font-size: .78em; overflow-wrap: anywhere; user-select: text; }
      .bpnd-att-form { padding: .1em .9em .45em; }
      .bpnd-att-input { box-sizing: border-box; width: 100%; height: 2.1em; padding: 0 .45em; font: inherit; color: inherit; background: rgba(127,127,127,.08); border: 1px solid rgba(127,127,127,.35); border-radius: 4px; outline: none; }
      .bpnd-att-input:focus { border-color: rgba(112,168,255,.85); }
      .bpnd-att-error { padding: .1em .9em .45em; color: var(--bpnd-error, #d1242f); font-size: .85em; }
      .bpnd-att-hint { padding: .1em .9em .45em; font-size: .85em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-att-note { padding: .1em .9em .5em; font-size: .85em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-att-row { position: relative; display: flex; align-items: center; gap: ${pxEm(7.15)}; height: ${pxEm(27.95)}; padding-right: .45em; cursor: default; user-select: none; }
      .bpnd-att-row:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-att-row.is-selected { background: rgba(112,168,255,.18); }
      .bpnd-att-row.is-selected:hover { background: rgba(112,168,255,.24); }
      .bpnd-att-row.is-root { cursor: pointer; }
      .bpnd-att-chev { width: ${pxEm(11.05)}; display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; color: var(--bpnd-ink-3, #81858c); }
.bpnd-att-chev.is-empty { visibility: hidden; }
.bpnd-att-icon { display: inline-flex; align-items: center; flex: 0 0 auto; }
.bpnd-att-name { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.bpnd-tool-btns .bpnd-menu-btn:disabled { opacity: .35; cursor: default; }
.bpnd-tool-btns .bpnd-menu-btn:disabled:hover { background: transparent; border-color: transparent; }
      .bpnd-att-badge { flex: 0 0 auto; font-size: .78em; color: var(--bpnd-ink-3, #81858c); }
      /* Same dot as the SSH-sessions list in the left sidebar
         (ssh-sessions.js .dot): the two markers must look identical in both
         schemes. */
      .bpnd-att-ssh-state { width: 6px; height: 6px; border-radius: 50%; flex: 0 0 auto; background: currentColor; opacity: .25; }
      .bpnd-att-ssh-state.is-on { background: #3fb950; opacity: 1; }
      .bpnd-att-ssh-state.is-busy, .bpnd-att-ssh-state.is-warn { background: #d29922; opacity: 1; }
      .bpnd-att-ssh-state.is-err { background: #e5534b; opacity: 1; }
      .bpnd-att-badge.is-writable { color: var(--bpnd-ok, #1a7f37); opacity: .95; }
      @font-face { font-family: bpnd-seti; src: url(data:font/woff;base64,${SETI_FONT}) format('woff'); }
      .bpnd-seti { display: inline-flex; align-items: center; justify-content: center; width: ${pxEm(11.05)}; height: 1.25em; flex: 0 0 auto; font-family: bpnd-seti; font-size: 1.45em; line-height: 1; transform: translateY(.07em); }
      .bpnd-row-drag.is-seti { gap: ${pxEm(7.15)}; }
      .bpnd-row { position: relative; display: flex; align-items: center; gap: ${pxEm(7.15)}; height: ${pxEm(27.95)}; padding-right: .6em; cursor: default; user-select: none; outline: none; }
      .bpnd-guides { position: absolute; inset: 0; pointer-events: none; }
      .bpnd-guide-line { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(0,0,0,.2); opacity: 0; transition: opacity .16s ease; }
      .bpnd-rows:hover .bpnd-guide-line { opacity: 1; }
      .bpnd-guide-line.is-active { background: rgba(0,0,0,.5); opacity: 1; }
      body[data-ds-dark-theme] .bpnd-guide-line { background: rgba(255,255,255,.15); }
      body[data-ds-dark-theme] .bpnd-guide-line.is-active { background: rgba(255,255,255,.5); }
      .bpnd-row-drag { display: flex; align-items: center; gap: ${pxEm(7.15)}; min-width: 0; flex: 0 1 auto; cursor: pointer; }
      .bpnd-row:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-row:focus-visible { box-shadow: inset 0 0 0 1px rgba(127,127,127,.55); }
      .bpnd-row.is-drag { opacity: .5; }
      .bpnd-row.is-cut { opacity: .55; }
      .bpnd-row.is-selected { background: rgba(112,168,255,.12); }
      .bpnd-row.is-selected:hover { background: rgba(112,168,255,.18); }
      .bpnd-tree.is-plain .bpnd-row.is-selected { background: rgba(127,127,127,.18); }
      .bpnd-tree.is-plain .bpnd-row.is-selected:hover { background: rgba(127,127,127,.24); }
      .bpnd-tree.is-plain .bpnd-rename { border-color: rgba(127,127,127,.55); }
      .bpnd-tree.is-plain .bpnd-rename:focus { outline: none; box-shadow: inset 0 0 0 1px rgba(127,127,127,.55); }
      .bpnd-tree.is-plain .bpnd-rename::selection { background: rgba(120,175,255,.55); color: inherit; }
      body[data-ds-dark-theme] .bpnd-tree.is-plain .bpnd-rename::selection { background: #3a77d3; }
      .bpnd-row.is-drop { background: rgba(112,168,255,.16); box-shadow: inset 0 0 0 1px rgba(112,168,255,.55); }
      .bpnd-row.is-drop-copy { background: rgba(124,207,138,.16); box-shadow: inset 0 0 0 1px rgba(124,207,138,.55); }
      .bpnd-row.is-editing { cursor: default; }
      .bpnd-rename { flex: 1 1 auto; min-width: 0; height: ${pxEm(23.4)}; background: rgba(127,127,127,.08); border: 1px solid rgba(112,168,255,.85); border-radius: 4px; color: inherit; font: inherit; padding: 0 .35em; outline: none; }
      .bpnd-rename:disabled { opacity: .6; }
      .bpnd-chev { width: ${pxEm(11.05)}; display: inline-flex; align-items: center; justify-content: center; color: var(--bpnd-ink-3, #81858c); flex: 0 0 auto; cursor: pointer; }
      .bpnd-chev.is-empty { visibility: hidden; }
      .bpnd-icon { flex: 0 0 auto; display: block; overflow: visible; }
      .bpnd-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-note { height: 1.85em; display: flex; align-items: center; color: var(--bpnd-ink-3, #81858c); font-size: .92em; }
      .bpnd-note.is-error { color: var(--bpnd-error, #d1242f); opacity: .9; }

      /* File area: the editor fills the pane; the paged preview stays for big files. */
      .bpnd-editor-body { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
      /* The strip above a document (search lens, Browser/Source switch) sits on
         the editor canvas and shares its colour. */
      .bpnd-doc-toolbar { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: .35em; padding: .3em .8em; border-bottom: 1px solid #e5e5e5; background: #ffffff; }
      [data-ds-dark-theme] .bpnd-doc-toolbar { border-bottom-color: #2b2b2b; background: #1f1f1f; }
      .bpnd-doc-toolbar-left, .bpnd-doc-toolbar-actions { display: flex; align-items: center; gap: .35em; min-width: 0; }
      .bpnd-tool-btn { display: inline-flex; align-items: center; justify-content: center; width: 1.9em; height: 1.9em; padding: 0; border: 1px solid rgba(127,127,127,.25); border-radius: 4px; background: transparent; color: var(--bpnd-icon, #353638); font: inherit; font-size: 1em; line-height: 1; cursor: pointer; }
      .bpnd-tool-btn:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-tool-btn:disabled { opacity: .3; cursor: default; }
      .bpnd-view-btn { background: transparent; border: 1px solid rgba(127,127,127,.25); color: var(--bpnd-ink-2, #61666b); border-radius: 4px; font: inherit; font-size: 1em; line-height: 1.7; padding: 0 .55em; cursor: pointer; }
      .bpnd-view-btn:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); color: var(--bpnd-ink, #0f1115); }
      .bpnd-view-btn.is-active { background: rgba(112,168,255,.18); border-color: rgba(112,168,255,.45); color: var(--bpnd-ink, #0f1115); }
      .bpnd-preview { flex: 1 1 auto; min-height: 0; overflow: auto; padding: .8em 1.2em; }
      .bpnd-preview.is-html { padding: 0; display: flex; }
      .bpnd-csv { padding: .4em .6em; }
      .bpnd-csv table { border-collapse: collapse; font-size: .92em; }
      .bpnd-csv th, .bpnd-csv td { border: 1px solid rgba(127,127,127,.3); padding: .2em .55em; text-align: left; vertical-align: top; white-space: pre; }
      .bpnd-csv th { position: sticky; top: 0; background: rgba(127,127,127,.12); font-weight: 600; }
      .bpnd-csv-note { margin-top: .6em; font-size: .85em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-html-frame { flex: 1 1 auto; width: 100%; height: 100%; border: 0; background: #fff; }
      .bpnd-md { line-height: 1.6; }
      .bpnd-md > :first-child { margin-top: 0; }
      .bpnd-md h1, .bpnd-md h2, .bpnd-md h3, .bpnd-md h4 { line-height: 1.3; margin: 1em 0 .45em; }
      .bpnd-md h1 { font-size: 1.5em; }
      .bpnd-md h2 { font-size: 1.3em; }
      .bpnd-md h3 { font-size: 1.15em; }
      .bpnd-md h4 { font-size: 1em; }
      .bpnd-md p { margin: .55em 0; }
      .bpnd-md ul, .bpnd-md ol { padding-left: 1.5em; margin: .5em 0; }
      .bpnd-md li { margin: .15em 0; }
      .bpnd-md a { color: var(--bpnd-accent, #4176e6); }
      .bpnd-md code { font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace; background: rgba(127,127,127,.13); padding: .05em .3em; border-radius: 3px; font-size: .92em; }
      .bpnd-md pre { background: rgba(127,127,127,.1); padding: .6em .8em; border-radius: 6px; overflow: auto; }
      .bpnd-md pre code { background: transparent; padding: 0; font-size: 1em; }
      .bpnd-md blockquote { margin: .6em 0; padding: .1em .9em; border-left: 3px solid rgba(112,168,255,.45); color: var(--bpnd-ink-2, #61666b); }
      .bpnd-md table { border-collapse: collapse; margin: .6em 0; }
      .bpnd-md th, .bpnd-md td { border: 1px solid rgba(127,127,127,.3); padding: .25em .55em; }
      .bpnd-md img { max-width: 100%; height: auto; }
      .bpnd-md hr { border: 0; border-top: 1px solid rgba(127,127,127,.25); margin: 1em 0; }
      .bpnd-image-body { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
      .bpnd-image-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 1em; }
      .bpnd-image-canvas { display: inline-flex; min-width: 100%; min-height: 100%; align-items: center; justify-content: center; }
      .bpnd-image-canvas img { display: block; }
      .bpnd-pdf-host { display: flex; flex-direction: column; align-items: center; gap: .8em; }
      .bpnd-pdf-page { display: block; background: #fff; box-shadow: 0 .2em .8em rgba(0,0,0,.35); border-radius: 2px; }
      .bpnd-image-tools { position: absolute; top: .55em; right: .75em; z-index: 2; display: flex; align-items: center; gap: .1em; padding: .1em .25em; border-radius: 6px; border: 1px solid rgba(127,127,127,.28); background: rgba(127,127,127,.16); backdrop-filter: blur(2px); }
      .bpnd-image-tool { background: transparent; border: 0; color: inherit; font: inherit; font-size: .8em; line-height: 1.7; padding: 0 .4em; border-radius: 4px; cursor: pointer; }
      .bpnd-image-tool:hover { background: rgba(127,127,127,.22); }
      .bpnd-image-zoom { font-size: .8em; color: var(--bpnd-ink-2, #61666b); min-width: 3.2em; text-align: center; font-variant-numeric: tabular-nums; }
      /* The find card shares the canvas with the code, so the strip around it is
         painted in the editor colour instead of the panel colour. */
      .bpnd-cm-wrap { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; background: #ffffff; }
      [data-ds-dark-theme] .bpnd-cm-wrap { background: #1f1f1f; }
      /* The find card is a normal block above the editor, so the code is pushed
         down instead of being covered. The runaway drag-scroll it used to cause
         came from the hidden built-in panel, not from this layout. */
      .bpnd-find { flex: 0 0 auto; align-self: flex-start; width: min(38em, calc(100% - .9em)); margin: .35em .45em; box-sizing: border-box; display: grid; grid-template-columns: 1.9em minmax(0, 1fr) auto; align-items: center; gap: .28em .25em; padding: .35em; border: 1px solid #d4d4d4; border-radius: 5px; background: #ffffff; color: var(--bpnd-ink, #0f1115); box-shadow: 0 .35em 1.2em rgba(0,0,0,.18); }
      [data-ds-dark-theme] .bpnd-find { background: #1f1f1f; border-color: #3c3c3c; box-shadow: 0 .35em 1.2em rgba(0,0,0,.45); }
      .bpnd-find-row { display: contents; }
      .bpnd-find-controls { display: flex; align-items: center; gap: .2em; justify-self: start; }
      .bpnd-find-input { min-width: 0; height: 1.9em; box-sizing: border-box; padding: 0 .4em; border: 1px solid #d4d4d4; border-radius: 3px; background: #ffffff; color: var(--bpnd-ink, #0f1115); font: inherit; }
      [data-ds-dark-theme] .bpnd-find-input { background: #2a2a2a; border-color: #3c3c3c; }
      .bpnd-find-count { flex: 0 0 auto; min-width: 0; font-size: 1em; color: var(--bpnd-ink-3, #81858c); text-align: right; white-space: nowrap; }
      .bpnd-find-btn { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 1.9em; height: 1.9em; padding: 0; border: 1px solid transparent; border-radius: 3px; background: transparent; color: var(--bpnd-icon, #353638); font: inherit; font-size: 1em; cursor: pointer; }
      .bpnd-find-gutter { flex: 0 0 auto; width: 1.9em; }
      .bpnd-find-btn:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-find-btn:disabled { opacity: .35; cursor: default; background: transparent; }
      .bpnd-find-btn.is-active { background: rgba(112,168,255,.28); border-color: rgba(112,168,255,.5); opacity: 1; }
      .bpnd-find-btn.is-invalid { color: var(--bpnd-error, #d1242f); opacity: 1; }
      .bpnd-find-panel { display: none !important; }
      .cm-panels:has(.bpnd-find-panel) { display: none !important; }
      .cm-searchMatch { background: rgba(255,196,0,.22) !important; }
      .cm-searchMatch-selected { background: rgba(255,140,0,.42) !important; }
      .bpnd-external-note { flex: 0 0 auto; display: flex; align-items: center; gap: .5em; padding: .3em .8em; font-size: .78em; background: rgba(246,190,96,.12); border-bottom: 1px solid rgba(246,190,96,.35); }
      .bpnd-external-note.is-error { background: rgba(229,83,75,.1); border-bottom-color: rgba(229,83,75,.35); }
      .bpnd-external-text { flex: 1 1 auto; min-width: 0; }
      .bpnd-external-action { flex: 0 0 auto; background: transparent; border: 1px solid rgba(127,127,127,.4); color: inherit; border-radius: 4px; font: inherit; font-size: .95em; padding: .1em .6em; cursor: pointer; }
      .bpnd-external-action:hover { background: rgba(127,127,127,.16); }
      .bpnd-external-dismiss { flex: 0 0 auto; background: transparent; border: 0; color: var(--bpnd-icon, #353638); cursor: pointer; font: inherit; line-height: 1; padding: 0 .2em; }
      .bpnd-external-dismiss:hover { background: var(--bpnd-hover, rgba(38,49,72,.06)); }
      .bpnd-cm { display: flex; flex: 1 1 auto; min-height: 0; overflow: hidden; }
      .bpnd-add-to-chat { position: absolute; z-index: 6; display: inline-flex; align-items: center; padding: .25em .65em; border-radius: 5px; border: 1px solid rgba(127,127,127,.35); background: #f6f7f9; color: var(--bpnd-ink, #0f1115); font: inherit; font-size: 1em; line-height: 1.5; cursor: pointer; box-shadow: 0 .35em 1.2em rgba(0,0,0,.28); white-space: nowrap; }
      [data-ds-dark-theme] .bpnd-add-to-chat { background: #141d2f; }
      .bpnd-add-to-chat:hover { background: #d1e1fb; border-color: rgba(112,168,255,.5); }
      [data-ds-dark-theme] .bpnd-add-to-chat:hover { background: #2e4469; border-color: rgba(112,168,255,.5); }
      .bpnd-add-to-chat:focus-visible { outline: 2px solid rgba(112,168,255,.85); outline-offset: 1px; }
      .bpnd-cm-wrap .cm-selectionBackground { transition: opacity .12s ease; }
      .bpnd-cm-wrap:not(:focus-within) .cm-selectionBackground { opacity: .45; }
      .bpnd-cm .cm-editor { flex: 1 1 auto; min-width: 0; }
      .bpnd-readonly-note { flex: 0 0 auto; padding: .45em .9em; font-size: .82em; color: var(--bpnd-ink-2, #61666b); background: rgba(246,190,96,.1); border-bottom: 1px solid rgba(127,127,127,.18); }
      .bpnd-code { position: relative; flex: 1 1 auto; min-height: 0; overflow: auto; padding: .35em 0 .9em; font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace; font-size: 1em; line-height: 1.6; tab-size: 4; }
      .bpnd-line { display: flex; width: max-content; min-width: 100%; min-height: 1.6em; }
      .bpnd-line:hover { background: rgba(127,127,127,.08); }
      .bpnd-ln { flex: 0 0 auto; width: var(--bpnd-ln-width, 3.2ch); padding-right: .9em; text-align: right; color: var(--bpnd-ink-3, #81858c); user-select: none; font-variant-numeric: tabular-nums; }
      .bpnd-src { flex: 1 1 auto; white-space: pre; padding-right: 1.4em; }
      .bpnd-more { display: block; margin: .6em auto .2em; background: transparent; border: 1px solid rgba(127,127,127,.3); color: var(--bpnd-ink-2, #61666b); border-radius: 5px; padding: .1em .8em; font: inherit; font-size: .82em; cursor: pointer; }
      .bpnd-more:hover:not(:disabled) { background: var(--bpnd-hover, rgba(38,49,72,.06)); color: var(--bpnd-ink, #0f1115); }
      .bpnd-more:disabled { cursor: default; opacity: .45; }
      .bpnd-inline-error { padding: .1em .9em .3em; color: var(--bpnd-error, #d1242f); font-size: .85em; }
      .bpnd-status { display: flex; align-items: center; gap: .7em; min-width: 0; padding: .3em .9em; border-top: 1px solid rgba(127,127,127,.18); font-size: .78em; }
      .bpnd-status-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-status-lint { flex: 0 0 auto; display: inline-flex; align-items: center; gap: .3em; height: 1.7em; padding: 0 .35em 0 .45em; border-radius: .35em; color: var(--bpnd-error, #e5534b); background: rgba(229,83,75,.1); font-size: 1.05em; font-variant-numeric: tabular-nums; }
      .bpnd-status-lint-dot { flex: 0 0 auto; width: .45em; height: .45em; border-radius: 50%; background: currentColor; }
      .bpnd-status-lint-count { white-space: nowrap; }
      .bpnd-status-lint-nav { display: inline-flex; align-items: center; justify-content: center; width: 1.35em; height: 1.35em; padding: 0; border: 0; border-radius: .2em; background: transparent; color: inherit; font: inherit; cursor: pointer; }
      .bpnd-status-lint-nav:hover { background: rgba(229,83,75,.18); }
      .bpnd-status-lint-nav:focus-visible { outline: 1px solid currentColor; outline-offset: 1px; }
      .bpnd-status-lint-nav.is-active { background: rgba(229,83,75,.24); }
      .bpnd-problems { flex: 0 0 auto; display: flex; flex-direction: column; min-height: 0; max-height: 40%; border-top: 1px solid rgba(127,127,127,.2); background: rgba(127,127,127,.04); }
      .bpnd-problems-resize { flex: 0 0 auto; height: .6em; cursor: row-resize; touch-action: none; }
      .bpnd-problems-resize::after { content: ''; display: block; width: 2.4em; height: 2px; margin: .2em auto 0; border-radius: 1px; background: rgba(127,127,127,.35); }
      .bpnd-problems-resize:hover { background: rgba(112,168,255,.18); }
      .bpnd-problems-resize:hover::after { background: rgba(112,168,255,.8); }
      .bpnd-problems-head { display: flex; align-items: center; gap: .5em; padding: .25em .9em; font-size: .9em; color: var(--bpnd-ink, #0f1115); border-bottom: 1px solid rgba(127,127,127,.15); }
      .bpnd-problems-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bpnd-problems-close { display: inline-flex; align-items: center; justify-content: center; width: 1.5em; height: 1.5em; padding: 0; border: 0; border-radius: .2em; background: transparent; color: inherit; font: inherit; cursor: pointer; }
      .bpnd-problems-close:hover { background: rgba(127,127,127,.14); }
      .bpnd-problems-list { flex: 1 1 auto; min-height: 0; overflow: auto; outline: none; }
      .bpnd-problems-list:focus-visible { outline: 1px solid rgba(112,168,255,.45); outline-offset: -1px; }
      .bpnd-problem { display: flex; align-items: baseline; gap: .6em; box-sizing: border-box; width: max-content; min-width: 100%; padding: .3em .9em; border-left: 2px solid transparent; cursor: pointer; font-size: 1em; white-space: nowrap; }
      .bpnd-problem:hover { background: rgba(127,127,127,.08); }
      .bpnd-problem.is-active { background: rgba(229,83,75,.16); border-left-color: var(--bpnd-error, #e5534b); }
      .bpnd-problem-line { flex: 0 0 auto; min-width: 5.25em; color: var(--bpnd-error, #e5534b); font-variant-numeric: tabular-nums; }
      .bpnd-problem-message { flex: 0 0 auto; }
      .bpnd-problem-code { flex: 0 0 auto; font-family: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace; font-size: .95em; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-status-meta { flex: 0 0 auto; margin-left: auto; white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--bpnd-ink-3, #81858c); }
      .bpnd-notice { padding: 2.2em 1.2em; text-align: center; color: var(--bpnd-ink-2, #61666b); }
      .bpnd-error-stack { flex: 1 1 auto; min-height: 0; margin: 0; padding: 1em; overflow: auto; white-space: pre-wrap; font-size: .82em; user-select: text; }
      .bpnd-notice.is-error { color: var(--bpnd-error, #d1242f); opacity: .95; }
      .bpnd-notice-sub { padding: 0 1.2em 2em; text-align: center; color: var(--bpnd-ink-3, #81858c); font-size: .85em; overflow-wrap: break-word; }
      .bpnd-tab-title { display: inline-flex; align-items: center; gap: .35em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    `

    return {
      name: ID,

      inject: ['slots', 'locale', 'sidebarRightTabs', 'sessions', 'remote', 'remote.workspaceFiles', 'remote.commands'],

      apply(ctx) {
        // The header prints the workspace path; the sessions service owns the cwd.
        sessionsService = ctx.get('sessions')
        // The session-header button opens this page; the sidebar service is read
        // lazily there, so this plugin still registers its tab type early (the
        // address routing prefers the earlier registration on a tie).
        pluginContext = ctx
        // Host-backed user settings (zoom, hidden files), with a local mirror.
        // Optional: a composition without the settings service still works.
        ctx.inject(['configForms'], (child) => { initSettings(child) })
        ctx.effect(() => ctx.locale.register(NS, dicts), 'bpnd-ide: dictionaries')
        // The SSH sessions block lives at the bottom of the left sidebar. It is
        // independent of the IDE tab and of the local workspace.
        ctx.effect(() => startSshSessions(ctx, ctx.locale.bind(NS), clientDebugLog), 'bpnd-ide: ssh sessions block')
        ctx.effect(() => startTooltips(), 'bpnd-ide: tooltips')
        ctx.effect(() => {
          syncDebugClientSetting()
          return () => { void stopDebugClient() }
        }, 'bpnd-ide: opt-in debug logger')

        // Inject the SSH chip chrome once for every composer in this profile.
        // The chip's own spacing stays the core one: no plugin margins.
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined
          const style = document.createElement('style')
          style.dataset.bpndComposerChips = 'true'
          style.textContent = COMPOSER_CHIP_CSS
          document.head.append(style)
          return () => style.remove()
        }, 'bpnd-ide: composer chip spacing')

        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined
          const style = document.createElement('style')
          style.dataset.bpndDraftChipRemove = 'true'
          style.textContent = DRAFT_REMOVE_CSS
          document.head.append(style)
          return () => style.remove()
        }, 'bpnd-ide: draft reference remove style')

        // Dragged entries become native composer reference chips: `ref` is what
        // the chip opens, `clipboardText` is what the model receives.
        const insertChatRefs = (sessionId, references) => {
          const actions = composerActions.get(sessionId)
          if (actions === undefined) return false
          // The full session facade owns insertReference and focus; the
          // public InputActions face exposes neither.
          const actx = sessionsService?.scope?.(sessionId)
          const conversation = actx?.get?.('conversation')
          const input = conversation?.input?.for?.(actx)
          let inserted = 0
          let first = true
          for (const reference of references) {
            let placed = false
            if (reference.source !== undefined && typeof actions.captureInsertion === 'function') {
              const captured = actions.captureInsertion()
              let span = captured.start === captured.end ? captured : { ...captured, start: captured.end }
              // Do not glue the first chip to the preceding word: the composer
              // trigger only recognizes a reference at a word boundary, and a
              // flush chip looks broken. Later chips are separated by the
              // trailing space insertReference adds.
              const state = first ? composerStates.get(sessionId) : undefined
              if (state !== undefined && span.start > 0 && typeof state.draft === 'string'
                && typeof actions.insertText === 'function') {
                const before = state.draft[composerClipboardOffset(state, span.start) - 1]
                if (before !== undefined && !/\s/u.test(before) && actions.insertText(' ', span)) {
                  const next = actions.captureInsertion()
                  span = next.start === next.end ? next : { ...next, start: next.end }
                }
              }
              if (input?.insertReference?.(reference, span) === true) placed = true
            }
            if (!placed && typeof actions.insertQuote === 'function') {
              placed = actions.insertQuote(reference.clipboardText ?? reference.ref, {
                label: reference.label,
                title: reference.label,
              })
            }
            if (placed) inserted += 1
            first = false
          }
          if (inserted === 0) return false
          actions.persistDraft()
          // Leave the keyboard in the composer with the caret after the last
          // inserted chip, so typing continues the thought without a click.
          if (typeof input?.focus === 'function') input.focus()
          return true
        }

        // Code chips carry the full range in `ref`, and a server chip a bare
        // connection token. Dedicated sources own their serialization and open
        // the file at the referenced line (or the IDE page) on click.
        ctx.inject(['inputTriggers'], (child) => {
          const inputTriggers = child.inputTriggers
          if (inputTriggers === undefined || typeof inputTriggers.registerSource !== 'function') return
          const openReference = (session, reference) => {
            const sidebar = pluginContext?.get?.('sidebarRight')
            if (sidebar === undefined) return false
            if (sshConnectionOfToken(reference.ref) !== null) {
              if (typeof sidebar.openTabIn === 'function') sidebar.openTabIn(session.sessionId, KIND)
              else if (typeof sidebar.openTab === 'function') sidebar.openTab(KIND)
              else return false
              return true
            }
            const target = referenceTargetOf(reference.ref)
              ?? (typeof reference.ref === 'string' && reference.ref.startsWith('dsh-resource://')
                ? linkTargetOf(reference.ref)
                : null)
            if (target === null) return false
            if (typeof sidebar.openTabIn === 'function') sidebar.openTabIn(session.sessionId, KIND)
            else if (typeof sidebar.openTab === 'function') sidebar.openTab(KIND)
            else return false
            deliverLinkTarget(session.sessionId, target)
            return true
          }
          const source = (name, order) => ({
            trigger: '@',
            name,
            showGroupTitle: false,
            order,
            candidates: async () => [],
            onPick: () => undefined,
            codec: {
              clipboardText: (ref) => ref,
              serialize: (ref) => Promise.resolve(ref),
            },
            openReference,
          })
          ctx.effect(() => inputTriggers.registerSource(source('bpnd-ide', 100)), 'bpnd-ide: reference source')
          ctx.effect(() => inputTriggers.registerSource(source('bpnd-ssh', 101)), 'bpnd-ide: ssh reference source')
        })

        // Invisible composer bridge: it captures the per-Session input actions
        // the panel cannot reach from a sidebar tab.
        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: ID,
          order: 50,
        }, ComposerBridge)), 'bpnd-ide: composer bridge')

        // The MCP selector lives above the composer card, not below it: a
        // full-width composer-input dock is the slot DSH allocates for it.
        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: `${ID}.mcp-chat`,
          order: 60,
          locale: NS,
        }, (props) => h(McpChatBar, {
          ...props,
          key: props.sessionId,
          remote: ctx.remote,
        }))), 'bpnd-ide: MCP chat selector')

        // The terminal and Agent commands docks are owned here, once per
        // session, and teleported either into the IDE column or below the
        // prompt and its status bar in the conversation column. The slot entry
        // itself is only the anchor/portal target host; its flex order and
        // full-width basis put it on a new line under the status row.
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: `${ID}.chat-dock`,
          order: 100,
          locale: NS,
        }, (props) => h(ChatDock, {
          ...props,
          key: props.sessionId,
          remote: ctx.remote,
          primary: true,
        }))), 'bpnd-ide: chat dock')

        // One user-text rule turns our SSH references in the transcript into a
        // compact blue link; the keyed inline slot supplies its renderer.
        // Register the renderer for our text node the way the shipped package
        // registers its own nodes: through the node seat itself.
        ctx.effect(() => ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
          name: 'conversation.user.text.node',
          key: SSH_USER_TEXT_ID,
          priority: 100,
        }, SshUserTextNode)), 'bpnd-ide: ssh user text node')
        ctx.effect(() => ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
          name: 'conversation.user.text.node',
          key: ATTACHED_USER_TEXT_ID,
          priority: 100,
        }, AttachedUserTextNode)), 'bpnd-ide: attached user text node')
        ctx.effect(() => ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
          name: 'conversation.user.text.node',
          key: WORKSPACE_USER_TEXT_ID,
          priority: 100,
        }, AttachedUserTextNode)), 'bpnd-ide: workspace user text node')
        ctx.inject(['uiConversation'], (child) => {
          child.effect(() => child.uiConversation.userText.register(SSH_USER_TEXT_RULE), 'bpnd-ide: ssh user text rule')
          child.effect(() => child.uiConversation.userText.register(ATTACHED_USER_TEXT_RULE), 'bpnd-ide: attached user text rule')
          child.effect(() => child.uiConversation.userText.register(WORKSPACE_USER_TEXT_RULE), 'bpnd-ide: workspace user text rule')
        })
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined
          const style = document.createElement('style')
          style.dataset.bpndUserRef = 'true'
          style.textContent = USER_REF_CSS
          document.head.append(style)
          return () => style.remove()
        }, 'bpnd-ide: user reference style')

        // The chat renders a `dsh-resource://ssh/…` reference as a link only
        // when a provider serves the `ssh` protocol. This one publishes the
        // remote file's metadata, the job the shipped `file` provider does for
        // workspace paths.
        ctx.inject(['resources'], (child) => {
          child.effect(() => child.resources.register({
            protocol: 'ssh',
            async *open(address, { signal }) {
              const target = sshAddressTarget(address)
              if (target === null) {
                yield { ok: false, error: { code: 'ssh-resource/unsupported-address', message: String(address) } }
                return
              }
              if (signal.aborted) return
              const result = await sshBridge('fs', {
                id: target.connectionId,
                sub: 'stat',
                path: target.path,
                resource: true,
              })
              if (signal.aborted) return
              if (!result?.ok) {
                const code = result?.code === 'not-found' ? 'ssh-resource/not-found' : 'ssh-resource/unavailable'
                yield { ok: false, error: { code, message: 'SSH file is unavailable' } }
                return
              }
              let value
              try { value = JSON.parse(result.text) } catch { value = undefined }
              yield {
                ok: true,
                value: {
                  path: target.path,
                  absolutePath: target.path,
                  kind: value?.kind === 'folder' ? 'folder' : 'file',
                  size: typeof value?.size === 'number' ? value.size : 0,
                  mtime: typeof value?.mtime === 'number' ? value.mtime : 0,
                  connectionId: target.connectionId,
                },
              }
            },
          }), 'bpnd-ide: ssh resource provider')
        })

        // Hover cross for the references currently in the draft. The core chip
        // has no remove button of its own.
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: ID,
          order: 40,
          locale: NS,
        }, DraftReferenceRemover)), 'bpnd-ide: draft references')

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
          // Visited bodies stay mounted: the tree keeps its expansion, scroll and
          // open documents while the user switches away and back.
          keepMounted: true,
          // File links from the chat are session file addresses. Claiming them
          // makes the link open here, in the panel's own document area (with the
          // `#L` line revealed) instead of handing the address to another viewer.
          // The second pattern is the same set of files and is only longer, so
          // the router prefers us to a type that claims `session/**` as well.
          patterns: [
            'dsh-resource://file/session/**',
            'dsh-resource://file/session/**/*',
            'dsh-resource://ssh/**',
            'dsh-resource://ssh/**/*',
          ],
          priority: 'extension',
          // Tree clicks never go through routing: they open in this panel's own
          // document area, so the claimed addresses only serve chat links.
          title,
          guide: [{
            id: 'bpnd-ide.open',
            order: 700,
            icon: BrandIcon,
            title: () => ctx.locale.bind(NS)('title'),
            description: () => ctx.locale.bind(NS)('guideDescription'),
          }],
        }), 'bpnd-ide: tab type')

        // The Session-header button: the same seat the shipped Schedule entry
        // uses, so it appears automatically and sits beside the other actions.
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: ID,
          order: 5,
          locale: NS,
        }, HeaderAction)), 'bpnd-ide: header action')

        // A brand-new Session has no breadcrumb header yet: its place above the
        // composer is the hero options row, so the same button opens the page
        // there too (otherwise only another plugin's icon would show).
        ctx.effect(() => ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: ID,
          order: 5,
          locale: NS,
        }, HeaderAction)), 'bpnd-ide: hero action')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: ID,
          locale: NS,
        }, (props) => h(Panel, {
          ...props,
          remote: ctx.remote,
          insertChatRefs,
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

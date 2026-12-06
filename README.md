# BPND IDE

**English** | [Русский](README.ru.md)

An IDE panel for DSH 0.2.2-rc.5: a workspace file tree, an editor with tabs and split areas, and references to code in the chat.

**Current version: 0.19.0** — see [CHANGELOG](CHANGELOG.md).

## What you get

- **Workspace tree** — folders and files with live updates when something changes on disk, hidden files on demand, icons by file type, create/rename/delete, copy/cut/paste, drag and drop, and multi-selection.
- **Icon themes** — Color, Pastel, Contrast A, Contrast B, Contrast C. Each adapts to the light or dark DSH theme and changes only the look, never the sizes.
- **Two zooms** — one for the whole panel and one for the file list; 70–200%, saved between sessions.
- **Editor** — CodeMirror 6 with syntax highlighting, line numbers, `Ctrl/Cmd+S`, an unsaved-changes marker, conflict handling, and preserved encoding and line endings.
- **Syntax diagnostics** — syntax errors are underlined as you type, with gutter markers, an error count in the status bar and a collapsible, resizable error list that jumps to the selected error, for JavaScript/TypeScript/JSX/TSX, JSON, XML, HTML, CSS, YAML, PHP and C/C++. Enforce Script, SQF, SCSS/Less, JSONC and Markdown are excluded because their grammar produces false positives.
- **Tabs and split areas** — up to three vertical and three horizontal splits; every area has its own tabs.
- **Find and replace** — per document, with case, whole-word and regular-expression options.
- **Previews** — Markdown, sandboxed HTML, and images with zoom.
- **References to chat** — drag a file, a folder or an open document tab into the composer, or select code and press **Add to Chat**. Dragging a tab with unsaved changes asks to save first. The quote carries an exact range such as `@src/main.cpp#L10:5-L12:3`, and the assistant understands that format.

## Settings

The panel remembers the panel zoom, tree zoom, hidden files and icon theme in your DSH profile. Defaults: 100% / 100%, hidden files off, Color theme.

## Install

1. Open **Plugins → Add plugin**.
2. Select the plugin folder (the one with `package.json`).
3. Open the right sidebar and choose **BPND IDE**.

The built client is already included, so no build is needed. After an update, reload the page; if the update adds new settings, restart DSH once.

## Limitations

- Files over 1 MiB and binary files open read-only.
- Diagnostics are syntax-only (parse errors), not type or semantic checks; C++ may flag valid brace-initialized template code.
- Open tabs and the split layout are not restored after a page reload.
- Tabs cannot be dragged between areas yet.
- Links from chat open the default viewer, not this panel.
- The tree has no search by name yet.

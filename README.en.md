# BPND IDE

[Русский](README.md) | **English**

An IDE panel for DSH 0.2.2-rc.5: a workspace file tree, editable documents with tabs and split areas, and references to code in the chat.

**Current version: 0.19.0** — see [CHANGELOG](CHANGELOG.md).

## Features

### Workspace tree

- Lazy listings through `workspaceFiles.list`, live updates through `workspaceFiles.changes`.
- Typed SVG icons, hidden files toggle, natural sorting.
- Create, rename, delete, copy, cut and paste, drag and drop inside the tree (Ctrl copies), multi-selection with Shift, Ctrl and a marquee, and a conflict dialog for pasted names.
- Status bar with messages and the selection count.

### Icon themes

- **Color** (default), **Pastel**, **Contrast A**, **Contrast B**, **Contrast C**.
- Every theme adapts to the light and dark DSH scheme; a theme changes style only, never sizes (file 23×21, folder 21×17, chevron 10×8 px at 100%).
- Picked from the `⋯` menu in the `WORKSPACE` row and stored in the profile.

### Zoom

- Two independent zooms: **app zoom** (the whole panel) and **tree zoom** (the file list only).
- App zoom lives in the header `⋯` menu; tree zoom lives in the `WORKSPACE` `⋯` menu.
- 70–200% with 10% steps; clicking the percentage resets to 100%; both values are stored separately.

### Editor

- CodeMirror 6 with syntax highlighting for C/C++ (including `.sqf`), JS/TS, JSON, XML, HTML, CSS, Markdown and YAML.
- Line numbers, active line, bracket matching; `Ctrl/Cmd+S` saves; dirty state is based on the last loaded or saved text; closing a dirty tab asks first.
- A save conflict offers reload or overwrite; BOM, UTF-16 LE/BE and LF/CRLF/CR are preserved.
- External changes: a clean buffer reloads automatically, a dirty buffer shows a banner; a file deleted on disk also shows a banner.
- Files over 1 MiB and binary files open read-only in a paged viewer.

### Tabs and split areas

- Up to three vertical and three horizontal split lines; a split duplicates the active document into a new area.
- Each area has its own tabs and active document; tabs of a non-focused area are dimmed.
- Closing an area collapses the layout; dragging tabs between areas is not implemented.

### Find and replace

- Per-document widget above the code.
- `Ctrl/Cmd+F` and `Ctrl/Cmd+H` work when the editor has focus; the magnifier button works from anywhere in the panel.
- Match case, whole word, regular expression, a match counter, next/previous, Replace and Replace All.

### Previews

- Markdown: preview by default, toggle to source; rendered with `marked` and sanitized with `DOMPurify`.
- HTML: source by default; a sandboxed iframe (`allow-scripts`, no same-origin access) for the browser view.
- Images (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) up to 50 MiB, with fit/100% and wheel zoom.

### References to chat

- Dragging files or folders from the tree into the composer inserts a native quote with `@path` or `@path/`.
- Selecting code in the editor shows **Add to Chat**; it inserts a native quote with `@path#Lx:c-Ly:d`. Columns are 1-based code points, ranges are inclusive, and whole lines have no columns.
- The host contributes a system-prompt section explaining the range grammar, so the model reads exactly those characters.
- Unsaved buffers prompt to save first; a strip under the composer can remove individual draft references.

## Settings

The `bpnd-ide` section of the DSH profile stores:

| Key | Meaning | Default |
| --- | --- | --- |
| `zoom` | app zoom, 0.7–2.0 | 1 |
| `treeZoom` | tree zoom, 0.7–2.0 | 1 |
| `showHidden` | show dotfiles and dot-folders | false |
| `iconTheme` | `color`, `pastel`, `contrast-a`, `contrast-b`, `contrast-c` | `color` |

Settings are volatile and mirrored to `localStorage`. Client changes apply after a page reload; host changes (including new config fields) need a Harness restart.

## Install

1. **Plugins → Add plugin** and select the plugin directory (the one with `package.json`), or use `plugin_manager` with `install_bundle`.
2. Open the right sidebar and pick **BPND IDE** from the guide page.

The installed directory is linked to this checkout, so a rebuilt `client.js` is picked up after a page reload.

## Build

`src/client.js` is the ESM source; it imports CodeMirror 6 and is bundled into `client.js` (IIFE, React stays external):

```powershell
pnpm install
pnpm build
```

`scripts/build.mjs` uses the platform esbuild binary. The built `client.js` is committed, so installing the plugin does not require a build.

## Limitations

- Files over 1 MiB and binary files are read-only.
- Open documents and the split layout are not restored after a page reload.
- Tabs cannot be dragged between areas yet.
- `@path` links in the chat open the default viewer or Workbench, not this panel.
- The tree has no search-by-name yet.
- A running Workbench plugin may handle `dsh-resource://file/...` links; this panel's tab type does not claim those addresses.

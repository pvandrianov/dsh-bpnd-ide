# BPND IDE

**English** | [Русский](README.ru.md)

An IDE panel for DSH 0.3.0-rc.1: a workspace file tree, an editor with tabs and split areas, and references to code in the chat.

**Current version: 0.64.0** — see [CHANGELOG](CHANGELOG.md).

## What you get

- **Workspace tree** — folders and files with live updates when something changes on disk, hidden files on demand, icons by file type, create/rename/delete, copy/cut/paste, drag and drop, and multi-selection. The header offers new-file, new-folder, refresh and collapse-all buttons; the create buttons put a new file or folder inside the selected folder, or beside a selected file. Hovering a file shows its path and size.
- **Icon themes** — VS Code (default), Pastel, Contrast, Color. The VS Code theme uses the Seti icon font and the exact VS Code colour table, hides folder icons and draws indent guides for nested rows; archive formats `zip`, `7z`, `tar`, `gz` and `bz`/`bz2` reuse the Seti archive glyph with per-format colours, and `conf`/`cfg` reuse the `.env` gear; `ptt`/`pttx` (and `ppt`/`pptx`) use the Seti Word document glyph recoloured rowanberry, with a **P** placed over the W. Every theme adapts to the light or dark DSH theme and changes only the look, never the sizes.
- **Four zooms** — the app, the file list, document content and popup menus; 50–200% in 10% steps, saved in the DSH profile, with a reset action in the header menu.
- **Editor** — CodeMirror 6 with syntax highlighting, line numbers, `Ctrl/Cmd+S`, an unsaved-changes marker, conflict handling, and preserved encoding and line endings. The editor context menu ends with **Close tab**, using the same unsaved-changes confirmation as the tab's × button. Right-clicking any tab, or the body of a non-text view, also offers **Close tab**.
- **Folding and indent guides** — collapsible code blocks with gutter chevrons, `Ctrl+Shift+[` / `Ctrl+Shift+]` to fold and unfold a line, `Ctrl+Alt+[` / `Ctrl+Alt+]` for the whole document. Chevrons appear when the pointer is over the gutter column and stay visible on folded blocks. In the VS Code theme, vertical indent guides follow the nesting levels and the line of the folder holding the selection stays lit. Parser-backed languages (JavaScript/TypeScript/JSX/TSX, JSON, HTML, XML, CSS/SCSS/Less, YAML, Markdown, PHP, C/C++) fold by syntax tree; the rest fold by brackets and indentation.
- **Syntax diagnostics** — errors are underlined as you type, with gutter markers. The status bar shows a count and previous/next buttons; a resizable error list opens above it, one line per error, with the line and column, the reason and the code; click or `Enter` jumps to it, `↑`/`↓` browses, and long rows scroll horizontally. Covers JavaScript/TypeScript/JSX/TSX, JSON, XML, HTML, CSS, YAML, PHP and C/C++; SCSS/Less, JSONC, SQF, Enforce Script and Markdown are excluded because their grammar produces false positives. In JSON a missing comma between values on separate lines is reported at the end of the previous line.
- **Tabs and split areas** — up to three vertical and three horizontal splits, each area with its own tabs. Closing the last tab in an area closes that area. Splitting opens the saved version from disk in the new area; the original keeps its unsaved buffer. Saving in one area refreshes clean copies of the same file in other areas; a dirty copy keeps its buffer and shows a reload banner.
- **Header button** — the BPND IDE button in the session header toggles the panel: an active tab collapses the column, any other state opens or focuses it.
- **Find and replace** — per document, with case, whole-word and regular-expression options.
- **Previews** — Markdown, sandboxed HTML, CSV as a table next to its source, images with zoom, and PDF documents rendered page by page.
- **References to chat** — drag a file, a folder or an open document tab into the composer, or select code and press **Add to Chat**. Files and folders become reference chips with the file or folder icon; a code selection becomes a file chip labelled `#L10:5–12:3 · main.cpp`. The assistant always receives the exact token, such as `@src/main.cpp#L10:5-L12:3`. Dragging a tab with unsaved changes asks to save first. File links from chat open in BPND IDE when it owns the address. Dragging selected text into the composer copies it: the text stays in the document, its selection is restored, and the tab is not marked as changed. A command that uses such references as source and destination (for example “insert A instead of B”) edits the destination file on disk by default; say “in the chat” to target the composer instead. Clicking a reference opens or activates the file, expands its folders in the workspace tree and selects it; repeated clicks reuse the open tab instead of creating another split.
- **SSH sessions** — independent connections to remote hosts, kept apart from the local workspace: add a host, generate or import an ed25519 key, connect and disconnect, and confirm the server fingerprint. Connections and keys live in `~/.dsh/bpnd-ide/ssh`; passwords and passphrases are never stored. Active sessions can be attached to the current project from the IDE menu, several at a time, each as its own root with its own tree; the attach list offers only connected sessions that are not attached to any project. Text files open in the editor and save back over SFTP; images, PDFs, Markdown, HTML and CSV open in the same previews as local files. Files and folders can be copied between the local and SSH trees by drag and drop, with a confirmation, conflict list and merge. The SSH root switches between the home folder and `/`, and the remote tree supports creating, renaming and deleting entries; the remote tree and an open remote document are re-read every few seconds, and both have their own Refresh and Reload buttons. Rows support Ctrl/Shift selection, Delete-key batch delete (with a warning when the files are open) and an internal clipboard (Ctrl+C/X/V); dragging inside one session moves, while dragging to another area copies. An SSH terminal opens in a resizable panel on the right, with tabs for several shells; closing a tab ends the remote session. Terminal tabs and expanded folders survive a page refresh, and a refreshed terminal reattaches to its live shell. Remote files, folders and the root can be dragged into the chat or added from a text selection as `dsh-resource://ssh/…` references, and the agent gets a `bpnd_ssh` tool that works only with sessions attached to the current project: it lists, reads, writes, searches, creates, renames, copies, deletes, uploads, downloads and hashes files over SFTP, so asking the assistant to copy or edit a file is enough. It can also run shell commands (`exec`); with `sudo: true` the panel asks for the sudo password in a hidden field, passes it to `sudo -S` over stdin and never stores it. Every command and its output appear in the "Agent commands" pane. Full Windows support is next.

## Settings

The panel remembers four zooms — app, file list, document content and popup menus — plus hidden files and the icon theme in the DSH profile. Defaults: 100% each, hidden files off, Color theme. The header `⋯` menu opens the app/content/menu zooms and their reset; the `WORKSPACE` row menu holds the tree zoom, hidden files and icon theme.

## Install

1. Open **Plugins → Add plugin**.
2. Select the plugin folder (the one with `package.json`), or paste the public Git address of this repository.
3. Open the right sidebar and choose **BPND IDE**, or click its button in the session header.

The built client is already included, so no build is needed. After an update, reload the page; if the update adds new settings, restart DSH once.

## Limitations

- Files over 32 MiB and most binary files open read-only; images and PDFs open in their own viewers.
- Diagnostics are syntax-only (parse errors), not type or semantic checks; C++ may flag valid brace-initialized template code.
- Open tabs, the split layout, terminal tabs and expanded folders are restored
  after a page reload or a DSH restart; unsaved edits are not kept, files are
  re-read from disk.
- Folded blocks are not remembered across a page reload either.
- Splitting an area remounts it: text, dirty state and cursor are kept, but undo history is not.
- Tabs cannot be dragged between areas yet.
- The tree has no search by name yet.
- SSH remote changes are detected by polling (every few seconds) rather than a server-side watch: an open remote document and the SSH tree pick changes up with a short delay.

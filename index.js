/**
 * Host half of dsh-bpnd-ide.
 *
 * Two duties: the model contract for reference tokens (the core file-reference
 * grammar treats everything up to whitespace as a path, so `@path#L10:5-L12:3`
 * needs its own explanation), and the user-settings schema the panel reads and
 * writes through the Host settings service.
 */

/** Services this plugin waits for before applying. */
export const inject = ['systemPrompt']

/**
 * User settings schema. Fields are volatile: the client writes them live
 * without restarting the plugin. Defaults apply until the user changes one.
 */
let schema
try {
  schema = (await import('@deepseek-ai/schemastery')).default
} catch (error) {
  console.warn('[bpnd-ide] settings schema unavailable; the panel will use browser storage', error)
}

/** Host-backed panel settings: the entry id is `bpnd-ide` in the profile. */
export const Config = schema === undefined ? undefined : schema.object({
  /** Panel zoom, 70%..200%, one decimal. */
  zoom: schema.number().min(0.7).max(2).default(1).volatile(),
  /** Show dotfiles and dot-directories in the workspace tree. */
  showHidden: schema.boolean().default(false).volatile(),
})

/** Prompt text explaining the reference token grammar. */
const REFERENCE_SECTION = [
  'Tokens of the form `@path#L12-L20` name line ranges of that file.',
  'A `:c` suffix narrows that boundary to character c of the line (1-based, counting characters, inclusive);',
  'an omitted column means the start or the end of that line.',
  'The range always belongs to the file in the same token — never to another file or to the workspace.',
  'Read the file (or those lines), then use exactly those characters; do not assume the whole line is the target.',
  '`@"path with spaces"#L12:4-L14:2` quotes a path containing spaces.',
].join(' ')

/**
 * Contribute the reference section to every agent prompt and hide the
 * auto-generated settings form: the panel's own menu edits these settings.
 * @param ctx - host context owning the prompt registry and settings service.
 */
export function apply(ctx) {
  ctx.effect(() => {
    ctx.systemPrompt.section({
      name: 'bpnd-ide:references',
      order: 900,
      text: REFERENCE_SECTION,
    })
  }, 'bpnd-ide: reference grammar section')

  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}

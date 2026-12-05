/**
 * Host half of dsh-bpnd-ide.
 *
 * The plugin's only host-side duty is the model contract for reference tokens:
 * the core file-reference grammar treats everything up to whitespace as a path,
 * so `@path#L10:5-L12:3` needs its own explanation.
 */

/** Services this plugin waits for before applying. */
export const inject = ['systemPrompt']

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
 * Contribute the reference section to every agent prompt.
 * @param ctx - host context owning the prompt registry.
 */
export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'bpnd-ide:references',
      order: 900,
      text: REFERENCE_SECTION,
    }),
    'bpnd-ide: reference grammar section',
  )
}

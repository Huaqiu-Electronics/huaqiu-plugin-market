/**
 * The filename offered when a reviewer downloads an artifact.
 *
 * Kept out of the route module: Next publishes every export of a route file as
 * part of the route's shape and refuses anything that is not a handler.
 */

/**
 * `<plugin>-<version>.zip`, safe on every platform.
 *
 * A scope is flattened (`@scope/name` → `scope-name`) and anything that is not a
 * letter, digit, dot, dash or underscore becomes a dash, so `素材/动画` cannot
 * produce a path separator or a control character in a filename.
 *
 * @param pluginName - the submitted plugin name, or null for a new identity.
 * @param version - SemVer string.
 */
export function downloadName(pluginName: string | null, version: string): string {
  const base = (pluginName ?? 'submission')
    .replace(/^@/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${base === '' ? 'submission' : base}-${version}.zip`
}

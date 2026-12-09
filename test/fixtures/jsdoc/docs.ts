function noDocs() {
  return 1
}
/** One line */
function oneLine() {
  return 1
}
/**
 * First line
 * Second line
 * @param value the value
 * @returns the same value
 */
function multiLine(value: number) {
  return value
}
/**
 * Has a code block:
 * ```ts
 * const x = withCode()
 * ```
 */
function withCode() {
  return 1
}
/** Documents a constant */
const DOCUMENTED = 1

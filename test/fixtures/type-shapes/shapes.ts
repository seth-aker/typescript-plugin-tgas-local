function generic<T>(value: T) {
  return value
}
function overloaded(value: string): string
function overloaded(value: number): number
function overloaded(value: any) {
  return value
}
function optionalParam(value?: string) {
  return value
}
function restParam(...values: number[]) {
  return values
}
function defaultParam(value = 1) {
  return value
}
function withCallback(callback: (value: string) => boolean) {
  return callback("x")
}
async function asyncFunction() {
  return 1
}
const literal = "exact"
const union = Math.random() > 0.5 ? "a" : 1
const tuple: [string, number] = ["a", 1]
const nestedObject = { a: { b: { c: true } } }
type Tree = { value: number, children: Tree[] }
const recursive: Tree = { value: 1, children: [] }

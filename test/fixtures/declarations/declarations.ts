// Several declarators in one statement
const first = 1, second = 2
// Destructuring
const { fromObject, renamed: toNewName, nested: { deep }, ...others } = { fromObject: 1, renamed: 2, nested: { deep: 3 }, extra: 4 }
const [fromArray, , afterGap, ...remaining] = [2, 3, 4, 5]
class Greeter {
  greet() {
    return "hi"
  }
}
enum Color {
  Red,
  Green,
}
const enum ConstColor {
  Blue,
}
namespace WithValue {
  export const inside = 1
}
namespace OnlyTypes {
  export type Inside = string
}
// Only types: nothing exists at runtime
declare const ambientOnly: string
declare function ambientFunction(): string
declare class AmbientClass {}
declare enum AmbientEnum {
  One,
}
declare namespace AmbientNamespace {
  const inside: number
}
interface NotAValue {
  id: number
}
type AlsoNotAValue = string
function outer() {
  // Local to outer(): not available on gLib
  const insideFunction = 1
  function nestedFunction() {
    return insideFunction
  }
  return nestedFunction()
}

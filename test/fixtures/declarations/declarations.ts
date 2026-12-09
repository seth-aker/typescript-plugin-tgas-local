// Several declarators in one statement
const first = 1, second = 2
// Destructuring
const { fromObject } = { fromObject: 1 }
const [fromArray] = [2]
class Greeter {
  greet() {
    return "hi"
  }
}
enum Color {
  Red,
  Green,
}
// Only a type: nothing exists at runtime
declare const ambientOnly: string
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

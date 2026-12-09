// Each of these is hard to write out as a type. Whatever happens to one of them,
// `stillWorks` should keep its hint.
function returnsAnonymousClass() {
  return class {
    value = 1
  }
}
function returnsLocalClass() {
  class Local {
    value = 1
  }
  return new Local()
}
function returnsLocalInterface() {
  interface LocalShape {
    value: number
  }
  const shape: LocalShape = { value: 1 }
  return shape
}
function returnsItself() {
  return { next: returnsItself }
}
const uniqueKey = Symbol("key")
const withComputedKey = { [uniqueKey]: 1 }
const withGetter = {
  get value() {
    return 1
  },
}
function withProperties() {
  return 1
}
withProperties.extra = "x"
function stillWorks() {
  return 1
}

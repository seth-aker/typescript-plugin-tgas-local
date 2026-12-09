interface Thing {
  id: number
}
type Alias = {
  name: string
}
enum Status {
  On,
  Off,
}
function takesInterface(thing: Thing): Thing {
  return thing
}
function takesAlias(alias: Alias) {
  return alias
}
function takesEnum(status: Status) {
  return status
}

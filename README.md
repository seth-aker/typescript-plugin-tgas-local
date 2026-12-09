# Typescript-plugin-tgas-local
A typescript language server plugin to improve the experience for developing Google Apps Scripts (GAS) locally with typescript. This plugin hooks into the typescript languageServiceHost and injects a virtual type declaration file based on the source directory of your GAS files.

## Installation
1. Install the plugin and dependancies:
```
pnpm install -D typescript-plugin-tgas-local tgas-local @types/google-apps-script @types/node typescript@~6.0.3
```
> **TypeScript 7 is not supported.** TypeScript 7 has no language service plugin API, and it ignores the `plugins` setting without any error. Use TypeScript 6.0 in your editor.

2. Add the following fields to your tsconfig.json
```json
{
  // ...rest of your compilerOptions
  // TypeScript 6 no longer includes @types packages automatically
  "types": ["node", "google-apps-script"],
  "plugins": [
    {
      "name": "typescript-plugin-tgas-local",
      "apps-script-directory": "./RELATIVE_PATH_TO_YOUR_GAS_FILES"
    }
  ]
}
```
3. **Important!** If using VSCode, set your workspace settings to use the locally installed version of typescript. In this file: `project_root/.vscode/settings.json`
```json
{
  "typescript.tsdk": "node_modules\\typescript\\lib"
}
```
## Mocks and types
`gasRequire()` only includes a service in its return type if you pass a mock for it, because that is what exists when your tests run. `Logger`, `console` and `MimeType` are always included, because tgas-local provides them.
```ts
const gLib = gasRequire('./gas_files', {
  UrlFetchApp: { fetch: vi.fn() }
})

gLib.myGasFunction()    // ok: declared in your GAS files
gLib.UrlFetchApp.fetch  // ok: mocked above
gLib.Logger.log('hi')   // ok: provided by tgas-local
gLib.SpreadsheetApp     // error: not mocked, so it is undefined at runtime
```
If you keep your mocks in a variable, use `satisfies IGlobalMocksObject` rather than a type annotation. An annotation tells TypeScript that every service is optional, so each one has to be checked for `undefined` before use.

## How it works
Essentially, the plugin searches your files for the `gasRequire()` function from tgas-local package. Once it finds that, it generates a type file (.d.ts) based on the top level declarations inside of your GAS files. It then applies those types, along with the mocks you pass in, as the return object of `gasRequire()`

## Links
[tgas-local](https://github.com/seth-aker/tgas-local): Run and test GAS code locally with typescript.


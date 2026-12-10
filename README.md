# Typescript-plugin-tgas-local

A typescript language server plugin to improve the experience for developing Google Apps Scripts (GAS) locally with typescript. This plugin hooks into the typescript languageServiceHost and injects a virtual type declaration file based on the source directory of your GAS files.

## Installation

1. Install the plugin and dependencies:

```
pnpm install -D typescript-plugin-tgas-local tgas-local @types/google-apps-script @types/node typescript@~6.0.3
```

> **TypeScript 7 is not supported.** TypeScript 7 has no language service plugin API, and it ignores the `plugins` setting without any error. Use TypeScript 6.0 in your editor.

2. Add the following fields to the `compilerOptions` in your tsconfig.json. TypeScript ignores `plugins` anywhere else, without any error.

```json
{
  "compilerOptions": {
    // ...the rest of your compilerOptions

    // TypeScript 6 no longer includes @types packages automatically
    "types": ["node", "google-apps-script"],
    "plugins": [
      {
        "name": "typescript-plugin-tgas-local",
        "apps-script-directory": "./PATH_TO_YOUR_GAS_FILES"
      }
    ]
  }
}
```

3. **Important!** Some editors (including VSCode) bundle their own versions of Typescript, and don't automatically load this plugin. Ensure your workspace is configured to use the locally installed version of Typescript. For VSCode, this should be set your .vscode/settings.json file:

```json
{
  // [project_root]/.vscode/settings.json
  "js/ts.tsdk.path": "node_modules/typescript/lib",
  "js/ts.tsdk.promptToUseWorkspaceVersion": true
}
```

Then open a TypeScript file and choose **Allow** when VSCode asks whether to use the workspace Typescript version, or run **TypeScript: Select TypeScript Version** from the command palette. Setting `js/ts.tsdk.path` on its own does not switch versions, and VSCode's built-in TypeScript will not load the plugin.

> **The plugin only runs in your editor.** `tsc`, and anything else that type checks from the command line such as a CI build, ignores language service plugins. There, `gasRequire()` returns `any`, so type errors in your tests will not fail the build.

## Mocks and types

`gasRequire()` only includes a service in its return type if you pass a mock for it, because that is what exists when your tests run. `Logger`, `console` and `MimeType` are always included, because tgas-local provides them.

<!-- prettier-ignore -->
```ts
const gLib = gasRequire('./gas_files', {
  UrlFetchApp: { fetch: vi.fn() },
})

gLib.myGasFunction()    // ok: declared in your GAS files
gLib.UrlFetchApp.fetch  // ok: mocked above
gLib.Logger.log('hi')   // ok: provided by tgas-local
gLib.SpreadsheetApp     // error: not mocked, so it is undefined at runtime
```

A mock can only have properties that the real service has, so a misspelled name is a type error. To mock something else, such as a library your project uses, add it to `IGlobalMocksObject`:

```ts
declare module "tgas-local" {
  interface IGlobalMocksObject {
    MyLibrary?: { doSomething: () => string };
  }
}
```

If you keep your mocks in a variable, use `satisfies IGlobalMocksObject` rather than a type annotation. An annotation tells TypeScript that every service is optional, so each one has to be checked for `undefined` before use.

## Using your GAS files in tests

Your `tsconfig.json` needs to include your GAS files. This is the default if it has no `include` field. If they are left out, anything using your own types or classes silently acts as `any`, with no error in your editor.

This means TypeScript also sees your GAS code as globals in your test files, so it can't warn you about calling it directly. Those calls will throw when your tests run, so always call your GAS code through the object `gasRequire()` returns:

<!-- prettier-ignore -->
```ts
const gLib = gasRequire('./gas_files')

gLib.myGasFunction()  // ok
myGasFunction()       // no type error, but throws a ReferenceError when the test runs
```

## How it works

Essentially, the plugin searches your files for the `gasRequire()` function from tgas-local package. Once it finds that, it generates a type file (.d.ts) based on the top level declarations inside of your GAS files. It then applies those types, along with the mocks you pass in, as the return object of `gasRequire()`

## Contributing

This repo is a pnpm workspace, so you need [pnpm](https://pnpm.io) to work on it. After changing the plugin, run `pnpm build` and restart the TS server to see the change in `sample`.

## Links

[tgas-local](https://github.com/seth-aker/tgas-local): Run and test GAS code locally with typescript.

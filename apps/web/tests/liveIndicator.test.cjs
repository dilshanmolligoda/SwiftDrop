const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const test = require('node:test')
const { renderToStaticMarkup } = require('react-dom/server')
const ts = createRequire(path.resolve(__dirname, '../../../package.json'))('typescript')

const sourcePath = path.resolve(__dirname, '../src/lib/realtime/LiveIndicator.tsx')
const source = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.ES2023,
  },
}).outputText
const compiled = { exports: {} }
const sourceRequire = createRequire(sourcePath)
new Function('require', 'module', 'exports', source)(sourceRequire, compiled, compiled.exports)
const { LiveIndicator } = compiled.exports

test('LiveIndicator labels live, reconnecting and rejected subscriptions accurately', () => {
  const render = state => renderToStaticMarkup(LiveIndicator({ state }))

  const live = render('live')
  assert.match(live, />Live<\/span>$/)
  assert.match(live, /background:#16a34a/)

  const reconnecting = render('reconnecting')
  assert.match(reconnecting, />Reconnecting…<\/span>$/)
  assert.match(reconnecting, /color:#d97706/)

  const unavailable = render('unavailable')
  assert.match(unavailable, />Live updates unavailable<\/span>$/)
  assert.match(unavailable, /color:#b91c1c/)
  assert.doesNotMatch(unavailable, />Live<\/span>$/)
})

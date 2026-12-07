const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('node:module').createRequire(path.resolve(__dirname, '../../../package.json'))('typescript')
const React = require('react')

function transpile(sourcePath) {
  return ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2023,
      esModuleInterop: true,
    },
  }).outputText
}

const validatorPath = path.resolve(__dirname, '../src/features/customer/components/createDeliveryValidation.ts')
const validatorModule = { exports: {} }
new Function('require', 'module', 'exports', transpile(validatorPath))(
  require, validatorModule, validatorModule.exports,
)

function createView() {
  const slots = []
  let cursor = 0
  let effectCursor = 0
  let openEffectDependencies = null
  let openEffectCleanup = null
  const calls = []
  const context = {
    isCreateModalOpen: true,
    closeCreateModal() { context.isCreateModalOpen = false },
    async createDelivery(input) { calls.push(input); return {} },
  }
  const hooks = {
    ...React,
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], value => {
        slots[index] = typeof value === 'function' ? value(slots[index]) : value
      }]
    },
    useEffect(effect, dependencies) {
      const index = effectCursor++
      if (index !== 1) return
      const changed = !openEffectDependencies || dependencies.some((value, i) => !Object.is(value, openEffectDependencies[i]))
      if (!changed) return
      openEffectCleanup?.()
      openEffectDependencies = dependencies
      const cleanup = effect()
      openEffectCleanup = typeof cleanup === 'function' ? cleanup : null
    },
  }

  const sourcePath = path.resolve(__dirname, '../src/features/customer/components/CreateDeliveryModal.tsx')
  const sourceRequire = require('node:module').createRequire(sourcePath)
  const load = name => {
    if (name === 'react') return hooks
    if (name === '../../../lib/env') return { env: { apiBaseUrl: 'http://localhost:4000' } }
    if (name.endsWith('useCustomerDeliveries')) return { useCustomerDeliveries: () => context }
    if (name.endsWith('useCustomerProfile')) return { useCustomerProfile: () => ({ profile: { fullName: 'Customer' } }) }
    if (name === './createDeliveryValidation') return validatorModule.exports
    if (name.endsWith('.css')) return {}
    return sourceRequire(name)
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', transpile(sourcePath))(load, module, module.exports)

  const view = {
    tree: null,
    render() {
      cursor = 0
      effectCursor = 0
      this.tree = module.exports.CreateDeliveryModal()
      return this
    },
    setOpen(open) { context.isCreateModalOpen = open },
    get calls() { return calls },
  }
  return view.render()
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children)]
}

function field(view, id) {
  const node = nodes(view.tree).find(item => item.props?.id === id)
  assert.ok(node, `Expected form field ${id}`)
  return node
}

function fillValidForm(view) {
  const values = {
    'create-recipient-name': 'Sunil Perera',
    'create-pickup-address': 'No. 33, Galle Road, Colombo',
    'create-recipient-address': '24, Main Street, Kandy',
    'create-recipient-phone': '0771234567',
    'create-package-size': 'MEDIUM',
    'create-package-weight': '1.5',
  }
  for (const [id, value] of Object.entries(values)) {
    field(view, id).props.onChange({ target: { value } })
    view.render()
  }
}

async function submit(view) {
  let prevented = false
  const form = nodes(view.tree).find(node => node.type === 'form')
  await form.props.onSubmit({ preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  view.render()
}

test('invalid recipient submission shows an error and never invokes delivery booking; correction clears it', async () => {
  const view = createView()
  fillValidForm(view)
  field(view, 'create-recipient-name').props.onChange({ target: { value: '0' } })
  view.render()

  await submit(view)
  assert.equal(view.calls.length, 0)
  assert.equal(field(view, 'create-recipient-name').props['aria-invalid'], true)
  assert.ok(nodes(view.tree).some(node => node.props?.role === 'alert' && String(node.props.children).includes('at least 2 characters')))

  field(view, 'create-recipient-name').props.onChange({ target: { value: 'Anne-Marie' } })
  view.render()
  assert.equal(field(view, 'create-recipient-name').props['aria-invalid'], false)
  await submit(view)
  assert.equal(view.calls.length, 1)
  assert.equal(view.calls[0].recipientName, 'Anne-Marie')
})

test('blank and whitespace-only required fields block delivery booking', async () => {
  const view = createView()
  field(view, 'create-package-size').props.onChange({ target: { value: '' } })
  view.render()
  field(view, 'create-package-weight').props.onChange({ target: { value: ' ' } })
  view.render()
  await submit(view)
  assert.equal(view.calls.length, 0)
  for (const id of [
    'create-recipient-name',
    'create-pickup-address',
    'create-recipient-address',
    'create-recipient-phone',
    'create-package-size',
    'create-package-weight',
  ]) {
    assert.equal(field(view, id).props['aria-invalid'], true, `${id} should be marked invalid`)
  }
})

test('pickup address starts empty each time a new delivery form opens', () => {
  const view = createView()
  field(view, 'create-pickup-address').props.onChange({ target: { value: 'Manually Entered Address' } })
  view.render()
  assert.equal(field(view, 'create-pickup-address').props.value, 'Manually Entered Address')

  view.setOpen(false)
  view.render()
  view.setOpen(true)
  view.render()
  assert.equal(field(view, 'create-pickup-address').props.value, '')
})

test('invalid address, phone, package size, and weight submissions do not call the booking API', async (t) => {
  const cases = [
    ['create-pickup-address', '33'],
    ['create-recipient-address', '12345'],
    ['create-recipient-phone', '077123456'],
    ['create-package-size', 'XL'],
    ['create-package-weight', '0'],
    ['create-package-weight', '-1'],
    ['create-package-weight', 'Infinity'],
    ['create-package-weight', 'NaN'],
  ]
  for (const [id, value] of cases) {
    await t.test(`${id}=${value}`, async () => {
      const view = createView()
      fillValidForm(view)
      field(view, id).props.onChange({ target: { value } })
      view.render()
      await submit(view)
      assert.equal(view.calls.length, 0)
      assert.equal(field(view, id).props['aria-invalid'], true)
    })
  }
})

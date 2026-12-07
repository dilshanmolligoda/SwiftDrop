const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('node:module').createRequire(path.resolve(__dirname, '../../../package.json'))('typescript')

const sourcePath = path.resolve(__dirname, '../src/features/customer/components/createDeliveryValidation.ts')
const source = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
}).outputText
const compiled = { exports: {} }
new Function('require', 'module', 'exports', source)(require, compiled, compiled.exports)
const { validateCreateDelivery, validateCreateDeliveryField } = compiled.exports

const validValues = () => ({
  recipientName: 'Sunil Perera',
  pickupAddress: 'No. 33, Galle Road, Colombo',
  destinationAddress: '24, Main Street, Kandy',
  recipientPhone: '+94 77 123 4567',
  packageSize: 'MEDIUM',
  weight: '1.5',
})

test('recipient names reject numeric and special-only values but allow normal and international names', () => {
  for (const value of ['0', '12345', '999', '!!!', '   ']) {
    assert.notEqual(validateCreateDeliveryField('recipientName', value), '', `${JSON.stringify(value)} should be rejected`)
  }
  for (const value of ['Sunil Perera', 'Anne-Marie', "O'Connor", 'José Álvarez', '李 小龍']) {
    assert.equal(validateCreateDeliveryField('recipientName', value), '', `${JSON.stringify(value)} should be accepted`)
  }
  assert.notEqual(validateCreateDeliveryField('recipientName', 'A'), '')
  assert.notEqual(validateCreateDeliveryField('recipientName', 'a'.repeat(101)), '')
  assert.equal(validateCreateDeliveryField('recipientName', '  Anne-Marie  '), '')
})

test('pickup and destination addresses require trimmed meaningful text from 5 to 250 characters', () => {
  for (const field of ['pickupAddress', 'destinationAddress']) {
    for (const value of ['', '   ', '33', '12345', 'abcd', 'a'.repeat(251)]) {
      assert.notEqual(validateCreateDeliveryField(field, value), '', `${field} should reject ${JSON.stringify(value)}`)
    }
    assert.equal(validateCreateDeliveryField(field, 'No. 33, Galle Road, Colombo'), '')
    assert.equal(validateCreateDeliveryField(field, '  No. 33, Galle Road, Colombo  '), '')
  }
})

test('contact phone accepts Sri Lankan mobile formats and rejects incomplete or non-mobile numbers', () => {
  for (const value of ['+94 77 123 4567', '0771234567', '+94771234567', '071-234-5678']) {
    assert.equal(validateCreateDeliveryField('recipientPhone', value), '')
  }
  for (const value of ['', '   ', '077123456', '0112345678', '+94 11 234 5678', '12345']) {
    assert.notEqual(validateCreateDeliveryField('recipientPhone', value), '')
  }
})

test('package size accepts only the supported enum values', () => {
  for (const value of ['SMALL', 'MEDIUM', 'LARGE']) {
    assert.equal(validateCreateDeliveryField('packageSize', value), '')
  }
  for (const value of ['', 'small', 'XL', 'INVALID']) {
    assert.notEqual(validateCreateDeliveryField('packageSize', value), '')
  }
})

test('weight rejects empty, invalid, non-finite, non-positive, and over-limit values', () => {
  for (const value of ['', '   ', 'NaN', 'Infinity', '-Infinity', 'abc', '0x10', '0', '-1', '1000']) {
    assert.notEqual(validateCreateDeliveryField('weight', value), '', `${JSON.stringify(value)} should be rejected`)
  }
  for (const value of ['0.1', '1.5', '999.99']) {
    assert.equal(validateCreateDeliveryField('weight', value), '')
  }
})

test('whole-form validation reports every required blank field', () => {
  const values = Object.fromEntries(Object.keys(validValues()).map((field) => [field, '']))
  const errors = validateCreateDelivery(values)
  assert.deepEqual(Object.keys(errors).sort(), Object.keys(values).sort())
})

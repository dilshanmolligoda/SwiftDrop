const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const test = require('node:test')
const { setImmediate: settle } = require('node:timers/promises')
const ts = createRequire(path.resolve(__dirname, '../../../package.json'))('typescript')
const { RealtimeClientEvent, RealtimeServerEvent } = require('@swiftdrop/contracts')
const { createCustomerRequest } = require('../src/features/customer/tracking/customerRequest.ts')

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const NUMBER = 'SD-0123456789ABCDEF0123456789ABCDEF'
const OTHER_NUMBER = 'SD-FEDCBA9876543210FEDCBA9876543210'
const update = (parcelId = A, sequence = 1) => ({
  version: 1, eventId: `event-${sequence}`, parcelId, trackingNumber: NUMBER,
  status: 'IN_TRANSIT', previousStatus: 'PICKED_UP', occurredAt: '2026-11-22T08:00:00.000Z', sequence,
})
const publicUpdate = (trackingNumber = NUMBER, sequence = 1) => ({
  version: 1, trackingNumber, status: 'IN_TRANSIT', occurredAt: '2026-11-22T08:00:00.000Z', sequence,
})

function socketFixture(connected = true) {
  const listeners = new Map(), requests = [], emissions = []
  const socket = {
    connected,
    on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); return socket },
    off(name, listener) { listeners.get(name)?.delete(listener); return socket },
    emit(name, payload) { emissions.push({ name, payload }); return socket },
    timeout() { return socket },
    emitWithAck(name, payload) { return new Promise((resolve, reject) => requests.push({ name, payload, resolve, reject })) },
  }
  return {
    socket, requests, emissions,
    listeners: name => [...(listeners.get(name) ?? [])],
    send(name, payload) { for (const listener of [...(listeners.get(name) ?? [])]) listener(payload) },
    disconnect() { socket.connected = false; this.send('disconnect', 'transport close') },
    connect() { socket.connected = true; this.send('connect') },
  }
}

// Run the actual hook/effect callbacks with controlled hooks and a test-only
// socket. No browser, Socket.IO server, cookies or customer-wide feed is simulated.
function mount(socket, options = {}) {
  const slots = [], pending = [], changes = []
  let cursor = 0, alive = true, lateWrites = 0, acquired = 0, released = 0
  let inputs = { subscription: { scope: 'parcel', parcelId: A }, onChange: value => changes.push(value), ...options }
  const hooks = {
    useState(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], value => { if (!alive) lateWrites++; slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
    },
    useRef(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = { current: initial }
      return slots[i]
    },
    useEffect(effect, deps) {
      const i = cursor++, previous = slots[i]
      if (!previous || deps.some((dep, index) => !Object.is(dep, previous.deps[index]))) {
        pending.push(() => { previous?.cleanup?.(); slots[i] = { deps, cleanup: effect() } })
      }
    },
  }
  const filename = path.resolve(__dirname, '../src/lib/realtime/useParcelRealtime.ts')
  const sourceRequire = createRequire(filename)
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
  }).outputText
  const output = { exports: {} }
  const load = name => name === 'react' ? hooks : name === './realtimeClient' ? {
    acquireSocket: () => { acquired++; return socket.socket }, releaseSocket: () => { released++ },
  } : sourceRequire(name)
  new Function('require', 'module', 'exports', source)(load, output, output.exports)
  const view = {
    changes,
    render(next = {}) {
      inputs = { ...inputs, ...next }
      cursor = 0
      const result = output.exports.useParcelRealtime(inputs)
      while (pending.length) pending.shift()()
      return result
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); alive = false },
    get state() { return this.render().state },
    get lateWrites() { return lateWrites },
    get acquired() { return acquired },
    get released() { return released },
  }
  view.render()
  return view
}

async function ready(options = {}) {
  const socket = socketFixture()
  const view = mount(socket, options)
  socket.requests[0].resolve({ ok: true })
  await settle()
  view.changes.length = 0
  return { socket, view }
}

test('an absent target stays off and does not acquire a shared connection', () => {
  const view = mount(socketFixture(), { subscription: null })
  assert.equal(view.state, 'off')
  assert.equal(view.acquired, 0)
  view.unmount()
})

test('successful subscription triggers REST catch-up once, after the acknowledgement', async () => {
  const socket = socketFixture(), view = mount(socket)
  assert.equal(view.state, 'connecting')
  assert.deepEqual(socket.requests[0].payload, { scope: 'parcel', parcelId: A })
  assert.deepEqual(view.changes, [])
  socket.requests[0].resolve({ ok: true })
  await settle()
  assert.equal(view.state, 'live')
  assert.deepEqual(view.changes, [null])
  view.render({ subscription: { scope: 'parcel', parcelId: A } })
  assert.equal(socket.requests.length, 1)
  view.unmount()
})

test('only matching private status events trigger the refresh callback', async () => {
  const { socket, view } = await ready()
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(B))
  socket.send(RealtimeServerEvent.PUBLIC_PARCEL_UPDATED, publicUpdate())
  assert.deepEqual(view.changes, [])
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update())
  assert.deepEqual(view.changes, [update()])
  view.unmount()
})

test('duplicate and out-of-order sequences do not trigger repeated REST refreshes', async () => {
  const { socket, view } = await ready()
  for (const sequence of [2, 2, 1, 3, 3]) socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(A, sequence))
  assert.deepEqual(view.changes.map(value => value.sequence), [2, 3])
  view.unmount()
})

test('all persisted parcel statuses can invalidate the REST snapshot', async () => {
  const { socket, view } = await ready()
  const statuses = ['CREATED', 'ASSIGNED', 'PENDING', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED', 'RETURNED']
  statuses.forEach((status, index) => socket.send(RealtimeServerEvent.PARCEL_UPDATED, { ...update(A, index + 1), status }))
  assert.deepEqual(view.changes.map(value => value.status), statuses)
  view.unmount()
})

test('public subscriptions accept only the selected public tracking channel and number', async () => {
  const { socket, view } = await ready({ subscription: { scope: 'public', trackingNumber: ` ${NUMBER.toLowerCase()} ` } })
  assert.deepEqual(socket.requests[0].payload, { scope: 'public', trackingNumber: NUMBER })
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update())
  socket.send(RealtimeServerEvent.PUBLIC_PARCEL_UPDATED, publicUpdate(OTHER_NUMBER))
  socket.send(RealtimeServerEvent.PUBLIC_PARCEL_UPDATED, update())
  assert.deepEqual(view.changes, [])
  socket.send(RealtimeServerEvent.PUBLIC_PARCEL_UPDATED, publicUpdate())
  socket.send(RealtimeServerEvent.PUBLIC_PARCEL_UPDATED, publicUpdate())
  assert.deepEqual(view.changes, [publicUpdate()])
  view.unmount()
})

test('malformed notifications cannot throw, refresh or poison sequence deduplication', async () => {
  const { socket, view } = await ready()
  const invalid = [null, undefined, 'invalid', {}, ...[0, -1, 1.5, NaN, Infinity, '2'].map(sequence => ({ ...update(), sequence })),
    { ...update(), version: 2 }, { ...update(), status: 'UNKNOWN' }, { ...update(), occurredAt: 'invalid' },
    { ...update(), eventId: '' }, { ...update(), previousStatus: 'UNKNOWN' }]
  for (const value of invalid) assert.doesNotThrow(() => socket.send(RealtimeServerEvent.PARCEL_UPDATED, value))
  assert.deepEqual(view.changes, [])
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update())
  assert.equal(view.changes.length, 1)
  view.unmount()
})

test('reconnect catches up only after the new subscription is acknowledged', async () => {
  const { socket, view } = await ready()
  socket.disconnect()
  assert.equal(view.state, 'reconnecting')
  socket.connect()
  assert.equal(view.state, 'reconnecting')
  assert.deepEqual(view.changes, [])
  socket.requests[1].resolve({ ok: true })
  await settle()
  assert.equal(view.state, 'live')
  assert.deepEqual(view.changes, [null])
  view.unmount()
})

test('an acknowledgement from a disconnected attempt cannot restore live state', async () => {
  const socket = socketFixture(), view = mount(socket)
  socket.disconnect()
  socket.requests[0].resolve({ ok: true })
  await settle()
  assert.equal(view.state, 'reconnecting')
  assert.deepEqual(view.changes, [])
  view.unmount()
})

test('a late failed acknowledgement cannot replace a newer successful subscription', async () => {
  const socket = socketFixture(), view = mount(socket)
  socket.disconnect()
  socket.connect()
  socket.requests[1].resolve({ ok: true })
  await settle()
  socket.requests[0].resolve({ ok: false, code: 'UNAUTHENTICATED' })
  await settle()
  assert.equal(view.state, 'live')
  assert.deepEqual(view.changes, [null])
  view.unmount()
})

for (const code of ['UNAUTHENTICATED', 'NOT_FOUND', 'TOO_MANY_SUBSCRIPTIONS']) {
  test(`subscription rejection ${code} reports unavailable and does not trigger a read`, async () => {
    const socket = socketFixture(), view = mount(socket)
    socket.requests[0].resolve({ ok: false, code })
    await settle()
    socket.send(RealtimeServerEvent.PARCEL_UPDATED, update())
    assert.equal(view.state, 'unavailable')
    assert.deepEqual(view.changes, [])
    view.unmount()
  })
}

test('logout/page unmount removes listeners and ignores captured events and late acknowledgements', async () => {
  const socket = socketFixture(), view = mount(socket)
  const oldCallback = socket.listeners(RealtimeServerEvent.PARCEL_UPDATED)[0]
  view.unmount()
  oldCallback(update())
  socket.requests[0].resolve({ ok: true })
  await settle()
  assert.deepEqual(view.changes, [])
  assert.equal(view.lateWrites, 0)
  assert.equal(view.released, 1)
  assert.equal(socket.listeners(RealtimeServerEvent.PARCEL_UPDATED).length, 0)
  assert.deepEqual(socket.emissions, [{ name: RealtimeClientEvent.UNSUBSCRIBE, payload: { scope: 'parcel', parcelId: A } }])
})

test('a new customer view cannot receive callbacks from the previous unmounted view', async () => {
  const { socket, view: previous } = await ready()
  const oldCallback = socket.listeners(RealtimeServerEvent.PARCEL_UPDATED)[0]
  previous.unmount()
  const current = mount(socket, { subscription: { scope: 'parcel', parcelId: B } })
  socket.requests[1].resolve({ ok: true })
  await settle()
  current.changes.length = 0
  oldCallback(update())
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(A, 2))
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(B, 1))
  assert.deepEqual(previous.changes, [])
  assert.deepEqual(current.changes, [update(B, 1)])
  current.unmount()
})

test('switching targets invalidates pending acknowledgements and uses the latest refresh callback', async () => {
  const socket = socketFixture(), view = mount(socket), next = []
  view.render({ subscription: { scope: 'parcel', parcelId: B }, onChange: value => next.push(value) })
  socket.requests[1].resolve({ ok: true })
  await settle()
  socket.requests[0].reject(Error('old timeout'))
  await settle()
  assert.equal(view.state, 'live')
  assert.deepEqual(next, [null])
  assert.deepEqual(view.changes, [])
  view.unmount()
})

test('events during the subscription handshake are recovered by the acknowledged REST catch-up', async () => {
  const socket = socketFixture(), view = mount(socket)
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update())
  assert.deepEqual(view.changes, [])
  socket.requests[0].resolve({ ok: true })
  await settle()
  assert.deepEqual(view.changes, [null])
  view.unmount()
})

test('connection errors and acknowledgement timeouts never report live or refresh data', async () => {
  const socket = socketFixture(false), view = mount(socket)
  socket.send('connect_error', Error('unavailable'))
  assert.equal(view.state, 'reconnecting')
  socket.connect()
  socket.requests[0].reject(Error('timeout'))
  await settle()
  assert.equal(view.state, 'reconnecting')
  assert.deepEqual(view.changes, [])
  view.unmount()
})

test('an updated refresh callback is used without resubscribing to the same parcel', async () => {
  const { socket, view } = await ready(), next = []
  view.render({ onChange: value => next.push(value) })
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update())
  assert.equal(socket.requests.length, 1)
  assert.deepEqual(view.changes, [])
  assert.deepEqual(next, [update()])
  view.unmount()
})

test('event bursts use Stage A request coalescing and only REST results replace tracking data', async () => {
  const loads = []
  const request = createCustomerRequest({
    load: signal => new Promise(resolve => loads.push({ signal, resolve })),
    onAccessError: () => false, describeError: () => ({ message: 'Unavailable', temporary: true, accessDenied: false }),
    keepPreviousDataOnRefresh: true,
  })
  request.start()
  loads[0].resolve({ status: 'PENDING' })
  await settle()
  const { socket, view } = await ready({ onChange: () => request.refresh() })
  assert.equal(loads.length, 2) // Initial REST read, then subscription catch-up.
  for (let i = 0; i < 40; i++) socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(A, 1))
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(A, 2))
  socket.send(RealtimeServerEvent.PARCEL_UPDATED, update(B, 3))
  assert.equal(loads.length, 2)
  assert.equal(loads[1].signal.aborted, false)
  assert.equal(request.getSnapshot().data.status, 'PENDING')
  loads[1].resolve({ status: 'PICKED_UP' })
  await settle()
  assert.equal(loads.length, 3) // Exactly one trailing read for distinct updates.
  loads[2].resolve({ status: 'OUT_FOR_DELIVERY' })
  await settle()
  assert.equal(request.getSnapshot().data.status, 'OUT_FOR_DELIVERY')
  view.unmount()
  request.stop()
})

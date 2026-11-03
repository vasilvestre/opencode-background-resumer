// Tests for the background-resumer idle hook. Run: node --test index.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin from './index.js'

// The plugin exports only its definition, so drive it through the hook it
// registers. That is also what OpenCode does. `store` is shared across harness
// instances to simulate a server restart, which keeps plugin storage.
function memoryStorage(store = new Map()) {
  return {
    get: async (key) => store.get(key),
    set: async (key, value) => {
      store.set(key, value)
    },
    remove: async (key) => {
      store.delete(key)
    },
    scan: async () => ({ entries: [] }),
  }
}

async function harness({ goal, options, store } = {}) {
  let idle
  const synthetic = []
  const storage = memoryStorage(store)
  const get = storage.get
  storage.get = async (key) => (key === 'session:s1' ? goal : get(key))
  const ctx = {
    options,
    session: {
      hook: async (name, cb) => {
        if (name === 'experimental.idle') idle = cb
        return { dispose: async () => {} }
      },
      synthetic: async (input) => {
        synthetic.push(input)
      },
    },
    storage,
  }
  await plugin.setup(ctx)
  assert.equal(typeof idle, 'function', 'experimental.idle must be registered')
  const fire = (background = []) => idle({ sessionID: 's1', background })
  return { fire, synthetic }
}

const sub = (sessionID = 's1') => ({ kind: 'subagent', sessionID })
const img = (sessionID = 's1') => ({ kind: 'image', sessionID })

test('resumes once after background subagents drain', async () => {
  const h = await harness()
  await h.fire([sub('s1'), sub('s1')])
  assert.equal(h.synthetic.length, 0, 'must not resume while subagents run')
  await h.fire([])
  assert.equal(h.synthetic.length, 1)
  assert.match(h.synthetic[0].text, /2 background subagents finished/)
  assert.deepEqual(h.synthetic[0].metadata, { source: 'background-resumer' })
  assert.equal(h.synthetic[0].sessionID, 's1')
})

test('reports the peak count when the drain is staggered', async () => {
  const h = await harness()
  await h.fire([sub('s1'), sub('s1'), sub('s1')])
  await h.fire([sub('s1'), sub('s1')])
  await h.fire([sub('s1')])
  assert.equal(h.synthetic.length, 0, 'must not resume until the last one drains')
  await h.fire([])
  assert.equal(h.synthetic.length, 1)
  assert.match(h.synthetic[0].text, /3 background subagents finished/)
})

test('does not resume when there was no background work', async () => {
  const h = await harness()
  await h.fire([])
  assert.equal(h.synthetic.length, 0)
})

test('does not resume while a subagent still runs', async () => {
  const h = await harness()
  await h.fire([sub('s1')])
  await h.fire([sub('s1')])
  await h.fire([sub('s1')])
  assert.equal(h.synthetic.length, 0)
})

test('a background item of another session does not count', async () => {
  const h = await harness()
  await h.fire([sub('other')])
  await h.fire([])
  assert.equal(h.synthetic.length, 0)
})

test('an image for this session counts as background work', async () => {
  const h = await harness()
  await h.fire([img('s1')])
  await h.fire([])
  assert.equal(h.synthetic.length, 1)
})

test('resumes again after a second background round', async () => {
  const h = await harness()
  await h.fire([sub('s1')])
  await h.fire([])
  assert.equal(h.synthetic.length, 1)
  await h.fire([sub('s1')])
  await h.fire([])
  assert.equal(h.synthetic.length, 2)
})

test('does not resume again without new background work', async () => {
  const h = await harness()
  await h.fire([sub('s1')])
  await h.fire([])
  await h.fire([])
  await h.fire([])
  assert.equal(h.synthetic.length, 1)
})

test('stops at maxResumes', async () => {
  const h = await harness({ options: { maxResumes: 2 } })
  for (let i = 0; i < 5; i++) {
    await h.fire([sub('s1')])
    await h.fire([])
  }
  assert.equal(h.synthetic.length, 2)
})

test('defaults to 5 resumes', async () => {
  const h = await harness()
  for (let i = 0; i < 10; i++) {
    await h.fire([sub('s1')])
    await h.fire([])
  }
  assert.equal(h.synthetic.length, 5)
})

test('the cap survives a restart', async () => {
  const store = new Map()
  const first = await harness({ options: { maxResumes: 2 }, store })
  for (let i = 0; i < 3; i++) {
    await first.fire([sub('s1')])
    await first.fire([])
  }
  assert.equal(first.synthetic.length, 2)

  const second = await harness({ options: { maxResumes: 2 }, store })
  await second.fire([sub('s1')])
  await second.fire([])
  assert.equal(second.synthetic.length, 0)
})

test('an active /goal means no resume', async () => {
  const h = await harness({ goal: { status: 'active' } })
  await h.fire([sub('s1')])
  await h.fire([])
  assert.equal(h.synthetic.length, 0)
})

test('a paused /goal does not block the resume', async () => {
  const h = await harness({ goal: { status: 'paused' } })
  await h.fire([sub('s1')])
  await h.fire([])
  assert.equal(h.synthetic.length, 1)
})

test('a throwing storage read is swallowed', async () => {
  let idle
  const ctx = {
    session: {
      hook: async (name, cb) => {
        if (name === 'experimental.idle') idle = cb
        return { dispose: async () => {} }
      },
      synthetic: async () => {
        throw new Error('must not be called')
      },
    },
    storage: {
      get: async () => {
        throw new Error('boom')
      },
      set: async () => {},
    },
  }
  await plugin.setup(ctx)
  await idle({ sessionID: 's1', background: [] })
})

test('a malformed background list neither throws nor resumes', async () => {
  for (const background of [null, 'not a list', 42, {}]) {
    const h = await harness()
    await h.fire(background)
    assert.equal(h.synthetic.length, 0, `must not resume for ${JSON.stringify(background)}`)
  }
})

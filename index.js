// opencode-background-resumer — OpenCode v2 plugin.
//
// A session that launches background subagents then ends its turn is never
// woken to collect their results. This plugin resumes it when the subagents
// finish.
//
// The idle event carries the running background items. The plugin waits while
// a subagent or image still runs for this session, then resumes the session
// once that work drains.
//
// The handler runs inside the session runner. It never throws: a broken lookup
// must not stop the session from going idle.

import { makeLogger } from '@vasilvestre/opencode-plugin-kit'

const DEFAULT_MAX_RESUMES = 5
const STATE_KEY = 'background:'

// A background item belongs to this session when its kind is a subagent or an
// image and its sessionID is the parent session that owns it.
function isMine(item, sessionID) {
  return (item?.kind === 'subagent' || item?.kind === 'image') && item.sessionID === sessionID
}

function countFor(background, sessionID) {
  if (!Array.isArray(background)) return 0
  return background.filter((b) => isMine(b, sessionID)).length
}

function resumeText(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 1
  return [
    `background-resumer: ${n} background subagent${n === 1 ? '' : 's'} finished.`,
    '',
    'Collect their results and continue the task.',
  ].join('\n')
}

// /goal keeps its state under the storage key `session:<id>`, with a `status`
// field. This key is an internal OpenCode detail: a miss just means the plugin
// runs, which is also what happens when /goal is not installed.
async function goalIsActive(ctx, sessionID) {
  try {
    const goal = await ctx.storage.get('session:' + sessionID)
    return goal?.status === 'active'
  } catch {
    return false
  }
}

// The cap outlives a restart: a server that restarts on every idle would
// otherwise resume forever. A failed read means "no state", which is the same
// as a fresh session.
async function readState(ctx, sessionID) {
  try {
    const state = await ctx.storage.get(STATE_KEY + sessionID)
    if (!state || typeof state !== 'object') return { pending: false, running: 0, count: 0 }
    return {
      pending: state.pending === true,
      running: Number.isInteger(state.running) ? state.running : 0,
      count: Number.isInteger(state.count) ? state.count : 0,
    }
  } catch {
    return { pending: false, running: 0, count: 0 }
  }
}

export { countFor, isMine, readState, resumeText }

export default {
  id: 'vasilvestre.opencode-background-resumer',
  async setup(ctx) {
    const log = makeLogger('opencode-background-resumer', ctx.options ?? ctx?.options)
    const maxResumes = Number.isInteger(ctx.options?.maxResumes)
      ? ctx.options.maxResumes
      : DEFAULT_MAX_RESUMES

    await ctx.session.hook('experimental.idle', async (event) => {
      try {
        const sessionID = event?.sessionID
        if (typeof sessionID !== 'string') return
        if (await goalIsActive(ctx, sessionID)) return

        const running = countFor(event.background, sessionID)
        const state = await readState(ctx, sessionID)

        if (running > 0) {
          // Turn is not over. Remember the background work and wait for it to
          // drain. Keep the resume counter, it only moves on an actual resume.
          // Keep the peak count: a staggered drain would otherwise report the
          // last remaining item, not the total launched.
          await ctx.storage.set(STATE_KEY + sessionID, {
            ...state,
            pending: true,
            running: Math.max(state.running, running),
          })
          return
        }

        if (!state.pending) return
        if (state.count >= maxResumes) return

        await ctx.storage.set(STATE_KEY + sessionID, {
          pending: false,
          running: 0,
          count: state.count + 1,
        })

        log('resume', { running: state.running })
        await ctx.session.synthetic({
          sessionID,
          text: resumeText(state.running),
          metadata: { source: 'background-resumer' },
        })
      } catch {
        // Swallow: the idle hook runs inside the session runner.
      }
    })
  },
}

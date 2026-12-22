/**
 * 测试用的最小 DSH 宿主：内存 sessions/sessionData 服务与父 Agent 桩。
 */

export function createFakeHost(options = {}) {
  const eventsBySession = new Map()
  const sessions = []
  const announced = []
  let flushCount = 0
  let closeCount = 0
  let detachCount = 0
  const failAppendAfter = options.failAppendAfter

  const sessionData = {
    async create(id, meta) {
      return {
        id,
        meta,
        createdAt: 1700000000000,
        async close() { closeCount += 1 },
      }
    },
  }

  const sessionsService = {
    prepare(data, construction) {
      const events = []
      eventsBySession.set(data.id, events)
      const session = {
        id: data.id,
        header: {
          id: data.id,
          createdAt: data.createdAt,
          ...data.meta,
        },
        events,
        append(type, payload, appendOptions) {
          if (failAppendAfter !== undefined && events.length >= failAppendAfter) {
            throw new Error('append failed (fake)')
          }
          const event = { type, data: payload, seq: events.length, time: 1700000000000 + events.length }
          if (appendOptions !== undefined) event.opts = appendOptions
          events.push(event)
          return event
        },
      }
      data.session = session
      data.construction = construction
      return session
    },
    enter(session) {
      sessions.push(session)
      return () => { detachCount += 1 }
    },
    announce(session) {
      announced.push(session.id)
    },
    async flush() {
      flushCount += 1
      return true
    },
  }

  const services = { sessions: sessionsService, sessionData }
  const emitted = []
  const ctx = {
    get(name) { return services[name] },
    emit(...args) { emitted.push(args) },
  }
  const parent = {
    id: 'parent-1',
    status: 'idle',
    follows: [],
    steers: [],
    followup(message) { this.follows.push(message) },
    steer(message) { this.steers.push(message) },
    session: {
      id: 'parent-1',
      header: { cwd: process.cwd(), delegationDepth: 0 },
      events: [],
      append(type, data) {
        const event = { type, data, seq: this.events.length }
        this.events.push(event)
        return event
      },
      async readEvents() { return this.events },
    },
    ctx,
  }

  return {
    ctx,
    parent,
    services,
    eventsBySession,
    sessions,
    announced,
    emitted,
    get flushCount() { return flushCount },
    get closeCount() { return closeCount },
    get detachCount() { return detachCount },
  }
}
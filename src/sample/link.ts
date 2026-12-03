import { TRPCClientError, type TRPCLink } from '@trpc/client'
import { observable } from '@trpc/server/observable'
import type { AppRouter } from '../../server/routers/index.js'
import { SAMPLE_READ_ONLY, sampleHandlers, type SampleStage } from './meetup.js'

type Handler = (input: unknown) => unknown

/** The handler for a procedure path like "venues.search", if the sample answers it. */
export function findHandler(handlers: ReturnType<typeof sampleHandlers>, path: string): Handler | undefined {
  const [router, procedure] = path.split('.')
  const group = (handlers as Record<string, Record<string, Handler> | undefined>)[router ?? '']
  return procedure ? group?.[procedure] : undefined
}

/**
 * A tRPC link that never reaches the server. Reads are answered from the
 * sample meetup; every write fails with a message saying it's only a sample.
 * Data isn't serialized, so dates stay dates without superjson.
 */
export function sampleLink(stage: SampleStage): TRPCLink<AppRouter> {
  const handlers = sampleHandlers(stage)
  return () =>
    ({ op }) =>
      observable((observer) => {
        let live = true
        const fail = (message: string) => observer.error(new TRPCClientError(message))
        const handler = op.type === 'query' ? findHandler(handlers, op.path) : undefined
        if (op.type !== 'query') {
          fail(SAMPLE_READ_ONLY)
        } else if (!handler) {
          fail("This part isn't in the sample. Sign in to start your own meetup.")
        } else {
          Promise.resolve()
            .then(() => handler(op.input))
            .then(
              (data) => {
                if (!live) return
                observer.next({ result: { type: 'data', data } })
                observer.complete()
              },
              (error: unknown) => {
                if (live) fail(error instanceof Error ? error.message : "The sample couldn't load this.")
              },
            )
        }
        return () => {
          live = false
        }
      })
}

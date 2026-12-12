import { TRPCClientError, type TRPCLink } from '@trpc/client'
import { observable } from '@trpc/server/observable'
import type { AppRouter } from '../../server/routers/index.js'
import {
  newSampleState,
  SAMPLE_READ_ONLY,
  sampleHandlers,
  sampleMutations,
  type SampleMapsConfig,
  type SampleStage,
  type SampleState,
} from './meetup.js'

type Handler = (input: unknown) => unknown

/** The handler for a procedure path like "venues.search", if the sample answers it. */
export function findHandler(handlers: ReturnType<typeof sampleHandlers>, path: string): Handler | undefined {
  const [router, procedure] = path.split('.')
  const group = (handlers as Record<string, Record<string, Handler> | undefined>)[router ?? '']
  return procedure ? group?.[procedure] : undefined
}

/**
 * A tRPC link that never reaches the server. Reads are answered from the
 * sample meetup, and the writes a visitor can make are acted out on `state`,
 * in the page only. Anything else fails with a note that it's only a sample.
 * Data isn't serialized, so dates stay dates without superjson.
 */
export function sampleLink(
  stage: SampleStage,
  options: {
    state?: SampleState
    onStage?: (next: SampleStage) => void
    /** The real app's map key, asked for only when the page wants a map. */
    mapsConfig?: () => Promise<SampleMapsConfig>
  } = {},
): TRPCLink<AppRouter> {
  const state = options.state ?? newSampleState()
  const handlers = sampleHandlers(stage, new Date(), state, options.mapsConfig)
  // Move stages once the write's own result is in, so the page that made it hears back first.
  const mutations = sampleMutations(stage, state, (next) => setTimeout(() => options.onStage?.(next), 0))
  return () =>
    ({ op }) =>
      observable((observer) => {
        let live = true
        const fail = (message: string) => observer.error(new TRPCClientError(message))
        const handler = findHandler(op.type === 'query' ? handlers : mutations, op.path)
        if (!handler) {
          fail(
            op.type === 'query' ? "This part isn't in the sample. Sign in to start your own meetup." : SAMPLE_READ_ONLY,
          )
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
                if (live) fail(error instanceof Error ? error.message : "The sample couldn't do that.")
              },
            )
        }
        return () => {
          live = false
        }
      })
}

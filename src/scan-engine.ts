/**
 * The main thread's side of the scan worker (scan.worker.ts, fundus#175): one worker for the app,
 * started on first use. Where a worker cannot draw (no OffscreenCanvas) the same code runs here.
 */
import type { PreparedImage } from './image'
import { keepPhotoHere, makePageHere, readingImageHere, renderScanHere, type KeptPhoto, type MadePage, type PageRequest, type ReadingRequest, type ScanRequest } from './scan'
import type { Quad } from './quad'
import type { Reply, Request } from './scan.worker'
import { straightenPage as straightenHere } from './straighten'

type Call = { resolve: (reply: Reply) => void, reject: (error: Error) => void }

let worker: Worker | null = null
let broken = false
let next = 0
const waiting = new Map<number, Call>()

function start(): Worker | null {
  if (worker || broken) return worker
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    broken = true
    return null
  }
  worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' })
  worker.addEventListener('message', (event: MessageEvent<Reply>) => {
    const call = waiting.get(event.data.id)
    if (!call) return
    waiting.delete(event.data.id)
    call.resolve(event.data)
  })
  worker.addEventListener('error', (event) => {
    for (const call of waiting.values()) call.reject(new Error(event.message || 'the scan worker failed'))
    waiting.clear()
    worker?.terminate()
    worker = null
    broken = true
  })
  return worker
}

/** A request without its id, per kind of task. */
type Task = Request extends infer R ? R extends Request ? Omit<R, 'id'> : never : never

function ask(request: Task): Promise<Reply> | null {
  const thread = start()
  if (!thread) return null
  const id = next++
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    thread.postMessage({ ...request, id } as Request)
  })
}

function settle<T>(reply: Reply, pick: (reply: Reply) => T | undefined): T {
  if ('error' in reply) throw new Error(reply.error)
  const value = pick(reply)
  if (value === undefined) throw new Error('the scan worker answered something else')
  return value
}

/** A page rendered from its photo: cut along `corners` (null: the whole photo) and shown in `look`. */
export async function renderScan(request: ScanRequest): Promise<PreparedImage> {
  const reply = ask({ task: 'render', request })
  if (!reply) return renderScanHere(request)
  return settle(await reply, (r) => ('page' in r ? r.page : undefined))
}

/** The photo as a page keeps it: upright, scaled to PHOTO_MAX, with the scale for its corners. */
export async function keepPhoto(photo: Blob): Promise<KeptPhoto> {
  const reply = ask({ task: 'keep', photo })
  if (!reply) return keepPhotoHere(photo)
  return settle(await reply, (r) => ('kept' in r ? r.kept : undefined))
}

/** The page from a photo as reading sees it (fundus#185), whatever look it is shown in. */
export async function readingImage(request: ReadingRequest): Promise<Blob> {
  const reply = ask({ task: 'read', request })
  if (!reply) return readingImageHere(request)
  return settle(await reply, (r) => ('reading' in r ? r.reading : undefined))
}

/** A new page from a photo as taken: kept photo, the page in its look and as reading sees it, in one go (fundus#246). */
export async function makePage(request: PageRequest): Promise<MadePage> {
  const reply = ask({ task: 'make', request })
  if (!reply) return makePageHere(request)
  return settle(await reply, (r) => ('made' in r ? r.made : undefined))
}

/**
 * The page cut out of a photo along its corners and flattened, as a JPEG (straighten.ts), in the scan
 * worker (fundus#246): the quick scan's preview of a shot no longer holds up the screen while the
 * person shoots the next page.
 */
export async function straightenPage(photo: Blob, corners: Quad): Promise<Blob> {
  const reply = ask({ task: 'straighten', photo, corners })
  if (!reply) return straightenHere(photo, corners)
  return settle(await reply, (r) => ('straight' in r ? r.straight : undefined))
}

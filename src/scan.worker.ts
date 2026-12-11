/// <reference lib="webworker" />
/**
 * Renders pages from their photos in a thread of their own (fundus#175): warping, the scan look and
 * the page reading sees touch every pixel of a big photo, which would freeze the screen for most of a second on a phone.
 */
import type { PreparedImage } from './image'
import type { Quad } from './quad'
import { straightenPage } from './straighten'
import { keepPhotoHere, makePageHere, readingImageHere, renderScanHere, type KeptPhoto, type MadePage, type PageRequest, type ReadingRequest, type ScanRequest } from './scan'

export type Request =
  | { id: number, task: 'render', request: ScanRequest }
  | { id: number, task: 'keep', photo: Blob }
  | { id: number, task: 'read', request: ReadingRequest }
  | { id: number, task: 'make', request: PageRequest }
  | { id: number, task: 'straighten', photo: Blob, corners: Quad }
export type Reply =
  | { id: number, page: PreparedImage }
  | { id: number, reading: Blob }
  | { id: number, kept: KeptPhoto }
  | { id: number, made: MadePage }
  | { id: number, straight: Blob }
  | { id: number, error: string }

const scope = self as unknown as DedicatedWorkerGlobalScope

scope.addEventListener('message', async (event: MessageEvent<Request>) => {
  const call = event.data
  try {
    if (call.task === 'render') scope.postMessage({ id: call.id, page: await renderScanHere(call.request) } satisfies Reply)
    else if (call.task === 'make') scope.postMessage({ id: call.id, made: await makePageHere(call.request) } satisfies Reply)
    else if (call.task === 'straighten') scope.postMessage({ id: call.id, straight: await straightenPage(call.photo, call.corners) } satisfies Reply)
    else if (call.task === 'read') scope.postMessage({ id: call.id, reading: await readingImageHere(call.request) } satisfies Reply)
    else scope.postMessage({ id: call.id, kept: await keepPhotoHere(call.photo) } satisfies Reply)
  } catch (error) {
    scope.postMessage({ id: call.id, error: error instanceof Error ? error.message : String(error) } satisfies Reply)
  }
})

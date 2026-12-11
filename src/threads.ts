/**
 * How many threads ONNX Runtime runs a model on (OCR, embeddings). Threads need cross-origin
 * isolation (SharedArrayBuffer, public/_headers); without it one thread, which still runs.
 *
 * Phones get two: their cores are big.LITTLE, and ONNX Runtime splits work evenly, so a thread on an
 * efficiency core holds the others up. On a Galaxy S10e (2 big, 2 mid, 4 small cores) OCR took
 * 17-19 s a page on one thread, 9.5-10.6 s on two, 16 s on three, 12-15 s on four and 22-25 s on six
 * or eight; the embedding model 1.6 s a text on one, 0.84-0.88 s on two, 1.0-1.3 s on four (fundus#132).
 * Desktops, whose cores are alike, get up to four.
 */
export function wasmThreads(device: { isolated: boolean, cores?: number, mobile: boolean }): number {
  if (!device.isolated) return 1
  return Math.max(1, Math.min(device.mobile ? 2 : 4, device.cores || 1))
}

/** Whether the browser runs on a phone or tablet; for wasmThreads. Works in workers too. */
export function isMobileDevice(nav: { userAgent: string, userAgentData?: { mobile: boolean } }): boolean {
  return nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(nav.userAgent)
}

/**
 * How many line readers of their own the OCR reads a page's lines with (fundus#246), each on one
 * thread at its core's own pace (reading/app/rec-pool.ts); 0 reads them in the OCR worker itself.
 * Every reader holds the model and its own memory: a Galaxy A5 with 2 GB could not start four
 * ("failed to allocate"), so a device that says it has under 4 GB (navigator.deviceMemory), or a
 * phone that does not say, gets none. The others keep half their cores for the camera, the screen
 * and the page model; hyperthreads count as cores there, so a desktop's half are its real ones.
 */
export function lineReaders(device: { cores?: number, mobile: boolean, memory?: number }): number {
  const cores = device.cores || 1
  const memory = device.memory ?? (device.mobile ? 0 : 8)
  if (cores < 4 || memory < 4) return 0
  return Math.min(memory < 8 ? 3 : 4, Math.floor(cores / 2))
}

export interface AssetOptions { offline?: boolean, root?: string }
/**
 * Writes every reading asset under `<publicDir>/vendor` (tesseract, ONNX Runtime, PaddleOCR set, page outline).
 * `tesseract: false` leaves the fallback reader out; the app then reads with `useOcrEngine('paddle')`.
 * `set` names the PaddleOCR set (default `APP_SET`; `print` for old printed recipes).
 */
export function installReadingAssets(publicDir: string, options?: AssetOptions & { tesseract?: boolean, set?: string }): Promise<void>
export function installTesseract(out: string): void
export function installOrt(out: string): void
export function installOutline(out: string, options?: AssetOptions): Promise<boolean>
export function installPaddle(name: string, out: string, options?: AssetOptions & { reread?: string, orient?: boolean }): Promise<boolean>
export function characterDict(yml: string): string[]
export function ownCharacters(dict: string[], own: string[]): Array<string | null>
export const APP_SET: string
export const PADDLE_SETS: Record<string, unknown>
export const PADDLE_REREAD: Record<string, unknown>

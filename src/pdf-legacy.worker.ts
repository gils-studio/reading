/**
 * pdf.js' legacy worker with the polyfills its build lacks (pdf-polyfills.ts). The worker is a global
 * scope of its own, so the page's polyfills do not reach it. Imports run in order: the polyfills
 * are in place before pdf.js' worker code runs and starts listening to the page.
 */
import './pdf-polyfills'
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'

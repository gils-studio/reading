import { describe, expect, it } from 'vitest'
import { ctcDecode, inClassesOf, inParallel, cropWidth, detectionSize, flipBox, joinMarks, LINE_HEIGHT, lineImage, lineInput, orientationSample, orientationVote, pageBoxes, readBoxedLines, readLines, scaleBox, textBoxes, toOcrLine, turnRgba, type PaddleModels, type TextBox } from './paddle'

/** A probability map with the given rectangles (x, y, w, h) filled at p. */
function map(width: number, height: number, rects: Array<[number, number, number, number]>, p = 0.9): Float32Array {
  const out = new Float32Array(width * height)
  for (const [x, y, w, h] of rects) for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) out[yy * width + xx] = p
  return out
}

/** A line's recognition output: one step per character, '_' for blank, ' ' for the space class. */
function steps(text: string, dict: string[], p = 0.9) {
  const classes = dict.length + 2
  const probs = new Float32Array(text.length * classes)
  ;[...text].forEach((ch, t) => {
    const c = ch === '_' ? 0 : ch === ' ' ? classes - 1 : dict.indexOf(ch) + 1
    probs[t * classes + c] = p
  })
  return { probs, steps: text.length, classes }
}

describe('textBoxes', () => {
  it('finds each line of text as its own box, grown back by the unclip distance', () => {
    const boxes = textBoxes(map(100, 40, [[10, 5, 60, 6], [10, 25, 30, 6]]), 100, 40)
    expect(boxes).toHaveLength(2)
    const [a] = boxes.sort((x, y) => x.cy - y.cy)
    expect(a!.cx).toBeCloseTo(39.5)
    expect(a!.cy).toBeCloseTo(7.5)
    expect(a!.ux).toBeCloseTo(1)
    // 60 × 6 core: grown by 60·6·1.5 / (2·66) ≈ 4.1 on every side.
    expect(a!.halfHeight).toBeCloseTo(3 + 4.09, 1)
  })

  it('leaves out faint regions and specks', () => {
    expect(textBoxes(map(50, 20, [[5, 5, 30, 5]], 0.5), 50, 20)).toEqual([])
    expect(textBoxes(map(50, 20, [[5, 5, 2, 2]]), 50, 20)).toEqual([])
  })

  it("takes the detection model's own thresholds and unclip ratio", () => {
    // PP-OCRv6's settings (fundus#133): a region at 0.5 counts, and it grows by 1.4 instead of 1.5.
    const [box] = textBoxes(map(100, 40, [[10, 5, 60, 6]], 0.5), 100, 40, { threshold: 0.2, boxThreshold: 0.45, unclip: 1.4 })
    expect(box!.halfHeight).toBeCloseTo(3 + (60 * 6 * 1.4) / (2 * 66), 1)
  })

  it('follows a tilted line along itself', () => {
    const width = 200
    const prob = new Float32Array(width * 60)
    for (let x = 10; x < 190; x++) for (let d = 0; d < 5; d++) prob[(Math.round(20 + x * 0.1) + d) * width + x] = 0.9
    const [box] = textBoxes(prob, width, 60)
    expect(box!.uy / box!.ux).toBeCloseTo(0.1, 1)
    // Only as thick as the line, not as high as its slope.
    expect(box!.halfHeight).toBeLessThan(12)
  })

  /** A line across a curved page bends; one straight box over it read 2 of 90 characters (fundus#115). */
  it('follows a bent line with its crop, so it comes out straight', () => {
    const width = 700
    const height = 80
    const centre = (x: number) => 30 + 0.00008 * (x - 350) ** 2
    const prob = new Float32Array(width * height)
    for (let x = 10; x < 690; x++) for (let d = 0; d < 5; d++) prob[(Math.round(centre(x)) + d) * width + x] = 0.9
    const boxes = textBoxes(prob, width, height)
    expect(boxes).toHaveLength(1)
    const box = boxes[0]!
    expect(box.path).toBeDefined()
    // Only as thick as the line, not as high as its bow (about 10 px).
    expect(box.halfHeight).toBeLessThan(8)
    // On a page with the same bent stripe in ink, the stripe runs straight through the crop.
    const page = { data: new Uint8ClampedArray(width * height * 4).fill(255), width, height }
    for (let x = 10; x < 690; x++) for (let d = 0; d < 5; d++) page.data.fill(0, ((Math.round(centre(x)) + d) * width + x) * 4, ((Math.round(centre(x)) + d) * width + x) * 4 + 3)
    const w = cropWidth(box)
    const crop = lineInput(page, box, w)
    const darkRows = (x: number) => [...Array(LINE_HEIGHT).keys()].filter((y) => crop[y * w + x]! < 0)
    const left = darkRows(Math.round(w * 0.1))
    const middle = darkRows(Math.round(w * 0.5))
    expect(left.length).toBeGreaterThan(0)
    expect(Math.abs(left[0]! - middle[0]!)).toBeLessThanOrEqual(2)
  })

  it('keeps a straight long line in one box', () => {
    expect(textBoxes(map(700, 40, [[10, 10, 680, 5]]), 700, 40)).toHaveLength(1)
  })
})

describe('pageBoxes', () => {
  const line = (cx: number, cy: number, deg: number, halfLength = 200): TextBox => ({ cx, cy, ux: Math.cos((deg * Math.PI) / 180), uy: Math.sin((deg * Math.PI) / 180), halfLength, halfHeight: 10, score: 1 })

  /** A paper lying beside the photographed one gave the document its sender and dates (fundus#127). */
  it('drops the lines of another paper turned its own way, with its short lines', () => {
    const page = [0, 1, 2, 3, 4, 5].map((i) => line(500, 100 + i * 40, 3 + (i % 2)))
    const other = [0, 1, 2].map((i) => line(1300, 200 + i * 40, 25))
    const short = [line(560, 140, 40, 30), line(1310, 230, 0, 30)]
    const kept = pageBoxes([...page, ...other, ...short])
    expect(kept).toEqual([...page, short[0]])
  })

  it('keeps every line of one turned page, and everything when told so', () => {
    const page = [0, 1, 2, 3].map((i) => line(500, 100 + i * 40, -14 + i))
    expect(pageBoxes(page)).toHaveLength(4)
    const mixed = [...page, line(1300, 200, 30)]
    expect(pageBoxes(mixed, 0)).toHaveLength(5)
  })
})

describe('joinMarks', () => {
  const box = (cx: number, cy: number, halfLength: number, halfHeight = 10, deg = 0): TextBox => ({ cx, cy, ux: Math.cos((deg * Math.PI) / 180), uy: Math.sin((deg * Math.PI) / 180), halfLength, halfHeight, score: 1 })

  /** "½" boxed apart from "cup Butter" read alone as "1/" and was dropped as a scrap (brodelbuch#349). */
  it('reads a fraction boxed apart with the line it stands before', () => {
    const line = box(300, 100, 100)
    const [joined, ...rest] = joinMarks([box(185, 101, 10, 12), line])
    expect(rest).toEqual([])
    expect(joined!.cx - joined!.halfLength).toBeCloseTo(175)
    expect(joined!.cx + joined!.halfLength).toBeCloseTo(400)
    expect(joined!.halfHeight).toBe(12)
  })

  it('follows a tilted line', () => {
    const line = box(300, 100, 100, 10, 10)
    const at = (u: number) => [300 + u * Math.cos(Math.PI / 18), 100 + u * Math.sin(Math.PI / 18)] as const
    const [x, y] = at(-115)
    const [joined] = joinMarks([box(x, y, 10, 10, 10), line])
    expect(joined!.halfLength).toBeCloseTo(112.5)
  })

  it('leaves marks far from a line, on another row, beside a column or after a line alone', () => {
    const line = box(300, 100, 100)
    const far = box(150, 100, 10)
    const below = box(185, 125, 10)
    const after = box(415, 100, 10)
    const tall = box(185, 100, 10, 30)
    expect(joinMarks([far, below, after, tall, line])).toEqual([far, below, after, tall, line])
  })

  it('never grows a bent line, and joins a chain of marks once each', () => {
    const bent = { ...box(300, 100, 100), path: { from: -100, step: 50, offsets: [0, 1, 2, 1, 0] } }
    expect(joinMarks([box(185, 100, 10), bent])).toHaveLength(2)
    const out = joinMarks([box(165, 100, 8), box(185, 100, 8), box(300, 100, 100)])
    expect(out).toHaveLength(1)
    expect(out[0]!.cx - out[0]!.halfLength).toBeCloseTo(157)
  })
})

describe('geometry', () => {
  it('feeds detection at the long side, both sides multiples of 32', () => {
    expect(detectionSize(1700, 2200, 960)).toEqual({ width: 736, height: 960 })
  })

  it('scales a box to the page and crops it at the line height', () => {
    const box: TextBox = { cx: 10, cy: 5, ux: 1, uy: 0, halfLength: 20, halfHeight: 4, score: 1 }
    const page = scaleBox(box, 2, 2)
    expect(page).toMatchObject({ cx: 20, cy: 10, halfLength: 40, halfHeight: 8 })
    expect(cropWidth(page)).toBe(240)
  })

  it('samples the line straight out of the page', () => {
    // A white page with a black bar from x 10 to 30 at y 4..6.
    const data = new Uint8ClampedArray(40 * 10 * 4).fill(255)
    for (let y = 4; y < 7; y++) for (let x = 10; x < 30; x++) data.fill(0, (y * 40 + x) * 4, (y * 40 + x) * 4 + 3)
    const input = lineInput({ data, width: 40, height: 10 }, { cx: 20, cy: 5, ux: 1, uy: 0, halfLength: 15, halfHeight: 5, score: 1 }, 60)
    const at = (x: number, y: number) => input[y * 60 + x]!
    expect(at(30, LINE_HEIGHT / 2)).toBeCloseTo(-1)
    expect(at(30, 2)).toBeCloseTo(1)
    expect(at(2, LINE_HEIGHT / 2)).toBeCloseTo(1)
  })

  it('cuts a straightened line out as an image for a second reader', () => {
    const data = new Uint8ClampedArray(40 * 10 * 4).fill(255)
    for (let y = 4; y < 7; y++) for (let x = 10; x < 30; x++) data.fill(0, (y * 40 + x) * 4, (y * 40 + x) * 4 + 3)
    const image = lineImage({ data, width: 40, height: 10 }, { cx: 20, cy: 5, ux: 1, uy: 0, halfLength: 15, halfHeight: 5, score: 1 }, 20)
    expect([image.width, image.height]).toEqual([60, 20])
    const red = (x: number, y: number) => image.data[(y * image.width + x) * 4]!
    expect(red(30, 10)).toBe(0)
    expect(red(30, 1)).toBe(255)
    expect(image.data[3]).toBe(255)
  })
})

describe('ctcDecode', () => {
  const dict = ['1', '2', 'a', 'b']
  it('joins repeats, splits at blanks and reads the last class as a space', () => {
    const { probs, steps: n, classes } = steps('aa_a_1 _22', dict)
    expect(ctcDecode(probs, n, classes, dict).map((c) => c.char).join('')).toBe('aa1 2')
  })

  it('keeps where each character was seen', () => {
    const { probs, steps: n, classes } = steps('_bb__a', dict)
    expect(ctcDecode(probs, n, classes, dict).map(({ char, from, to }) => [char, from, to])).toEqual([['b', 1, 2], ['a', 5, 5]])
  })

  it('never chooses a character the app does not read, but the next best', () => {
    // '字' stands for a class of another script in a list for many languages (fundus#133).
    const { probs, steps: n, classes } = steps('a字b', ['a', 'b', '字'])
    probs[1 * classes + 2] = 0.5 // second best at step 1: 'b'
    // 'b' seen twice in a row is one 'b'.
    expect(ctcDecode(probs, n, classes, ['a', 'b', null]).map((c) => c.char).join('')).toBe('ab')
  })
})

describe('readLines', () => {
  const dict = ['a', 'b', '1']
  const page = { data: new Uint8ClampedArray(64 * 32 * 4).fill(255), width: 64, height: 32 }
  const reader = (text: string, p: number): PaddleModels['recognize'] => async () => steps(text, dict, p)
  const models = (first: string, p: number, second?: string): PaddleModels => ({
    dict,
    async detect(_input, width, height) {
      return map(width, height, [[8, 12, 48, 6]])
    },
    recognize: reader(first, p),
    ...(second ? { reread: reader(second, 0.9) } : {}),
  })
  const text = async (m: PaddleModels) => (await readLines(page, m, 64)).map((l) => l.words.map((w) => w.text).join(' '))

  it('reads an unsure line again with the second model and takes its reading where the digits stay', async () => {
    expect(await text(models('abababab1', 0.5, 'abababab 1'))).toEqual(['abababab 1'])
  })

  it('keeps the first reading when the second changes a digit, or the first was sure', async () => {
    expect(await text(models('abababab1', 0.5, 'abababab 1_1'))).toEqual(['abababab1'])
    expect(await text(models('abababab1', 0.95, 'abababab 1'))).toEqual(['abababab1'])
  })
})

/** Handwriting (brodelbuch#349): a page read unsure is read again, every line, by the hand reader. */
describe('the hand reader', () => {
  const dict = ['a', 'b', '1']
  const page = { data: new Uint8ClampedArray(64 * 32 * 4).fill(255), width: 64, height: 32 }
  const reader = (text: string, p: number): PaddleModels['recognize'] => async () => steps(text, dict, p)
  const models = (p: number, hand: () => Promise<PaddleModels['recognize']>): PaddleModels => ({
    dict,
    async detect(_input, width, height) {
      return map(width, height, [[8, 12, 48, 6]])
    },
    // 48 letters: fewer make no share of sure ones (legibility.ts MIN_CHARS)
    recognize: reader('ab'.repeat(24), p),
    hand,
  })
  const text = (lines?: Array<{ line: { words: Array<{ text: string }> } }>) => lines?.map((l) => l.line.words.map((w) => w.text).join(' '))

  it('reads a page read unsure again and keeps the first reading beside it', async () => {
    const read = await readBoxedLines(page, models(0.5, async () => reader('ab ab ab ba', 0.6)), 64)
    expect(text(read.lines)).toEqual(['ab'.repeat(24)])
    expect(text(read.hand)).toEqual(['ab ab ab ba'])
  })

  it('leaves a page read sure alone, and a page whose hand reader cannot load', async () => {
    let loads = 0
    const counting = async () => {
      loads++
      return reader('ab ab', 0.6)
    }
    expect((await readBoxedLines(page, models(0.95, counting), 64)).hand).toBeUndefined()
    expect(loads).toBe(0)
    const failing = async (): Promise<PaddleModels['recognize']> => {
      throw new Error('offline')
    }
    const warn = console.warn
    console.warn = () => {}
    try {
      expect((await readBoxedLines(page, models(0.5, failing), 64)).hand).toBeUndefined()
    } finally {
      console.warn = warn
    }
  })
})

describe('toOcrLine', () => {
  it('gives each word the part of the line its characters were seen in', () => {
    const dict = ['1', '2', 'a', 'b']
    const { probs, steps: n, classes } = steps('ab__ __12', dict, 0.8)
    const box: TextBox = { cx: 45, cy: 10, ux: 1, uy: 0, halfLength: 45, halfHeight: 10, score: 1 }
    const line = toOcrLine(box, ctcDecode(probs, n, classes, dict), n)!
    expect(line.words.map((w) => w.text)).toEqual(['ab', '12'])
    expect(line.words[0]!.bbox).toEqual({ x0: 0, y0: 0, x1: 20, y1: 20 })
    expect(line.words[1]!.bbox.x0).toBeCloseTo(70)
    expect(line.words[0]!.confidence).toBeCloseTo(80)
  })

  it('is no line when nothing was read', () => {
    expect(toOcrLine({ cx: 0, cy: 0, ux: 1, uy: 0, halfLength: 1, halfHeight: 1, score: 1 }, [], 4)).toBeNull()
  })
})

describe('page orientation', () => {
  // A 3 × 2 image whose red channel numbers its pixels row by row.
  const image = { data: new Uint8ClampedArray([0, 1, 2, 3, 4, 5].flatMap((v) => [v, 0, 0, 255])), width: 3, height: 2 }
  const reds = (i: { data: Uint8ClampedArray }) => [...i.data].filter((_, k) => k % 4 === 0)

  it('turns an image clockwise by quarter turns', () => {
    const once = turnRgba(image, 1)
    expect([once.width, once.height]).toEqual([2, 3])
    expect(reds(once)).toEqual([3, 0, 4, 1, 5, 2])
    expect(reds(turnRgba(image, 2))).toEqual([5, 4, 3, 2, 1, 0])
    expect(reds(turnRgba(turnRgba(image, 1), 3))).toEqual(reds(image))
  })

  const models = (p: number[]): PaddleModels => ({
    dict: ['a'],
    async detect(_input, width, height) {
      return new Float32Array(width * height)
    },
    async recognize() {
      return steps('', ['a'])
    },
    async orient() {
      return Float32Array.from(p)
    },
  })
  const page = { data: new Uint8ClampedArray(64 * 32 * 4).fill(255), width: 64, height: 32 }

  it('turns a page back upright when the classifier is sure it lies turned', async () => {
    // Label 90: the page was turned clockwise, so it is turned three quarters further.
    const read = await readBoxedLines(page, models([0.02, 0.92, 0.03, 0.03]), 64, undefined, undefined, 'model')
    expect([read.page.width, read.page.height]).toEqual([32, 64])
  })

  it('leaves a page as it is when the classifier is unsure', async () => {
    const read = await readBoxedLines(page, models([0.3, 0.6, 0.05, 0.05]), 64, undefined, undefined, 'model')
    expect(read.page).toBe(page)
  })
})

describe('page orientation from its lines (fundus#165)', () => {
  const box = (cx: number, cy: number, ux: number, uy: number, halfLength = 40, halfHeight = 5): TextBox => ({ cx, cy, ux, uy, halfLength, halfHeight, score: 1 })

  it('reads a box from its other end, a bent one along its bend', () => {
    const bent = { ...box(50, 20, 1, 0), path: { from: -40, step: 40, offsets: [0, 2, 6] } }
    const back = flipBox(bent)
    expect([back.ux, back.uy]).toEqual([-1, -0])
    // At u = 40 the bend stands 6 across; read backwards that is u = -40, 6 across the other way.
    expect(back.path).toEqual({ from: -40, step: 40, offsets: [-6, -2, -0] })
    expect(flipBox(back)).toEqual(bent)
  })

  it('tells lines down the page from lines across it, and points them down', () => {
    const across = orientationSample([box(50, 10, 1, 0.01), box(50, 30, 1, 0), box(50, 50, 0.999, -0.02)])!
    expect(across.sideways).toBe(false)
    expect(across.sample).toHaveLength(3)
    // Lines straight down give ±90°: one direction all the same, every one pointing down.
    const down = orientationSample([box(10, 50, 0.001, 1), box(30, 50, 0, -1), box(50, 50, 0.002, -1)])!
    expect(down.sideways).toBe(true)
    expect(down.sample.every((b) => b.uy > 0)).toBe(true)
    expect(orientationSample([box(10, 10, 1, 0, 5, 5)])).toBeNull()
  })

  it('turns only for a clear winner', () => {
    expect(orientationVote(2, 40)).toBe(1)
    expect(orientationVote(40, 2)).toBe(0)
    expect(orientationVote(20, 30)).toBeNull()
    expect(orientationVote(0, 5)).toBeNull()
  })

  // A page with three lines, each starting with a black head: recognition reads it sure only from the head on.
  const upright = (() => {
    const width = 96
    const height = 96
    const data = new Uint8ClampedArray(width * height * 4).fill(255)
    for (const y of [20, 44, 68]) {
      for (let yy = y; yy < y + 6; yy++) {
        for (let x = 10; x < 86; x++) data.fill(x < 22 ? 0 : 120, (yy * width + x) * 4, (yy * width + x) * 4 + 3)
      }
    }
    return { data, width, height }
  })()
  const dict = ['a', 'b']
  const lines: PaddleModels = {
    dict,
    async detect(input, width, height) {
      // Text where the page is not white (white is above 2 after normalisation).
      return Float32Array.from({ length: width * height }, (_, i) => (input[i]! < 1.5 ? 0.9 : 0))
    },
    async recognize(input, width) {
      const column = (x: number) => { let s = 0; for (let y = 0; y < LINE_HEIGHT; y++) s += input[y * width + x]!; return s }
      const quarter = Math.max(1, width >> 3)
      let head = 0
      let tail = 0
      for (let x = 0; x < quarter; x++) [head, tail] = [head + column(x), tail + column(width - 1 - x)]
      return steps('ab_ab_ab_ab', dict, head < tail ? 0.95 : 0.3)
    },
  }

  for (const lying of [0, 1, 2, 3]) {
    it(`reads a page turned ${90 * lying}° upright and says how it turned it`, async () => {
      const read = await readBoxedLines(turnRgba(upright, lying), lines, 96)
      expect(read.turn).toBe((4 - lying) % 4)
      expect(read.page.data).toEqual(upright.data)
      expect(read.lines).toHaveLength(3)
      expect(read.lines.every(({ line }) => line.words[0]!.confidence > 90)).toBe(true)
    })
  }

  it('leaves the page as it lies when told not to turn it', async () => {
    const read = await readBoxedLines(turnRgba(upright, 2), lines, 96, undefined, undefined, 'off')
    expect(read.turn).toBe(0)
  })
})

describe('inParallel', () => {
  it('keeps the order of the items, however the work finishes', async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const out = await inParallel([30, 5, 20, 1], 3, async (ms) => { await wait(ms); return ms * 2 })
    expect(out).toEqual([60, 10, 40, 2])
  })
  it('runs at most `limit` at once and calls onDone per item', async () => {
    let running = 0
    let most = 0
    let done = 0
    await inParallel([1, 2, 3, 4, 5, 6, 7], 2, async () => {
      running++
      most = Math.max(most, running)
      await new Promise((r) => setTimeout(r, 1))
      running--
    }, () => done++)
    expect(most).toBe(2)
    expect(done).toBe(7)
  })
  it('starts the dearest first with a cost, and keeps the order of the results', async () => {
    const started: number[] = []
    const out = await inParallel([2, 9, 4, 7], 2, async (n) => { started.push(n); return n }, undefined, (n) => n)
    expect(started).toEqual([9, 7, 4, 2])
    expect(out).toEqual([2, 9, 4, 7])
  })
  it('runs one after another with a limit of one or less', async () => {
    const order: number[] = []
    await inParallel([1, 2, 3], 0, async (n) => { order.push(n) })
    expect(order).toEqual([1, 2, 3])
  })
})

describe('inClassesOf', () => {
  // from: blank, 'a', 'Ｂ' (fullwidth), '漢', 'b', space; to: blank, 'a', 'b', space
  const from = ['a', 'Ｂ', '漢', 'b']
  const to = ['a', 'B', 'b']
  const reader = (rows: number[][]) => async () => ({ probs: Float32Array.from(rows.flat()), steps: rows.length, classes: rows[0]!.length })

  it('moves each class to the same character of the first list, its NFKC form or space', async () => {
    const read = inClassesOf(reader([[0.1, 0.6, 0.1, 0, 0.1, 0.1], [0, 0, 0.9, 0, 0, 0.1]]), from, to)
    const out = await read(new Float32Array(), 0)
    expect(out.classes).toBe(5)
    expect(Array.from(out.probs).map((p) => Math.round(p * 100) / 100)).toEqual([0.1, 0.6, 0.1, 0.1, 0.1, 0, 0, 0.9, 0, 0.1])
    expect(ctcDecode(out.probs, out.steps, out.classes, to).map((c) => c.char).join('')).toBe('aB')
  })

  it('drops a script the first list lacks and sums each step to 1 again', async () => {
    const out = await inClassesOf(reader([[0.1, 0, 0, 0.5, 0.4, 0]]), from, to)(new Float32Array(), 0)
    expect(Array.from(out.probs).map((p) => Math.round(p * 100) / 100)).toEqual([0.2, 0, 0, 0.8, 0])
  })

  it('refuses a reader whose output does not fit its list', async () => {
    await expect(inClassesOf(reader([[1, 0, 0]]), from, to)(new Float32Array(), 0)).rejects.toThrow('classes')
  })
})

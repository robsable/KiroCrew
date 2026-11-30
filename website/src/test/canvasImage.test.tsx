/** Image shapes: the `file` node format, proportional resize and the missing-file placeholder. */
import { describe, expect, it } from 'vitest'
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import CanvasEditor from '../components/canvas/CanvasEditor'
import { checkImage, fitImage, lockAspect, MAX_IMAGE_BYTES } from '../components/canvas/canvasImages'
import type { UploadImage } from '../components/canvas/useCanvasImages'
import { emptyCanvas, parseCanvas, serializeCanvas, type Canvas, type Shape } from '../components/canvas/canvasModel'

const image = (over: Partial<Shape> = {}): Shape => ({
  id: 'img1', kind: 'image', x: 10, y: 20, w: 400, h: 200, text: '', color: 'white', file: 'board.assets/shot.png', ...over,
})

const reread = (c: Canvas): Canvas => {
  const p = parseCanvas(serializeCanvas(c))
  if (!p.ok) throw new Error('unreadable')
  return p.canvas
}

describe('image file nodes', () => {
  it('writes an image as a JSON Canvas file node', () => {
    const doc = JSON.parse(serializeCanvas({ ...emptyCanvas(), shapes: [image({ alt: 'Login screen' })] }))
    expect(doc.nodes[0]).toEqual({
      id: 'img1', type: 'file', x: 10, y: 20, width: 400, height: 200, file: 'board.assets/shot.png', shape: 'image', alt: 'Login screen',
    })
  })

  it('round-trips an image with its alt text, size and lock', () => {
    const back = reread({ ...emptyCanvas(), shapes: [image({ alt: 'Login', locked: true })] })
    expect(back.shapes[0]).toMatchObject({ kind: 'image', file: 'board.assets/shot.png', alt: 'Login', w: 400, h: 200, locked: true })
  })

  it('reads a plain file node that names an image, and leaves other file nodes alone', () => {
    const raw = JSON.stringify({
      nodes: [
        { id: 'a', type: 'file', file: 'pics/a.JPG', x: 0, y: 0, width: 100, height: 50 },
        { id: 'b', type: 'file', file: 'notes/b.md', x: 0, y: 0, width: 100, height: 50, subpath: '#top' },
      ],
      edges: [],
    })
    const parsed = parseCanvas(raw)
    if (!parsed.ok) throw new Error('unreadable')
    expect(parsed.canvas.shapes.map(s => [s.id, s.kind])).toEqual([['a', 'image']])
    const out = JSON.parse(serializeCanvas(parsed.canvas))
    expect(out.nodes).toEqual(JSON.parse(raw).nodes)
  })

  it('keeps a connector attached to an image', () => {
    const rect: Shape = { id: 'r1', kind: 'rect', x: 600, y: 0, w: 220, h: 130, text: 'Note', color: 'sky' }
    const back = reread({ ...emptyCanvas(), shapes: [image(), rect], connectors: [{ id: 'c1', from: 'img1', to: 'r1' }] })
    expect(back.connectors).toEqual([expect.objectContaining({ from: 'img1', to: 'r1' })])
  })

  it('does not turn a text node into an image', () => {
    const parsed = parseCanvas(JSON.stringify({ nodes: [{ id: 't', type: 'text', text: 'x', shape: 'image', x: 0, y: 0, width: 50, height: 50 }], edges: [] }))
    if (!parsed.ok) throw new Error('unreadable')
    expect(parsed.canvas.shapes[0].kind).toBe('rect')
  })
})

describe('lockAspect', () => {
  const box = { w: 400, h: 200 }
  it('scales a corner by the side that grew more', () => {
    expect(lockAspect(box, 800, 220, true, true)).toEqual({ w: 800, h: 400 })
    expect(lockAspect(box, 420, 600, true, true)).toEqual({ w: 1200, h: 600 })
  })
  it('drives the other side from an edge', () => {
    expect(lockAspect(box, 200, 200, true, false)).toEqual({ w: 200, h: 100 })
    expect(lockAspect(box, 400, 100, false, true)).toEqual({ w: 200, h: 100 })
  })
})

describe('image rendering', () => {
  it('shows the picture when the canvas can serve it', () => {
    render(<CanvasEditor canvas={{ ...emptyCanvas(), shapes: [image({ alt: 'Login' })] }} onChange={() => {}} readOnly imageSrc={f => `/assets/${f}`} />)
    expect(screen.getByAltText('Login')).toHaveAttribute('src', '/assets/board.assets/shot.png')
  })

  it('shows a placeholder with the file name when there is no address', () => {
    render(<CanvasEditor canvas={{ ...emptyCanvas(), shapes: [image()] }} onChange={() => {}} readOnly />)
    const missing = screen.getByTestId('canvas-image-missing')
    expect(missing).toHaveTextContent('shot.png')
    expect(missing).toHaveTextContent("Can't find this image")
  })
})

describe('image helpers', () => {
  it('takes PNG, JPEG, WebP and GIF up to the limit and nothing else', () => {
    expect(checkImage({ type: 'image/png', size: 10 })).toBeNull()
    expect(checkImage({ type: 'image/gif', size: MAX_IMAGE_BYTES })).toBeNull()
    expect(checkImage({ type: 'image/png', size: MAX_IMAGE_BYTES + 1 })).toBe('size')
    expect(checkImage({ type: 'image/svg+xml', size: 10 })).toBe('type')
    expect(checkImage({ type: '', size: 10 })).toBe('type')
  })

  it('fits a picture into the board without enlarging it', () => {
    expect(fitImage(240, 120)).toEqual({ w: 240, h: 120 })
    expect(fitImage(1920, 1080)).toEqual({ w: 480, h: 270 })
    expect(fitImage(400, 1600)).toEqual({ w: 90, h: 360 })
  })
})

const stored = { file: `assets/${'a'.repeat(64)}.png`, width: 960, height: 480 }
const png = (name = 'a.png', type = 'image/png', size = 8) => {
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

function Harness({ upload, onBoard }: { upload: UploadImage; onBoard?: (c: Canvas) => void }) {
  const [board, setBoard] = useState<Canvas>(emptyCanvas())
  return (
    <CanvasEditor canvas={board} uploadImage={upload}
      onChange={c => { setBoard(c); onBoard?.(c) }} imageSrc={f => `/x/${f}`} />
  )
}

describe('adding images', () => {
  it('adds an uploaded picture from the dock button, fitted to the board and selected', async () => {
    const upload = vi.fn<UploadImage>().mockResolvedValue(stored)
    let board = emptyCanvas()
    render(<Harness upload={upload} onBoard={c => { board = c }} />)
    fireEvent.change(screen.getByTestId('canvas-image-input'), { target: { files: [png()] } })
    await waitFor(() => expect(board.shapes).toHaveLength(1))
    expect(upload).toHaveBeenCalledTimes(1)
    expect(board.shapes[0]).toMatchObject({ kind: 'image', file: stored.file, w: 480, h: 240 })
    expect(screen.getByTestId('canvas-image-toolbar')).toBeInTheDocument()
  })

  it('adds a dropped picture where it fell and ignores other files', async () => {
    const upload = vi.fn<UploadImage>().mockResolvedValue(stored)
    let board = emptyCanvas()
    render(<Harness upload={upload} onBoard={c => { board = c }} />)
    const editor = screen.getByTestId('canvas-editor')
    // jsdom has no DragEvent, so the pointer position is set on the event itself.
    const drop = createEvent.drop(editor, { dataTransfer: { files: [png(), png('n.txt', 'text/plain')], types: ['Files'] } })
    Object.defineProperties(drop, { clientX: { value: 200 }, clientY: { value: 150 } })
    await act(async () => { fireEvent(editor, drop) })
    await waitFor(() => expect(board.shapes).toHaveLength(1))
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('adds a pasted picture, and a paste of anything else is still the board\'s own', async () => {
    const upload = vi.fn<UploadImage>().mockResolvedValue(stored)
    let board = emptyCanvas()
    render(<Harness upload={upload} onBoard={c => { board = c }} />)
    const editor = screen.getByTestId('canvas-editor')
    await act(async () => { fireEvent.paste(editor, { clipboardData: { files: [png()], types: ['Files'] } }) })
    await waitFor(() => expect(board.shapes).toHaveLength(1))
    await act(async () => { fireEvent.paste(editor, { clipboardData: { files: [], types: ['text/plain'] } }) })
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('refuses a file that is too large or not a picture, and says why', async () => {
    const upload = vi.fn<UploadImage>().mockResolvedValue(stored)
    render(<Harness upload={upload} />)
    const input = screen.getByTestId('canvas-image-input')
    fireEvent.change(input, { target: { files: [png('big.png', 'image/png', MAX_IMAGE_BYTES + 1)] } })
    expect(await screen.findByTestId('canvas-image-note')).toHaveTextContent('too large')
    fireEvent.change(input, { target: { files: [png('v.svg', 'image/svg+xml')] } })
    await waitFor(() => expect(screen.getByTestId('canvas-image-note')).toHaveTextContent('PNG, JPEG, WebP and GIF'))
    expect(upload).not.toHaveBeenCalled()
  })

  it('leaves the board alone when the upload fails', async () => {
    const upload = vi.fn<UploadImage>().mockRejectedValue(new Error('nope'))
    let board = emptyCanvas()
    render(<Harness upload={upload} onBoard={c => { board = c }} />)
    fireEvent.change(screen.getByTestId('canvas-image-input'), { target: { files: [png()] } })
    expect(await screen.findByTestId('canvas-image-note')).toHaveTextContent("Couldn't add")
    expect(board.shapes).toHaveLength(0)
  })

  it('offers no way to add a picture where the canvas cannot store one', () => {
    render(<CanvasEditor canvas={emptyCanvas()} onChange={() => {}} />)
    expect(screen.queryByTestId('canvas-add-image')).toBeNull()
  })

  it('edits the alt text of a selected picture', async () => {
    const upload = vi.fn<UploadImage>().mockResolvedValue(stored)
    let board = emptyCanvas()
    render(<Harness upload={upload} onBoard={c => { board = c }} />)
    fireEvent.change(screen.getByTestId('canvas-image-input'), { target: { files: [png()] } })
    const alt = await screen.findByTestId('canvas-image-alt')
    fireEvent.change(alt, { target: { value: 'Login screen' } })
    expect(board.shapes[0].alt).toBe('Login screen')
  })
})

/** Image shapes: the pure geometry the editor needs to keep a picture's proportions. */

import type { Shape } from './canvasModel'

type Size = Pick<Shape, 'w' | 'h'>

/**
 * A resized image box with the original's aspect ratio. *w* and *h* are what the
 * drag asked for; a corner (both axes) follows whichever side grew more, an edge
 * drives the other side from the one it moved.
 */
export function lockAspect(box0: Size, w: number, h: number, movesX: boolean, movesY: boolean): Size {
  const ratio = box0.w / box0.h
  if (movesX && movesY) {
    const scale = Math.max(w / box0.w, h / box0.h)
    return { w: box0.w * scale, h: box0.h * scale }
  }
  return movesX ? { w, h: w / ratio } : { w: h * ratio, h }
}

/** The types a canvas takes. SVG is markup, which the artifact store refuses. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
/** One picture's size limit, in bytes; the server enforces the same. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
/** The size a new picture is fitted into, in canvas units. */
const FIT = { w: 480, h: 360 }

export type ImageProblem = 'type' | 'size'

/** Why *file* cannot be added, or null when it can. */
export function checkImage(file: Pick<File, 'type' | 'size'>): ImageProblem | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return 'type'
  return file.size > MAX_IMAGE_BYTES ? 'size' : null
}

/** The files of *list* that are pictures by type, size aside. */
export const imageFilesOf = (list: File[]): File[] => list.filter(f => (IMAGE_TYPES as readonly string[]).includes(f.type))

/** A picture's size on the board: its own size, shrunk to fit and never enlarged. */
export function fitImage(w: number, h: number): Size {
  const scale = Math.min(1, FIT.w / w, FIT.h / h)
  return { w: Math.max(24, Math.round(w * scale)), h: Math.max(24, Math.round(h * scale)) }
}

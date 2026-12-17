'use client'

import { useRef, useState } from 'react'

const MIN_INK_PIXELS = 600
const MIN_BBOX_WIDTH = 80
const MIN_BBOX_SPAN = 130

export function SignaturePad({ onDraw, hasSignature }: { onDraw: (drawn: boolean, dataUrl?: string, darkDataUrl?: string) => void, hasSignature: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const isDrawing = useRef(false)
  const lastPos = useRef<{ x: number; y: number } | null>(null)
  const [localHasInk, setLocalHasInk] = useState(false)

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>, canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const scaleX = canvas.width / rect.width
    const scaleY = canvas.height / rect.height
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY }
  }

  const startDrawing = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const pos = getCanvasPoint(e, canvas)
    if (!pos) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Some browsers/devices disallow pointer capture on synthetic events
    }
    isDrawing.current = true
    lastPos.current = pos
  }

  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing.current || !lastPos.current) return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const newPos = getCanvasPoint(e, canvas)
    if (!newPos) return

    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    ctx.beginPath()
    ctx.moveTo(lastPos.current.x, lastPos.current.y)
    ctx.lineTo(newPos.x, newPos.y)
    ctx.stroke()

    lastPos.current = newPos
    if (!localHasInk) setLocalHasInk(true)
  }

  const stopDrawing = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing.current) return
    isDrawing.current = false
    lastPos.current = null
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // Ignore already-released pointer capture
    }

    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const src = imgData.data
    let inkPixels = 0
    let minX = canvas.width
    let maxX = -1
    let minY = canvas.height
    let maxY = -1

    for (let y = 0; y < canvas.height; y++) {
      const rowOffset = y * canvas.width * 4
      for (let x = 0; x < canvas.width; x++) {
        if (src[rowOffset + x * 4 + 3] > 10) {
          inkPixels++
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }

    if (inkPixels === 0) {
      setLocalHasInk(false)
      onDraw(false, undefined, undefined)
      return
    }

    const bboxWidth = maxX >= minX ? maxX - minX + 1 : 0
    const bboxHeight = maxY >= minY ? maxY - minY + 1 : 0
    const isSufficient =
      inkPixels >= MIN_INK_PIXELS &&
      bboxWidth >= MIN_BBOX_WIDTH &&
      bboxWidth + bboxHeight >= MIN_BBOX_SPAN

    setLocalHasInk(true)
    if (!isSufficient) {
      // Keep strokes on canvas so multi-stroke signatures can continue
      onDraw(false, undefined, undefined)
      return
    }

    const pngData = canvas.toDataURL('image/png')
    let darkUrl: string | undefined
    const hidden = document.createElement('canvas')
    hidden.width = canvas.width
    hidden.height = canvas.height
    const hctx = hidden.getContext('2d')
    if (hctx) {
      const darkImgData = hctx.createImageData(canvas.width, canvas.height)
      const dst = darkImgData.data
      for (let i = 0; i < src.length; i += 4) {
        const color = 255 - src[i + 3]
        dst[i] = color
        dst[i + 1] = color
        dst[i + 2] = color
        dst[i + 3] = 255
      }
      hctx.putImageData(darkImgData, 0, 0)
      darkUrl = hidden.toDataURL('image/jpeg')
    }
    onDraw(true, pngData, darkUrl)
  }

  const clear = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    setLocalHasInk(false)
    onDraw(false, undefined, undefined)
  }

  const showDrawn = hasSignature || localHasInk

  return (
    <div 
      className="relative border border-white/10 rounded-xl bg-black/40 overflow-hidden touch-none"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {!showDrawn && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-20">
          <span className="text-[13px] font-serif italic text-white select-none">Draw your signature</span>
        </div>
      )}
      <canvas
        ref={canvasRef}
        width={800}
        height={300}
        className="w-full h-[120px] cursor-crosshair touch-none relative z-10 block"
        style={{ touchAction: 'none' }}
        onPointerDown={startDrawing}
        onPointerMove={draw}
        onPointerUp={stopDrawing}
        onPointerCancel={stopDrawing}
      />
      {showDrawn && (
        <button 
          type="button"
          onClick={clear}
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute top-2 right-2 text-[10px] text-white bg-white/10 hover:bg-white/20 backdrop-blur px-2.5 py-1 rounded-md z-20 transition"
        >
          Clear
        </button>
      )}
    </div>
  )
}

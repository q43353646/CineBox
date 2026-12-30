/**
 * 原生 HTML5 Canvas 实现的 Venera Image API 适配层。
 * 供 Venera 源的 onImageLoad.modifyImage 脚本在渲染层同步执行像素切片重拼（零 C++ 依赖）。
 */

export class VeneraCanvasImage {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D

  constructor(width: number, height: number) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = Math.max(1, Math.round(width))
    this.canvas.height = Math.max(1, Math.round(height))
    const ctx = this.canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')
    this.ctx = ctx
  }

  get width(): number {
    return this.canvas.width
  }

  get height(): number {
    return this.canvas.height
  }

  static empty(width: number, height: number): VeneraCanvasImage {
    return new VeneraCanvasImage(width, height)
  }

  static fromHtmlImage(img: HTMLImageElement | ImageBitmap): VeneraCanvasImage {
    const w = 'naturalWidth' in img ? img.naturalWidth : img.width
    const h = 'naturalHeight' in img ? img.naturalHeight : img.height
    const inst = new VeneraCanvasImage(w, h)
    inst.ctx.drawImage(img, 0, 0)
    return inst
  }

  copyRange(x: number, y: number, width: number, height: number): VeneraCanvasImage {
    const out = new VeneraCanvasImage(width, height)
    out.ctx.drawImage(this.canvas, x, y, width, height, 0, 0, width, height)
    return out
  }

  copyAndRotate90(): VeneraCanvasImage {
    const out = new VeneraCanvasImage(this.height, this.width)
    out.ctx.translate(out.width, 0)
    out.ctx.rotate(Math.PI / 2)
    out.ctx.drawImage(this.canvas, 0, 0)
    return out
  }

  fillImageAt(x: number, y: number, image: VeneraCanvasImage): void {
    this.ctx.drawImage(image.canvas, x, y)
  }

  fillImageRangeAt(
    x: number,
    y: number,
    image: VeneraCanvasImage,
    srcX: number,
    srcY: number,
    width: number,
    height: number
  ): void {
    this.ctx.drawImage(image.canvas, srcX, srcY, width, height, x, y, width, height)
  }

  toBlobUrl(mime = 'image/jpeg', quality = 0.92): Promise<string> {
    return new Promise((resolve, reject) => {
      this.canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Canvas toBlob failed'))
            return
          }
          resolve(URL.createObjectURL(blob))
        },
        mime,
        quality
      )
    })
  }
}

/**
 * 执行 Venera modifyImage(image) 脚本，把混淆切图还原为可直接展示的 ObjectURL。
 */
export async function applyVeneraModifyImage(
  sourceBlob: Blob,
  modifyImageScript: string
): Promise<string> {
  const bitmap = await createImageBitmap(sourceBlob)
  try {
    const srcImg = VeneraCanvasImage.fromHtmlImage(bitmap)
    const runner = new Function(
      'Image',
      'srcImage',
      `${modifyImageScript}\n;if (typeof modifyImage === 'function') { return modifyImage(srcImage); } return srcImage;`
    )
    const resultImg: VeneraCanvasImage = runner(VeneraCanvasImage, srcImg) || srcImg
    return await resultImg.toBlobUrl('image/jpeg', 0.92)
  } finally {
    bitmap.close()
  }
}

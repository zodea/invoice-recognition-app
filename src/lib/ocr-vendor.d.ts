declare module '@paddlejs-models/ocr' {
  export interface OcrResult { text?: string[], words?: (string | { text?: string })[], points?: [number,number][][] }
  export function init(detector: string, recognizer: string): Promise<void>
  export function recognize(source: HTMLImageElement | HTMLCanvasElement): Promise<OcrResult | string[]>
}

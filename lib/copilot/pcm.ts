// Raw 16-bit sound, as Deepgram sends it.
export const VOICE_RATE = 24_000

/** Pieces of the download can end in the middle of a sample; the odd byte waits for the next piece. */
export function pcmReader() {
  let rest = new Uint8Array(0)
  return (piece: Uint8Array): Float32Array<ArrayBuffer> => {
    const all = new Uint8Array(rest.length + piece.length)
    all.set(rest)
    all.set(piece, rest.length)
    const whole = all.length - (all.length % 2)
    rest = all.slice(whole)
    const view = new DataView(all.buffer, 0, whole)
    return Float32Array.from({ length: whole / 2 }, (_, i) => view.getInt16(i * 2, true) / 32768)
  }
}

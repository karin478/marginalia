const prefix = 'data:image/jpeg;base64,'
export function isFigure(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1_000_000 || !value.startsWith(prefix)) return false
  const data = value.slice(prefix.length)
  if (data.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) return false
  const bytes = Buffer.from(data, 'base64')
  return (
    bytes.length > 15 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255 &&
    bytes.at(-2) === 255 &&
    bytes.at(-1) === 217
  )
}
export const payload = (url: string) => url.slice(prefix.length)

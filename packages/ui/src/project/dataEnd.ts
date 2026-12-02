/** Bytes a DATA segment may fall short of the header's end offset (the FCS reader's tolerance too). */
export const DATA_END_SLIP = 2

/**
 * True when a stored FCS file is shorter than its header's DATA end offset promises. The offset is
 * the last data byte; writers often slip a byte or two (PengQiu's files end one byte short of it),
 * which the reader accepts as harmless, so only a real shortfall counts. The 58-byte header is
 * decoded as text; offsets of 0 mean they live in the TEXT keywords, which are not checked here.
 */
export function dataCutOff(header: string, size: number): boolean {
  const end = Number(header.slice(34, 42))
  return Number.isFinite(end) && end > 0 && size + DATA_END_SLIP < end + 1
}

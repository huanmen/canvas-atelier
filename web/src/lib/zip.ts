/** 把几个文件打成一个 zip。图片本来就压缩过，直接存进去，不再压 */
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function crc32(data: Uint8Array) {
  let c = 0xffffffff
  for (const b of data) c = TABLE[(c ^ b) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export interface ZipFile { name: string; blob: Blob; time: number }

export async function zip(files: ZipFile[]): Promise<Blob> {
  const parts: BlobPart[] = []
  const index: BlobPart[] = []
  let offset = 0
  let indexSize = 0
  for (const { name, blob, time } of files) {
    const label = new TextEncoder().encode(name)
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()))
    const d = new Date(time)
    /** 本地文件头和目录里相同的那一段：版本、UTF-8 文件名、不压缩、时间、校验、大小 */
    const common = new DataView(new ArrayBuffer(26))
    common.setUint16(0, 20, true)
    common.setUint16(2, 0x800, true)
    common.setUint16(6, (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), true)
    common.setUint16(8, ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), true)
    common.setUint32(10, crc, true)
    common.setUint32(14, blob.size, true)
    common.setUint32(18, blob.size, true)
    common.setUint16(22, label.length, true)
    const at = new DataView(new ArrayBuffer(14))
    at.setUint32(10, offset, true)
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), common.buffer, label, blob)
    index.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), common.buffer, at.buffer, label)
    offset += 30 + label.length + blob.size
    indexSize += 46 + label.length
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, indexSize, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...index, end.buffer], { type: 'application/zip' })
}

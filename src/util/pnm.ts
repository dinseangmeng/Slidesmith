export type Raster = { width: number; height: number; channels: 1 | 3; data: Uint8Array };

export function readPnm(buf: Uint8Array): Raster {
  let pos = 0;
  const token = (): string => {
    for (;;) {
      while (pos < buf.length && /\s/.test(String.fromCharCode(buf[pos]!))) pos++;
      if (buf[pos] === 0x23) {
        while (pos < buf.length && buf[pos] !== 0x0a) pos++;
        continue;
      }
      break;
    }
    let s = "";
    while (pos < buf.length && !/\s/.test(String.fromCharCode(buf[pos]!))) s += String.fromCharCode(buf[pos++]!);
    return s;
  };
  const magic = token();
  if (magic !== "P6" && magic !== "P5") throw new Error(`Unsupported PNM format ${magic}`);
  const width = Number(token());
  const height = Number(token());
  const max = Number(token());
  pos++;
  if (max > 255) throw new Error("16-bit PNM not supported");
  const channels = magic === "P6" ? 3 : 1;
  return { width, height, channels, data: buf.subarray(pos, pos + width * height * channels) };
}

export async function readPnmFile(path: string): Promise<Raster> {
  return readPnm(new Uint8Array(await Bun.file(path).arrayBuffer()));
}

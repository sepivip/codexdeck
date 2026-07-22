import jpeg from "jpeg-js";
import { KEY_IMAGE_PX } from "@claudedeck/protocol";
import { OFF } from "@codexdeck/lighting";

// Headless twin of apps/web's tiles.ts. The agent keys are solid state colours,
// so we fill an RGBA buffer and JPEG-encode it (jpeg-js, pure JS — no canvas).
// Rotation is irrelevant for a solid fill (and the OFF dot is centred), so unlike
// the browser path we don't rotate.
const OFF_BG = { r: 0x14, g: 0x14, b: 0x14 };
const OFF_DOT = { r: 0x3a, g: 0x3a, b: 0x44 };
const DOT_RADIUS = 4;

export function renderAgentTile(color: number): Uint8Array {
  const w = KEY_IMAGE_PX;
  const data = Buffer.allocUnsafe(w * w * 4);

  const bg =
    color === OFF ? OFF_BG : { r: (color >> 16) & 0xff, g: (color >> 8) & 0xff, b: color & 0xff };
  for (let i = 0; i < w * w; i++) {
    data[i * 4] = bg.r;
    data[i * 4 + 1] = bg.g;
    data[i * 4 + 2] = bg.b;
    data[i * 4 + 3] = 0xff;
  }

  if (color === OFF) {
    const c = w / 2;
    for (let y = 0; y < w; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - c, dy = y - c;
        if (dx * dx + dy * dy <= DOT_RADIUS * DOT_RADIUS) {
          const i = (y * w + x) * 4;
          data[i] = OFF_DOT.r;
          data[i + 1] = OFF_DOT.g;
          data[i + 2] = OFF_DOT.b;
        }
      }
    }
  }

  return new Uint8Array(jpeg.encode({ data, width: w, height: w }, 90).data);
}

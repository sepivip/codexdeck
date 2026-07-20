import { KEY_IMAGE_PX } from '@claudedeck/protocol';
import { OFF } from '@codexdeck/lighting';

// The physical Codex Micro distinguishes lit from unlit optically (a white LED behind a
// cream cap). An LCD cannot: idle is #FFFFFF, so an unlit key drawn cream would be
// indistinguishable from idle. So OFF renders as a dark neutral with a dim centre dot —
// clearly "present but unassigned", and clearly not a dead screen.
const OFF_BG = '#141414';
const OFF_DOT = '#3a3a44';

/** Draw into a 60×60 canvas, rotate 90° CW (protocol v3), return JPEG bytes. */
export async function encodeKeyJpeg(draw: (ctx: CanvasRenderingContext2D) => void): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = KEY_IMAGE_PX;
  const ctx = canvas.getContext('2d')!;
  ctx.save();
  ctx.translate(KEY_IMAGE_PX, 0);
  ctx.rotate(Math.PI / 2);
  draw(ctx);
  ctx.restore();
  const blob: Blob = await new Promise((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9));
  return new Uint8Array(await blob.arrayBuffer());
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** An agent key: solid state colour — exactly what the real device's frosted cap does. */
export function renderAgentTile(color: number): Promise<Uint8Array> {
  return encodeKeyJpeg((ctx) => {
    if (color === OFF) {
      ctx.fillStyle = OFF_BG;
      ctx.fillRect(0, 0, KEY_IMAGE_PX, KEY_IMAGE_PX);
      ctx.fillStyle = OFF_DOT;
      ctx.beginPath();
      ctx.arc(KEY_IMAGE_PX / 2, KEY_IMAGE_PX / 2, 4, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.fillStyle = hex(color);
    ctx.fillRect(0, 0, KEY_IMAGE_PX, KEY_IMAGE_PX);
  });
}

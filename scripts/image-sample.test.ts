import sharp from "sharp";
import { composeWhiteMain, CANVAS } from "../src/modules/image-studio/image-sample";
let failed = 0;
const t = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : "  " + d}`); if (!ok) failed++; };
(async () => {
  // 1200x1200 white photo with a 400x600 dark-green product, off-centre
  const src = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 400, height: 600, channels: 3, background: { r: 30, g: 90, b: 40 } } }).png().toBuffer(), left: 100, top: 80 }]).png().toBuffer();
  const o = await composeWhiteMain(src);
  t("sample: product found at its real size", !!o && o.productW === 400 && o.productH === 600, JSON.stringify(o && [o.productW, o.productH]));
  const m = await sharp(o!.jpeg).metadata();
  t("sample: square canvas", m.width === CANVAS && m.height === CANVAS);
  const { data } = await sharp(o!.jpeg).raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => { const i = (y * CANVAS + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
  t("sample: corners are pure white", px(2, 2).every((v) => v >= 253) && px(CANVAS - 3, CANVAS - 3).every((v) => v >= 253));
  t("sample: centre is the product colour", Math.abs(px(1000, 1000)[1] - 90) < 6, String(px(1000, 1000)));
  t("sample: product height is about 85% of the frame", o!.scale > 2.7 && o!.scale < 2.9, String(o!.scale));
  t("sample: big enlargement is flagged", o!.notes.length === 1);
  const blank = await sharp({ create: { width: 500, height: 500, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer();
  t("sample: an all-white photo gives nothing", (await composeWhiteMain(blank)) === null);
  if (failed) { console.log("FAILED"); process.exit(1); } else console.log("ALL PASSED");
})();

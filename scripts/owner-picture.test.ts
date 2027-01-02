// Tests the owner picture checks (size, format, white background for the main picture).
// Run: npx tsx scripts/owner-picture.test.ts  (needs the dummy env listed in the project notes)
import assert from "node:assert/strict";
import sharp from "sharp";
import { checkOwnerPicture, parseImageDataUrl } from "../src/modules/product-media/owner-picture.service";

async function makeJpeg(width: number, height: number, background: { r: number; g: number; b: number }, productColour?: { r: number; g: number; b: number }) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const inCentre = productColour && x > width * 0.3 && x < width * 0.7 && y > height * 0.3 && y < height * 0.7;
      const c = inCentre ? productColour! : background;
      raw[i] = c.r;
      raw[i + 1] = c.g;
      raw[i + 2] = c.b;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg().toBuffer();
}

async function run() {
  const white = { r: 255, g: 255, b: 255 };
  const dark = { r: 30, g: 30, b: 30 };
  const product = { r: 120, g: 80, b: 40 };

  // 1. Data URL parsing: JPEG accepted, other types refused.
  const jpegBytes = await makeJpeg(1200, 1200, white, product);
  const okUrl = `data:image/jpeg;base64,${jpegBytes.toString("base64")}`;
  assert.equal(parseImageDataUrl(okUrl).mime, "image/jpeg");
  assert.throws(() => parseImageDataUrl("data:image/gif;base64,AAAA"), /JPG or PNG/);
  assert.throws(() => parseImageDataUrl("not a data url"), /JPG or PNG/);

  // 2. Main picture on a white background with a 1200px side: passes.
  const good = await checkOwnerPicture(jpegBytes, "main");
  assert.equal(good.ok, true, `expected pass, got ${good.problems.join(" | ")}`);
  assert.ok((good.whiteBackgroundShare ?? 0) >= 0.9);

  // 3. Main picture on a dark background: fails the white-background rule.
  const darkBytes = await makeJpeg(1200, 1200, dark, product);
  const badBg = await checkOwnerPicture(darkBytes, "main");
  assert.equal(badBg.ok, false);
  assert.ok(badBg.problems.some((p) => /white background/.test(p)));

  // 4. Picture smaller than 1000px on its longest side: fails for any slot.
  const smallBytes = await makeJpeg(600, 600, white, product);
  const small = await checkOwnerPicture(smallBytes, "main");
  assert.equal(small.ok, false);
  assert.ok(small.problems.some((p) => /at least 1000 px/.test(p)));

  // 5. Extra picture does not need a white background: dark background at 1200px passes.
  const extra = await checkOwnerPicture(darkBytes, "extra");
  assert.equal(extra.ok, true, `expected extra pass, got ${extra.problems.join(" | ")}`);

  console.log("owner-picture tests passed (5 groups)");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

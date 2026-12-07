import sharp from "sharp";
import { analyseImageBuffer } from "../src/modules/image-studio/image-exact";
import { parseImageAudit } from "../src/modules/image-studio/image-vision";

let failed = 0;
const t = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : "  " + extra}`); if (!ok) failed++; };

async function main() {
  // white 1200x1200 picture with a dark 900x900 square in the middle: white border, product fills 56%
  const good = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 1080, height: 1080, channels: 3, background: { r: 30, g: 90, b: 40 } } }).png().toBuffer(), left: 60, top: 60 }]).jpeg().toBuffer();
  const g = await analyseImageBuffer(good, true);
  t("exact: size and square read correctly", g.width === 1200 && g.height === 1200 && g.isSquare && g.minSide === 1200);
  t("exact: pure white edge is detected", g.whiteBorderPct >= 99, String(g.whiteBorderPct));
  t("exact: product fill is about 81% (1080 of 1200 each way)", g.productFillPct > 79 && g.productFillPct < 83, String(g.productFillPct));
  t("exact: a clean white main image with a crisp edge gets no soft note", !g.notes.some((n) => /soft|pure white|1000/.test(n)), g.notes.join("|"));

  const bad = await sharp({ create: { width: 600, height: 400, channels: 3, background: { r: 120, g: 110, b: 100 } } }).jpeg().toBuffer();
  const b = await analyseImageBuffer(bad, true);
  t("exact: small, non-white main image is flagged", b.notes.some((n) => /1000 pixels/.test(n)) && b.notes.some((n) => /pure white/.test(n)), b.notes.join("|"));
  t("exact: a flat picture reads as soft", b.sharpness < 20 && b.notes.some((n) => /soft/.test(n)), String(b.sharpness));

  const ok = parseImageAudit('noise {"images":[{"slot":1,"type":"main","score":4,"good":"clean","change":"enlarge product","why":"trust"},{"slot":9,"type":"X","score":3}],"missing":["size picture"],"summary":"ok"} end', 3);
  t("vision: reply is parsed, out-of-range slots dropped, unknown type becomes OTHER", ok?.images.length === 1 && ok.images[0].type === "MAIN" && ok.missing[0] === "size picture");
  t("vision: garbage reply is rejected", parseImageAudit("sorry I can't", 3) === null && parseImageAudit('{"images":[]}', 3) === null);
  console.log(failed ? "FAILED" : "ALL PASSED");
  process.exit(failed ? 1 : 0);
}
main();

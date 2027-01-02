import type { Request, Response } from "express";
import { z } from "zod";
import { sendExtraImages } from "../listing-execution/extra-image-send.service";
import { replaceExtraPicture, saveOwnerPicture } from "./owner-picture.service";

const mainSchema = z.object({
  sellerId: z.string().optional(),
  sku: z.string().min(1),
  asin: z.string().optional().nullable(),
  productName: z.string().optional().nullable(),
  dataUrl: z.string().min(1)
});

const extraSchema = mainSchema.extend({
  position: z.coerce.number().int().min(1).max(5)
});

const sendSchema = z.object({
  sellerId: z.string().optional(),
  sku: z.string().min(1)
});

function sendError(res: Response, error: unknown) {
  res.status(400).json({
    ok: false,
    message: error instanceof Error ? error.message : "Could not save the picture."
  });
}

export async function postOwnerMainPictureController(req: Request, res: Response): Promise<void> {
  const parsed = mainSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, message: "Please choose a product and a JPG or PNG picture." });
    return;
  }
  try {
    const result = await saveOwnerPicture({ ...parsed.data, sellerId: parsed.data.sellerId ?? "default" });
    if (!result.ok) {
      res.status(400).json({ ok: false, message: result.check.problems.join(" "), check: result.check });
      return;
    }
    res.json({ ok: true, message: "Main picture saved. It has not been sent to Amazon yet.", check: result.check, row: result.row });
  } catch (error) {
    sendError(res, error);
  }
}

export async function postOwnerExtraPictureController(req: Request, res: Response): Promise<void> {
  const parsed = extraSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, message: "Please choose a product, a position from 1 to 5, and a JPG or PNG picture." });
    return;
  }
  try {
    const result = await replaceExtraPicture({
      sellerId: parsed.data.sellerId ?? "default",
      sku: parsed.data.sku,
      position: parsed.data.position,
      dataUrl: parsed.data.dataUrl
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, message: result.check.problems.join(" "), check: result.check });
      return;
    }
    res.json({ ok: true, message: "Extra picture saved. It has not been sent to Amazon yet.", check: result.check, row: result.row });
  } catch (error) {
    sendError(res, error);
  }
}

export async function postSendExtraImagesController(req: Request, res: Response): Promise<void> {
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, message: "Please choose a product." });
    return;
  }
  try {
    const message = await sendExtraImages(parsed.data.sellerId ?? "default", parsed.data.sku);
    res.json({ ok: true, message });
  } catch (error) {
    sendError(res, error);
  }
}

import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import {
  getProductMediaDebugController,
  postManualProductMediaController,
  postProductMediaCatalogSyncController
} from "./product-media.controller";
import {
  postOwnerExtraPictureController,
  postOwnerMainPictureController,
  postSendExtraImagesController
} from "./owner-picture.controller";

export const productMediaRouter = Router();

productMediaRouter.get("/debug", asyncHandler(getProductMediaDebugController));
productMediaRouter.post("/sync-catalog-images", asyncHandler(postProductMediaCatalogSyncController));
productMediaRouter.post("/manual", asyncHandler(postManualProductMediaController));
// Owner uploads own pictures. Saving does not send to Amazon.
productMediaRouter.post("/owner-picture/main", asyncHandler(postOwnerMainPictureController));
productMediaRouter.post("/owner-picture/extra", asyncHandler(postOwnerExtraPictureController));
// Sends saved extra pictures to Amazon. Gated by the picture-changes switch (off by default).
productMediaRouter.post("/owner-picture/send-extra", asyncHandler(postSendExtraImagesController));

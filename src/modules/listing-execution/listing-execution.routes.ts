import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler";
import { postExecuteListingContentAction, postPreviewItemHighlights } from "./listing-execution.controller";

export const listingExecutionRoutes = Router();

listingExecutionRoutes.post("/:id/execute", asyncHandler(postExecuteListingContentAction));
listingExecutionRoutes.post("/:id/preview-item-highlights", asyncHandler(postPreviewItemHighlights));

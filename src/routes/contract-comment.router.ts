import { authenticateJWT } from "../middlewares/auth";
import { ContractCommentsController } from "../controllers/contract-comment.controller";
import multer from "multer";
import { MAX_UPLOAD_BYTES } from "../config/upload.config";
import { Router } from "express";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

const router = Router();

router.post(
  "/:contractUuid",
  authenticateJWT,
  upload.single("contractCommentFile"),
  ContractCommentsController.create
);

export default router;

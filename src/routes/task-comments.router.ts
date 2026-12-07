import { authenticateJWT } from "../middlewares/auth";
import { TasksCommentsController } from "../controllers/task-comments.controller";
import multer from "multer";
import { MAX_UPLOAD_BYTES } from "../config/upload.config";
import { Router } from "express";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

const router = Router();

router.post(
  "/:taskUuid",
  authenticateJWT,
  upload.single("taskCommentFile"),
  TasksCommentsController.create
);

export default router;

import { authenticateJWT } from "../middlewares/auth";
import { TasksController } from "../controllers/tasks.controller";
import multer from "multer";
import { MAX_UPLOAD_BYTES } from "../config/upload.config";
import { Router } from "express";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

const router = Router();

router.post(
  "/",
  authenticateJWT,
  upload.single("taskCommentFile"),
  TasksController.create
);

router.post("/search", authenticateJWT, TasksController.search);

router.get("/", authenticateJWT, TasksController.getCreatedTasks);

router.get("/assigned/tasks", authenticateJWT, TasksController.getAssignedTasks);

router.get("/:taskUuid", authenticateJWT, TasksController.getTaskDetail);

router.patch("/:taskUuid", authenticateJWT, TasksController.update);

router.delete("/:taskUuid", authenticateJWT, TasksController.deleteTask);


export default router;

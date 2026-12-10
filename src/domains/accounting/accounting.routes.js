import express from "express";
import { getStatements, exportQaydExcel } from "./accounting.controller.js";
import { resolveTenant } from "../../middlewares/tenant.middleware.js";
import { protect, restrictTo } from "../../middlewares/auth.middleware.js";

const router = express.Router();

router.use(resolveTenant);
router.use(protect);
router.use(restrictTo("store_owner", "branch_manager"));

router.get("/statements", getStatements);
router.get("/export/qayd-excel", exportQaydExcel);

export default router;

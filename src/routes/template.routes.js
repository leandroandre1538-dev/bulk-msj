import { Router } from "express";
import multer from 'multer';
import { authRequired } from '../middlewares/validateToken.js';
import { getTemplates, sendMessagesByTemplateAndListContacts, uploadHeaderMedia } from "../controllers/template.controller.js";

// Vercel limita el body a ~4.5 MB; los archivos más grandes se envían como enlace público.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

const router = Router();

router.get('/getTemplates', authRequired, getTemplates);
router.post('/media', authRequired, upload.single('file'), uploadHeaderMedia);
router.post('/sendMessages', authRequired, sendMessagesByTemplateAndListContacts);

export default router;

import Credential from '../models/credential.model.js';
import { appendExecutionResults } from './execution.controller.js';
import {
    buildTemplatePayload,
    checkMediaLink,
    fetchTemplates,
    getHeaderMediaFormat,
    isValidPhone,
    mediaProblem,
    normalizePhone,
    runWithConcurrency,
    sendTemplateMessage,
    uploadMedia
} from '../libs/whatsapp.js';

// Máximo de destinatarios por petición. El frontend envía la lista en lotes de este tamaño
// para no superar el tiempo máximo de una función serverless.
export const MAX_RECIPIENTS_PER_REQUEST = 50;
const CONCURRENCY = 5;

// Las credenciales de WhatsApp se leen del servidor; nunca viajan desde el navegador.
const getUserCredential = (userId) => Credential.findOne({ userId });

const MISSING_CREDENTIAL = 'Configura tus credenciales de WhatsApp en Configuración antes de continuar';

export const getTemplates = async (req, res) => {
    try {
        const credential = await getUserCredential(req.user.id);
        if (!credential) {
            return res.status(400).json({ message: MISSING_CREDENTIAL });
        }

        const templates = await fetchTemplates(credential);
        // Solo las plantillas aprobadas por Meta se pueden enviar.
        const approved = templates.filter((t) => String(t.status).toUpperCase() === 'APPROVED');
        res.json({ data: approved });
    } catch (error) {
        console.error('Error al obtener plantillas:', error.message);
        res.status(error.status && error.status < 500 ? 400 : 502).json({ message: error.message });
    }
};

// Sube el archivo del encabezado (imagen, video o documento) a WhatsApp y devuelve su id.
// Vercel limita cada petición a ~4.5 MB; para archivos más grandes se usa un enlace público.
export const uploadHeaderMedia = async (req, res) => {
    const format = String(req.body?.format || '').toUpperCase();
    if (!req.file) {
        return res.status(400).json({ message: 'No se recibió ningún archivo' });
    }
    const problem = mediaProblem(format, req.file.mimetype, req.file.size);
    if (problem) {
        return res.status(400).json({ message: problem });
    }

    try {
        const credential = await getUserCredential(req.user.id);
        if (!credential) {
            return res.status(400).json({ message: MISSING_CREDENTIAL });
        }
        const id = await uploadMedia(credential, req.file);
        res.json({ id, filename: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size });
    } catch (error) {
        console.error('Error al subir el archivo a WhatsApp:', error.message);
        res.status(502).json({ message: `WhatsApp rechazó el archivo: ${error.message}` });
    }
};

// Valida el archivo del encabezado que llega con el envío. Devuelve el error o null.
const headerMediaProblem = async (template, headerMedia) => {
    const format = getHeaderMediaFormat(template);
    if (!format) return null;
    if (headerMedia?.id) {
        return /^\d+$/.test(String(headerMedia.id)) ? null : 'El id del archivo no es válido; vuelve a subirlo';
    }
    if (headerMedia?.link) return checkMediaLink(String(headerMedia.link), format);
    return null; // buildTemplatePayload devuelve el error por cada destinatario
};

export const sendMessagesByTemplateAndListContacts = async (req, res) => {
    const { template, recipientList, executionId, headerMedia } = req.body;

    if (!template?.name || !Array.isArray(template.components)) {
        return res.status(400).json({ message: 'Plantilla inválida' });
    }
    if (!Array.isArray(recipientList) || recipientList.length === 0) {
        return res.status(400).json({ message: 'La lista de destinatarios está vacía' });
    }
    if (recipientList.length > MAX_RECIPIENTS_PER_REQUEST) {
        return res.status(400).json({ message: `Máximo ${MAX_RECIPIENTS_PER_REQUEST} destinatarios por petición` });
    }

    try {
        const credential = await getUserCredential(req.user.id);
        if (!credential) {
            return res.status(400).json({ message: MISSING_CREDENTIAL });
        }

        const mediaError = await headerMediaProblem(template, headerMedia);
        if (mediaError) {
            return res.status(400).json({ message: mediaError, code: 'INVALID_HEADER_MEDIA' });
        }

        const results = await runWithConcurrency(recipientList, CONCURRENCY, async (recipient) => {
            const phone = normalizePhone(recipient?.number);
            if (!isValidPhone(phone)) {
                return { phone: String(recipient?.number ?? ''), state: 'warning', description: 'Número inválido (usa código de país, ej. 51987654321)' };
            }
            try {
                const payload = buildTemplatePayload(template, recipient.variables, phone, headerMedia);
                await sendTemplateMessage(payload, credential);
                return { phone, state: 'success', description: '' };
            } catch (error) {
                console.error(`Error al enviar mensaje a ${phone}:`, error.message);
                return { phone, state: 'warning', description: error.message };
            }
        });

        // Guarda el resultado del lote en el historial (si el envío está registrado)
        if (executionId) {
            await appendExecutionResults(executionId, req.user.id, results)
                .catch((error) => console.error('No se pudo guardar el historial del lote:', error));
        }

        res.json({ results });
    } catch (error) {
        console.error('Error al procesar los mensajes:', error);
        res.status(500).json({ message: 'Error al procesar los mensajes' });
    }
};

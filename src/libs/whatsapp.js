import { GRAPH_API_VERSION } from "../config.js";

const GRAPH_URL = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

// Deja solo dígitos: WhatsApp espera el número con código de país, sin "+" ni espacios (ej. 51987654321).
export const normalizePhone = (value) => String(value ?? '').replace(/\D/g, '');

export const isValidPhone = (phone) => phone.length >= 8 && phone.length <= 15;

// Cantidad de variables {{n}} de un texto (usa el mayor índice encontrado).
const placeholderCount = (text = '') => {
    const indexes = (text.match(/{{\s*\d+\s*}}/g) || []).map((m) => parseInt(m.replace(/\D/g, ''), 10));
    return indexes.length ? Math.max(...indexes) : 0;
};

const textParameters = (text, values = [], section) => {
    const count = placeholderCount(text);
    const parameters = [];
    for (let i = 0; i < count; i++) {
        const value = values[i] == null ? '' : String(values[i]).trim();
        if (!value) {
            throw new Error(`Falta el valor de {{${i + 1}}} en ${section}`);
        }
        parameters.push({ type: 'text', text: value });
    }
    return parameters;
};

// Formatos de encabezado con archivo y lo que acepta WhatsApp para cada uno.
// types: null = cualquier tipo de archivo (documentos).
export const MEDIA_RULES = {
    IMAGE: { label: 'una imagen', types: ['image/jpeg', 'image/png'], maxBytes: 5 * 1024 * 1024 },
    VIDEO: { label: 'un video', types: ['video/mp4', 'video/3gpp'], maxBytes: 16 * 1024 * 1024 },
    DOCUMENT: { label: 'un documento', types: null, maxBytes: 100 * 1024 * 1024 }
};

// Formato del encabezado con archivo de la plantilla (IMAGE, VIDEO, DOCUMENT) o null.
export const getHeaderMediaFormat = (template) => {
    const header = (template?.components || []).find((c) => String(c.type || '').toUpperCase() === 'HEADER');
    const format = String(header?.format || '').toUpperCase();
    return MEDIA_RULES[format] ? format : null;
};

/**
 * Construye el mensaje de plantilla para la Cloud API.
 * @param template    plantilla tal como la devuelve Meta (name, language, components)
 * @param variables   { header: [], body: [], buttons: [] } valores de cada {{n}} en orden
 * @param to          número de destino ya normalizado
 * @param headerMedia archivo del encabezado: { id } (subido a Meta) o { link } (URL pública), y filename opcional.
 *                    No se usa el ejemplo de la plantilla (header_handle): es un enlace temporal que Meta
 *                    solo usa para revisar la plantilla y, si se envía, el mensaje se acepta pero nunca llega.
 */
export const buildTemplatePayload = (template, variables = {}, to, headerMedia = null) => {
    const components = [];

    for (const component of template.components || []) {
        const type = String(component.type || '').toUpperCase();

        if (type === 'HEADER') {
            const format = String(component.format || 'TEXT').toUpperCase();
            if (MEDIA_RULES[format]) {
                const mediaType = format.toLowerCase();
                const media = headerMedia?.id ? { id: String(headerMedia.id) } : headerMedia?.link ? { link: String(headerMedia.link) } : null;
                if (!media) {
                    throw new Error(`La plantilla lleva ${MEDIA_RULES[format].label} en el encabezado: súbelo o pega su enlace antes de enviar`);
                }
                if (format === 'DOCUMENT' && headerMedia.filename) media.filename = String(headerMedia.filename);
                components.push({ type: 'header', parameters: [{ type: mediaType, [mediaType]: media }] });
            } else if (format === 'TEXT') {
                const parameters = textParameters(component.text, variables.header, 'el header');
                if (parameters.length) components.push({ type: 'header', parameters });
            }
        } else if (type === 'BODY') {
            const parameters = textParameters(component.text, variables.body, 'el body');
            if (parameters.length) components.push({ type: 'body', parameters });
        } else if (type === 'BUTTONS') {
            // Los valores de botones se consumen en orden, uno por cada botón URL con variable.
            let next = 0;
            (component.buttons || []).forEach((button, index) => {
                const buttonType = String(button.type || '').toUpperCase();
                if (buttonType === 'URL' && placeholderCount(button.url) > 0) {
                    const value = variables.buttons?.[next++];
                    const text = value == null ? '' : String(value).trim();
                    if (!text) throw new Error(`Falta el valor de la variable del botón "${button.text}"`);
                    components.push({
                        type: 'button',
                        sub_type: 'url',
                        index: String(index),
                        parameters: [{ type: 'text', text }]
                    });
                }
            });
        }
        // FOOTER y botones sin variables no necesitan parámetros.
    }

    return {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        template: {
            name: template.name,
            language: { code: template.language || 'es' },
            ...(components.length ? { components } : {})
        }
    };
};

const graphError = (data, status) =>
    data?.error?.error_data?.details || data?.error?.error_user_msg || data?.error?.message || `Error HTTP ${status}`;

export const sendTemplateMessage = async (payload, { phoneId, tokenAccess }) => {
    const response = await fetch(`${GRAPH_URL}/${phoneId}/messages`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${tokenAccess}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(graphError(data, response.status));
    return data;
};

// Sube un archivo a WhatsApp y devuelve su id (Meta lo guarda 30 días).
export const uploadMedia = async ({ phoneId, tokenAccess }, { buffer, mimetype, originalname }) => {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimetype);
    form.append('file', new Blob([buffer], { type: mimetype }), originalname || 'archivo');
    const response = await fetch(`${GRAPH_URL}/${phoneId}/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenAccess}` },
        body: form
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.id) throw new Error(graphError(data, response.status));
    return data.id;
};

const formatMB = (bytes) => `${Math.round(bytes / (1024 * 1024))} MB`;

// Revisa que un archivo cumpla lo que WhatsApp acepta para el encabezado. Devuelve el error o null.
export const mediaProblem = (format, mimetype, size) => {
    const rule = MEDIA_RULES[format];
    if (!rule) return 'La plantilla no lleva un archivo en el encabezado';
    const type = String(mimetype || '').split(';')[0].trim().toLowerCase();
    if (type === 'text/html') {
        return 'El enlace abre una página web, no el archivo. Usa un enlace directo al archivo (Google Drive o Dropbox no sirven tal cual)';
    }
    if (rule.types && !rule.types.includes(type)) {
        return `WhatsApp solo acepta ${rule.types.join(' o ')} para ${rule.label} (el archivo es ${type || 'de tipo desconocido'})`;
    }
    if (size && size > rule.maxBytes) {
        return `El archivo pesa ${formatMB(size)}; WhatsApp acepta hasta ${formatMB(rule.maxBytes)} para ${rule.label}`;
    }
    return null;
};

// Comprueba que un enlace público sea descargable y del tipo correcto antes de enviar.
// Meta descarga el archivo después de aceptar el mensaje: si falla, el mensaje no llega y no hay error inmediato.
export const checkMediaLink = async (link, format) => {
    let url;
    try {
        url = new URL(link);
    } catch {
        return 'El enlace del archivo no es una URL válida';
    }
    if (url.protocol !== 'https:') return 'El enlace del archivo debe empezar con https://';

    const request = (method, headers = {}) =>
        fetch(url, { method, headers, redirect: 'follow', signal: AbortSignal.timeout(8000) });
    try {
        let response = await request('HEAD');
        if (!response.ok) response = await request('GET', { Range: 'bytes=0-0' });
        if (!response.ok) return `No se pudo descargar el archivo del enlace (HTTP ${response.status}). Debe ser público`;
        const range = response.headers.get('content-range'); // "bytes 0-0/12345" si se pidió por rango
        const size = Number(range?.split('/')[1]) || Number(response.headers.get('content-length')) || 0;
        response.body?.cancel?.().catch(() => {});
        return mediaProblem(format, response.headers.get('content-type'), size);
    } catch (error) {
        return `No se pudo abrir el enlace del archivo (${error.name === 'TimeoutError' ? 'tardó demasiado' : error.message})`;
    }
};

// GET genérico a la Graph API. El error incluye el código de Meta (190 = token inválido o caducado).
export const graphGet = async (path, tokenAccess) => {
    const response = await fetch(`${GRAPH_URL}/${path}`, { headers: { Authorization: `Bearer ${tokenAccess}` } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(graphError(data, response.status));
        error.status = response.status;
        error.code = data?.error?.code;
        throw error;
    }
    return data;
};

// Pide varios campos de un objeto. Si Meta rechaza alguno (no existe en esta versión o falta permiso),
// los vuelve a pedir uno por uno y conserva los que sí responden.
export const graphGetFields = async (id, fields, tokenAccess) => {
    try {
        return await graphGet(`${id}?fields=${fields.join(',')}`, tokenAccess);
    } catch (error) {
        if (error.code === 190 || fields.length === 1) throw error;
        const parts = await Promise.all(
            fields.map((field) => graphGet(`${id}?fields=${field}`, tokenAccess).catch(() => ({})))
        );
        const merged = Object.assign({}, ...parts);
        if (!Object.keys(merged).some((key) => key !== 'id')) throw error;
        return merged;
    }
};

// Trae todas las plantillas de la cuenta (con paginación).
export const fetchTemplates = async ({ wabId, tokenAccess }) => {
    let url = `${GRAPH_URL}/${wabId}/message_templates?fields=name,language,status,category,components&limit=100`;
    const templates = [];

    for (let page = 0; url && page < 10; page++) {
        const response = await fetch(url, { headers: { Authorization: `Bearer ${tokenAccess}` } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(graphError(data, response.status));
            error.status = response.status;
            throw error;
        }
        templates.push(...(data.data || []));
        url = data.paging?.next;
    }
    return templates;
};

// Ejecuta worker sobre items con un máximo de `limit` tareas simultáneas, conservando el orden.
export const runWithConcurrency = async (items, limit, worker) => {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const i = cursor++;
            results[i] = await worker(items[i], i);
        }
    });
    await Promise.all(runners);
    return results;
};

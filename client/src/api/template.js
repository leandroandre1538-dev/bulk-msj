import axios from './axios.js';

// Las credenciales de WhatsApp se leen en el servidor, no se envían desde el navegador.
export const getTemplatesRequest = () => axios.get(`/templates/getTemplates`);

export const sendMessagesByTemplateRequest = (data) => axios.post(`/templates/sendMessages`, data);

// Sube a WhatsApp el archivo del encabezado (imagen, video o documento) y devuelve { id, filename, ... }.
export const uploadHeaderMediaRequest = (file, format) => {
    const form = new FormData();
    form.append('format', format);
    form.append('file', file);
    return axios.post(`/templates/media`, form);
};

// Límite de subida de documentos por archivo. Debe coincidir con el frontend
// (spike-main/helpers/upload.helper.js → MAX_UPLOAD_MB).
export const MAX_UPLOAD_MB = 25;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

import { invoke } from '@tauri-apps/api/core';

export async function loadCollection(path) {
  return await invoke('load_collection', { path });
}

export async function saveCollection(path, collection) {
  return await invoke('save_collection', { path, collection });
}

export async function importBrunoCollection(path) {
  return await invoke('import_bruno_collection', { path });
}

export const sendRequest = (id, request) => invoke('send_request', { id, request });
export const cancelRequest = (id) => invoke('cancel_request', { id });
export const loadEnvironment = (path) => invoke('load_environment', { path });
export const exportCollection = (path, sourcePath, collection) => invoke('export_collection', { path, sourcePath, collection });
export const listEnvironments = () => invoke('list_environments');
export const loadSavedEnvironment = (id) => invoke('load_saved_environment', { id });
export const saveEnvironment = (id, environment) => invoke('save_environment', { id, environment });
export const deleteEnvironment = (id) => invoke('delete_environment', { id });
export const exportEnvironment = (path, environment) => invoke('export_environment', { path, environment });
export const resolveEnvironment = (rows) => invoke('resolve_environment', { rows });
export const previewEnvironment = (environment) => invoke('preview_environment', { environment });
export const resolveEnvironmentDocument = (environment) => invoke('resolve_environment_document', { environment });
export const loadAiSettings = () => invoke('load_ai_settings');
export const saveAiSettings = (settings) => invoke('save_ai_settings', { settings });
export const ollamaModels = (id, serverUrl) => invoke('ollama_models', { id, serverUrl });
export const explainAiRun = (id, settings, context, question) => invoke('explain_ai_run', { id, settings, context, question });
export const chatAi = (id, settings, catalog, messages, context) => invoke('chat_ai', { id, settings, catalog, messages, context });

import { contextBridge, ipcRenderer } from 'electron';
import type { LaymoriAPI } from '../src/shared/model';

const api: LaymoriAPI = {
  getSnapshot: () => ipcRenderer.invoke('laymori:snapshot'),
  edit: request => ipcRenderer.invoke('laymori:edit', request),
  select: ids => ipcRenderer.invoke('laymori:select', ids),
  undo: () => ipcRenderer.invoke('laymori:undo'), redo: () => ipcRenderer.invoke('laymori:redo'),
  newDocument: () => ipcRenderer.invoke('laymori:new'), openDocument: () => ipcRenderer.invoke('laymori:open'),
  saveDocument: saveAs => ipcRenderer.invoke('laymori:save', saveAs),
  exportImage: (format, options) => ipcRenderer.invoke('laymori:export', format, options),
  saveSelection: () => ipcRenderer.invoke('laymori:save-selection'),
  importImage: () => ipcRenderer.invoke('laymori:import-image'),
  getMcpStatus: () => ipcRenderer.invoke('laymori:mcp-status'),
  setMcpEnabled: enabled => ipcRenderer.invoke('laymori:mcp-enabled', enabled),
  copyText: text => ipcRenderer.invoke('laymori:copy', text),
  copySelection: () => ipcRenderer.invoke('laymori:copy-selection'),
  pasteSelection: () => ipcRenderer.invoke('laymori:paste-selection'),
  onSnapshot: callback => { const handler = (_event: unknown, snapshot: Parameters<typeof callback>[0]) => callback(snapshot); ipcRenderer.on('laymori:changed', handler); return () => { ipcRenderer.removeListener('laymori:changed', handler); }; },
  onMcpStatus: callback => { const handler = (_event: unknown, status: Parameters<typeof callback>[0]) => callback(status); ipcRenderer.on('laymori:mcp-status-changed', handler); return () => { ipcRenderer.removeListener('laymori:mcp-status-changed', handler); }; },
};
contextBridge.exposeInMainWorld('laymori', api);

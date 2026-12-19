import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  IPC,
  type AppRuntimeInfo,
  type AppSettings,
  type FullscreenState,
  type LoadedDocument,
  type MaximizeState,
  type PerformanceDiagnosticsReport,
  type SaveResult,
} from '../shared/contracts';

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  openDocxDialog: (): Promise<string | null> => ipcRenderer.invoke(IPC.openDialog),
  readDocument: (docPath: string): Promise<LoadedDocument> => ipcRenderer.invoke(IPC.readDocument, docPath),
  saveAnnotations: (docPath: string, json: string): Promise<SaveResult> => ipcRenderer.invoke(IPC.saveAnnotations, docPath, json),
  loadSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.loadSettings),
  saveSettings: (settings: AppSettings): Promise<SaveResult> => ipcRenderer.invoke(IPC.saveSettings, settings),
  getRuntimeInfo: (): Promise<AppRuntimeInfo> => ipcRenderer.invoke(IPC.runtimeInfo),
  toggleFullscreen: (): Promise<FullscreenState> => ipcRenderer.invoke(IPC.toggleFullscreen),
  getWindowState: (): Promise<{ fullscreen: boolean; maximized: boolean }> => ipcRenderer.invoke(IPC.getWindowState),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke(IPC.minimize),
  toggleMaximizeWindow: (): Promise<MaximizeState> => ipcRenderer.invoke(IPC.toggleMaximize),
  requestWindowClose: (): Promise<void> => ipcRenderer.invoke(IPC.requestClose),
  beginPerformanceDiagnostics: (sessionId: string): Promise<void> => ipcRenderer.invoke(IPC.performanceDiagnosticsBegin, sessionId),
  reportPerformanceDiagnostics: (report: PerformanceDiagnosticsReport): Promise<void> => ipcRenderer.invoke(IPC.performanceDiagnosticsReport, report),
  confirmWindowClose: (): void => ipcRenderer.send(IPC.confirmClose),
  cancelWindowClose: (): void => ipcRenderer.send(IPC.cancelClose),
  onCloseRequested: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on(IPC.closeRequested, listener);
    return () => ipcRenderer.removeListener(IPC.closeRequested, listener);
  },
  onFullscreenChanged: (callback: (state: FullscreenState) => void): (() => void) => subscribe(IPC.fullscreenChanged, callback),
  onMaximizedChanged: (callback: (state: MaximizeState) => void): (() => void) => subscribe(IPC.maximizedChanged, callback),
  onFilesDropped: (callback: (paths: string[]) => void): (() => void) => {
    const listener = (event: Event) => {
      const dropEvent = event as DragEvent;
      const paths: string[] = [];
      const files = dropEvent.dataTransfer?.files;
      if (files) {
        for (const file of Array.from(files)) {
          try {
            const filePath = webUtils.getPathForFile(file);
            if (filePath) paths.push(filePath);
          } catch {
            // A synthetic or inaccessible dropped file is ignored.
          }
        }
      }
      callback(paths);
    };
    const dragOver = (event: Event) => {
      const dragEvent = event as DragEvent;
      if (dragEvent.dataTransfer && Array.from(dragEvent.dataTransfer.types).includes('Files')) {
        dragEvent.preventDefault();
        dragEvent.dataTransfer.dropEffect = 'copy';
      }
    };
    window.addEventListener('dragover', dragOver, true);
    window.addEventListener('drop', listener, true);
    return () => {
      window.removeEventListener('dragover', dragOver, true);
      window.removeEventListener('drop', listener, true);
    };
  },
};

contextBridge.exposeInMainWorld('wordApp', api);

// Only the top-level Octave page can request these fixed actions. No paths, URLs or commands cross the bridge.
const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) contextBridge.exposeInMainWorld("octaveUpdates", {
  version: () => ipcRenderer.invoke("octave:updates", "version"),
  check: () => ipcRenderer.invoke("octave:updates", "check"),
  install: () => ipcRenderer.invoke("octave:updates", "install"),
});

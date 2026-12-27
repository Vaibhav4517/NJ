const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("counterPrinter", {
  list: () => ipcRenderer.invoke("counter:printers"),
  print: (options) => ipcRenderer.invoke("counter:print", options),
});

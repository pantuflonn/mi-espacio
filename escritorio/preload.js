// Lo único que la página de la app puede pedirle a la ventana de Miiseik: el estado de las
// actualizaciones y «Actualizar ahora» (Ajustes › Acerca de). main.js solo responde a la página de
// la app (no a otras direcciones).
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("miiseikEscritorio", {
  actualizacion: () => ipcRenderer.invoke("miiseik:actualizacion"),
  buscar: () => ipcRenderer.invoke("miiseik:buscar"),
  instalar: () => ipcRenderer.invoke("miiseik:instalar"),
  alCambiar: (fn) => {
    const h = (_e, estado) => fn(estado);
    ipcRenderer.on("miiseik:actualizacion", h);
    return () => ipcRenderer.removeListener("miiseik:actualizacion", h);
  },
});

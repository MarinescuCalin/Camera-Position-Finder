const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("optimalApp", {
  platform: process.platform
});

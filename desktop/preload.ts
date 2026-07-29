import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('answerMapDesktop', {
  startScreenContext: () =>
    ipcRenderer.invoke('answer-map:screen-start') as Promise<{ sourceId: string }>,
  async captureScreen(sourceId: string) {
    const base64 = (await ipcRenderer.invoke(
      'answer-map:screen-capture',
      sourceId,
    )) as string
    return `data:image/jpeg;base64,${base64}`
  },
  toggleAlwaysOnTop: () =>
    ipcRenderer.invoke('answer-map:always-on-top') as Promise<boolean>,
})

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.dataset.desktop = 'true'
})

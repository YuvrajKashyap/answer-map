import {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  type IpcMainInvokeEvent,
  ipcMain,
  screen,
} from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'

const SERVER_PORT = readServerPort()
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`
const ACCESS_TOKEN = randomBytes(32).toString('base64url')
const VISIBILITY_SHORTCUT = 'CommandOrControl+Alt+Shift+A'
const TEST_MODE = process.env.ANSWER_MAP_ELECTRON_TEST === 'true'
let mainWindow: BrowserWindow | null = null
let bunServer: ChildProcess | null = null
let windowCreation: Promise<void> | null = null

async function createWindow() {
  await ensureServer()
  mainWindow = new BrowserWindow({
    ...(TEST_MODE ? { x: -10_000, y: -10_000 } : {}),
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    frame: false,
    show: TEST_MODE,
    backgroundColor: '#070a10',
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault()
  })
  if (!TEST_MODE) mainWindow.once('ready-to-show', () => mainWindow?.show())
  await mainWindow.loadURL(
    `${SERVER_URL}/#answer-map-access-token=${encodeURIComponent(ACCESS_TOKEN)}`,
  )
  mainWindow.setAlwaysOnTop(true)
}

app.whenReady().then(async () => {
  ipcMain.handle('answer-map:always-on-top', (event) => {
    assertTrustedSender(event)
    const target = mainWindow
    if (target === null) return false
    const next = !target.isAlwaysOnTop()
    target.setAlwaysOnTop(next, 'floating')
    return target.isAlwaysOnTop()
  })
  ipcMain.handle('answer-map:screen-start', async (event) => {
    assertTrustedSender(event)
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    })
    const match =
      sources.find((source) => source.display_id === String(display.id)) ?? sources[0]
    if (match === undefined) throw new Error('No screen source is available')
    return { sourceId: match.id }
  })
  ipcMain.handle('answer-map:screen-capture', async (event, sourceId: unknown) => {
    assertTrustedSender(event)
    if (typeof sourceId !== 'string' || sourceId.length > 240) {
      throw new Error('Invalid screen source')
    }
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
      fetchWindowIcons: false,
    })
    const source = sources.find((item) => item.id === sourceId)
    if (source === undefined) throw new Error('Screen source is no longer available')
    return source.thumbnail.toJPEG(62).toString('base64')
  })

  globalShortcut.register(VISIBILITY_SHORTCUT, () => {
    if (mainWindow === null) return
    if (mainWindow.isVisible()) mainWindow.hide()
    else mainWindow.show()
  })
  await ensureWindow()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void ensureWindow()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  bunServer?.kill()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

async function ensureServer() {
  if (await serverReady()) return
  bunServer = spawn('bun', ['run', 'src/server.ts'], {
    cwd: join(import.meta.dirname, '..', '..'),
    env: {
      ...process.env,
      ANSWER_MAP_ACCESS_TOKEN: ACCESS_TOKEN,
      PORT: String(SERVER_PORT),
    },
    stdio: 'inherit',
    windowsHide: true,
  })

  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150))
    if (await serverReady()) return
    if (bunServer.exitCode !== null) break
  }
  throw new Error('Answer Map Bun server did not become ready')
}

function ensureWindow() {
  if (mainWindow !== null && !mainWindow.isDestroyed()) return Promise.resolve()
  if (windowCreation !== null) return windowCreation
  windowCreation = createWindow().finally(() => {
    windowCreation = null
  })
  return windowCreation
}

async function serverReady() {
  try {
    const nonce = randomBytes(24).toString('hex')
    const response = await fetch(`${SERVER_URL}/api/health?nonce=${nonce}`, {
      signal: AbortSignal.timeout(400),
    })
    if (!response.ok) return false
    const body: unknown = await response.json()
    return (
      typeof body === 'object' &&
      body !== null &&
      'status' in body &&
      body.status === 'ok' &&
      'instanceProof' in body &&
      body.instanceProof === createInstanceProof(nonce)
    )
  } catch {
    return false
  }
}

function assertTrustedSender(event: IpcMainInvokeEvent) {
  if (
    mainWindow === null ||
    mainWindow.isDestroyed() ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame === null ||
    !isTrustedUrl(event.senderFrame.url)
  ) {
    throw new Error('Rejected IPC call from an untrusted renderer')
  }
}

function isTrustedUrl(value: string) {
  try {
    return new URL(value).origin === SERVER_URL
  } catch {
    return false
  }
}

function createInstanceProof(nonce: string) {
  return createHmac('sha256', ACCESS_TOKEN).update(nonce).digest('hex')
}

function readServerPort() {
  const port = Number(process.env.ANSWER_MAP_PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) {
    throw new Error('ANSWER_MAP_PORT must be an integer between 1024 and 65535')
  }
  return port
}

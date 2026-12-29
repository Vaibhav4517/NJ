const { app, BrowserWindow, dialog, session, ipcMain } = require("electron");
const fs = require("node:fs"),
  path = require("node:path");
const dotenv = require("dotenv");
function readDeviceEnv(file) {
  if (!fs.existsSync(file)) return;
  const values = dotenv.parse(fs.readFileSync(file));
  for (const key of [
    "COUNTER_STORE_URL",
    "COUNTER_STORE_ID",
    "COUNTER_ID",
    "STORE_ACCESS_TOKEN",
    "POS_PORT",
    "ADMIN_PASSWORD",
    "ADMIN_TOTP_SECRET",
    ...Object.keys(values).filter((k) => /^ADMIN_MFA_[A-Z0-9_]+$/.test(k)),
  ]) {
    if (values[key] !== undefined) process.env[key] ??= values[key];
  }
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let runtime,
    win,
    stopping = false;
  app.on("second-instance", () => {
    win?.restore();
    win?.focus();
  });
  app
    .whenReady()
    .then(async () => {
      const directory = app.getPath("userData");
      fs.mkdirSync(directory, { recursive: true });
      readDeviceEnv(path.join(directory, ".env"));
      if (!app.isPackaged) {
        readDeviceEnv(path.join(__dirname, "../.env"));
        readDeviceEnv(path.join(__dirname, "../../../.env"));
      }
      runtime = await require("./runtime.cjs").start(directory);
      session.defaultSession.webRequest.onBeforeSendHeaders((details, done) => {
        if (new URL(details.url).origin === runtime.origin) {
          details.requestHeaders["X-POS-Session"] = runtime.token;
          if (runtime.counterId)
            details.requestHeaders["X-Counter-ID"] = runtime.counterId;
        }
        done({ requestHeaders: details.requestHeaders });
      });
      win = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 720,
        minHeight: 650,
        autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, "preload.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      for (const event of [
        "will-navigate",
        "will-redirect",
        "will-attach-webview",
      ])
        win.webContents.on(event, (e) => e.preventDefault());
      session.defaultSession.setPermissionRequestHandler(
        (_wc, _permission, reply) => reply(false),
      );
      function checkSender(e) {
        if (
          e.sender !== win.webContents ||
          e.senderFrame !== win.webContents.mainFrame ||
          new URL(e.senderFrame.url).origin !== runtime.origin
        )
          throw Error("Invalid print request");
      }
      ipcMain.handle("counter:printers", async (e) => {
        checkSender(e);
        return (await win.webContents.getPrintersAsync()).map((p) => ({
          name: p.name,
          label: p.displayName || p.name,
        }));
      });
      ipcMain.handle("counter:print", async (e, options = {}) => {
        checkSender(e);
        const printers = await win.webContents.getPrintersAsync();
        if (options.device && !printers.some((p) => p.name === options.device))
          throw Error("Selected printer unavailable");
        const sizes = {
          A4: "A4",
          Letter: "Letter",
          "80mm": { width: 80000, height: 297000 },
          "58mm": { width: 58000, height: 297000 },
        };
        const size = Object.hasOwn(sizes, options.paper)
          ? sizes[options.paper]
          : undefined;
        return new Promise((resolve, reject) =>
          win.webContents.print(
            {
              silent: false,
              printBackground: true,
              deviceName: options.device || "",
              ...(size ? { pageSize: size } : {}),
            },
            (ok, reason) =>
              ok || reason === "Print job canceled"
                ? resolve(ok)
                : reject(Error(reason)),
          ),
        );
      });
      await win.loadURL(runtime.origin);
    })
    .catch((err) => {
      dialog.showErrorBox("Could not open register", err.message);
      app.quit();
    });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (e) => {
    if (!stopping && runtime) {
      e.preventDefault();
      stopping = true;
      runtime.stop().finally(() => app.quit());
    }
  });
}

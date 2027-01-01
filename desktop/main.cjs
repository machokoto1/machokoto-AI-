const { app, BrowserWindow, shell } = require("electron");

const APP_URL = "https://machokoto1.github.io/machokoto-AI-/machokoto-chat.html";
const APP_ORIGIN = new URL(APP_URL).origin;

function openExternal(url) {
  let destination;
  try {
    destination = new URL(url);
  } catch (error) {
    console.error("Blocked invalid external URL.", error);
    return;
  }

  if (destination.origin === APP_ORIGIN) return;
  if (destination.protocol !== "https:" && destination.protocol !== "http:") return;

  void shell.openExternal(destination.href)
    .catch(error => console.error("Could not open the external link.", error));
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 360,
    minHeight: 560,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  window.webContents.session.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      let requestingOrigin;
      try {
        requestingOrigin = new URL(webContents.getURL()).origin;
      } catch (error) {
        console.error("Blocked a permission request from an invalid origin.", error);
        callback(false);
        return;
      }

      const audioOnly = permission === "media"
        && Array.isArray(details?.mediaTypes)
        && details.mediaTypes.includes("audio")
        && !details.mediaTypes.includes("video");
      callback(requestingOrigin === APP_ORIGIN && audioOnly);
    }
  );

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    let destination;
    try {
      destination = new URL(url);
    } catch (error) {
      event.preventDefault();
      console.error("Blocked invalid navigation URL.", error);
      return;
    }

    if (destination.origin === APP_ORIGIN) return;
    event.preventDefault();
    openExternal(destination.href);
  });

  void window.loadURL(APP_URL)
    .catch(error => console.error("Machokoto AI could not be loaded.", error));
}

app.whenReady()
  .then(() => {
    app.setName("Machokoto AI");
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  })
  .catch(error => {
    console.error("Machokoto AI could not start.", error);
    app.quit();
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

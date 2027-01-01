const installButton = document.getElementById("installApp");
const appHeader = document.querySelector("header");
let installPrompt = null;

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
  appHeader.classList.add("installable");
});

window.addEventListener("appinstalled", () => {
  installPrompt = null;
  installButton.hidden = true;
  appHeader.classList.remove("installable");
});

installButton.addEventListener("click", async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  installButton.disabled = true;
  try {
    await prompt.prompt();
  } catch (error) {
    console.error("Could not start the Machokoto AI install prompt.", error);
  } finally {
    installButton.hidden = true;
    installButton.disabled = false;
    appHeader.classList.remove("installable");
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js")
    .catch(error => console.error("Machokoto AI offline support could not start.", error));
}

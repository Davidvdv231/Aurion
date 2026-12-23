// Installs the service worker, and asks before a new version replaces the open page: a reader in
// the middle of a forecast decides when to reload.

import { announce } from "./announce.js";

/** Show the banner for a version that is waiting. `onAccept` runs when the reader reloads. */
function offer(worker, onAccept) {
  const banner = document.getElementById("update");
  const button = document.getElementById("update-reload");
  banner.hidden = false;
  announce("A new version of Aurion is ready. The Reload button is at the end of the page.");
  button.addEventListener("click", () => {
    button.disabled = true;
    onAccept();
    worker.postMessage({ type: "SKIP_WAITING" });
  }, { once: true });
}

function reloadOnTakeover(container, wasControlled, isAccepted) {
  let reloading = false;
  container.addEventListener("controllerchange", () => {
    // The first install also takes over the page. That is no update, so nothing reloads.
    if (reloading || (!wasControlled && !isAccepted())) return;
    reloading = true;
    window.location.reload();
  });
}

export async function startUpdates() {
  const container = navigator.serviceWorker;
  if (!container) return;
  let accepted = false;
  const accept = () => { accepted = true; };
  reloadOnTakeover(container, Boolean(container.controller), () => accepted);
  try {
    const registration = await container.register("/sw.js");
    if (registration.waiting) offer(registration.waiting, accept);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "installed" && container.controller) offer(worker, accept);
      });
    });
  } catch {
    // Without a service worker Aurion works the same, except offline.
  }
}

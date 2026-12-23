// The one polite live region. Everything that changes without moving focus is said here.

const PAUSE = 60;
let timer;

export function announce(text) {
  const region = document.getElementById("announcer");
  clearTimeout(timer);
  region.textContent = "";
  // A region that is emptied first is read again even when the text is the same.
  timer = setTimeout(() => { region.textContent = text; }, PAUSE);
}

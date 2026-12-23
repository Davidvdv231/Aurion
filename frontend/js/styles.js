// Stylesheets for the parts that not every visit needs.

/** Resolves once the stylesheet applies. Asking again for the same one costs nothing. */
export function loadStyles(path) {
  if (document.querySelector(`link[rel="stylesheet"][href="${path}"]`)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = path;
    link.addEventListener("load", resolve);
    link.addEventListener("error", () => {
      link.remove();
      reject(new Error(`${path} did not load`));
    });
    document.head.append(link);
  });
}

// Small helpers to build the page without innerHTML, so provider text can never become markup.

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

function apply(element, attributes) {
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (name === "style") {
      // The content security policy blocks style attributes, not the style object.
      for (const [property, setting] of Object.entries(value)) element.style.setProperty(property, setting);
    } else element.setAttribute(name, value === true ? "" : String(value));
  }
  return element;
}

function fill(element, children) {
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** An HTML element: h("p", { class: "note" }, "Held on ", h("b", {}, "78%")) */
export function h(tag, attributes = {}, ...children) {
  return fill(apply(document.createElement(tag), attributes), children);
}

/** An SVG element, same form as h(). */
export function s(tag, attributes = {}, ...children) {
  return fill(apply(document.createElementNS(SVG_NAMESPACE, tag), attributes), children);
}

/** Replace everything inside an element. */
export function put(element, ...children) {
  element.replaceChildren();
  return fill(element, children);
}

/** A block where text will come. */
export const ghost = (width) => h("span", { class: "ghost", style: { width } });

/**
 * The same for a sentence. One of the usual length wraps as the real one will, at every width and
 * with every font. The stylesheet draws it, so nobody reads, hears or copies it.
 */
export const ghostText = (usual) => h("span", { class: "ghost-text", "data-room": usual, "aria-hidden": "true" });

export function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

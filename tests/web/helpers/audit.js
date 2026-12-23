// Run in the page by tests/test_frontend_smoke.py. Returns a list of accessibility problems:
// names, landmarks, headings, references, contrast and target sizes.
() => {
  const MIN_TARGET = 44;
  const problems = [];
  const label = (node) => `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}.${node.getAttribute("class") ?? ""} "${node.textContent.trim().slice(0, 40)}"`;
  const isVisible = (node) => node.checkVisibility({ opacityProperty: false, visibilityProperty: true });
  const all = (selector) => [...document.querySelectorAll(selector)].filter(isVisible);
  const byIds = (value) => value.split(/\s+/).map((id) => document.getElementById(id));

  function nameOf(node) {
    const labelled = node.getAttribute("aria-labelledby");
    if (labelled) return byIds(labelled).map((other) => other?.textContent ?? "").join(" ").trim();
    return (node.getAttribute("aria-label") ?? "").trim()
      || [...(node.labels ?? [])].map((other) => other.textContent).join(" ").trim()
      || node.textContent.trim();
  }

  for (const node of all("a[href], button, input, select, summary, [role=button], [role=img], [role=combobox], nav, dialog")) {
    if (!node.closest("[aria-hidden=true]") && !nameOf(node) && !(node.matches("nav") && all("nav").length === 1)) problems.push(`no name: ${label(node)}`);
  }
  for (const node of all("svg, canvas")) {
    // Layers of one figure share the name of one of them.
    const isLayer = [...node.parentElement.children].some((other) => other !== node && other.matches("svg, canvas") && nameOf(other));
    if (!node.closest("[aria-hidden=true]") && !nameOf(node) && !isLayer && !node.closest("[role=img], [role=group], [role=slider]")) problems.push(`figure without a name: ${label(node)}`);
  }

  for (const [selector, wanted] of [["main", 1], ["header", 1], ["footer", 1], ["h1", 1], ["form[role=search]", 1], ["#announcer[aria-live=polite]", 1]]) {
    const found = document.querySelectorAll(selector).length;
    if (found !== wanted) problems.push(`${found} times ${selector}`);
  }

  const levels = all("h1, h2, h3, h4").map((node) => Number(node.tagName[1]));
  levels.forEach((level, index) => {
    if (index > 0 && level > levels[index - 1] + 1) problems.push(`heading level jumps to ${level}: ${label(all("h1, h2, h3, h4")[index])}`);
  });
  if (levels[0] !== 1) problems.push("the first heading is not the title");

  const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
  for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) problems.push(`id used twice: ${id}`);
  for (const attribute of ["aria-labelledby", "aria-describedby", "aria-controls"]) {
    for (const node of document.querySelectorAll(`[${attribute}]`)) {
      if (byIds(node.getAttribute(attribute)).includes(null)) problems.push(`${attribute} points nowhere: ${label(node)}`);
    }
  }

  // Colours come back in several notations, so a canvas reads them.
  const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  function rgba(colour) {
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = colour;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  }
  const over = (top, below) => [0, 1, 2].map((index) => top[index] * top[3] + below[index] * (1 - top[3])).concat(1);
  function backgroundOf(node) {
    const layers = [];
    for (let at = node; at; at = at.parentElement) {
      const colour = rgba(getComputedStyle(at).backgroundColor);
      layers.push(colour);
      if (colour[3] === 1) break;
    }
    return layers.reduceRight((below, top) => over(top, below), [255, 255, 255, 1]);
  }
  function opacityOf(node) {
    let opacity = 1;
    for (let at = node; at; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
    return opacity;
  }
  function luminance([r, g, b]) {
    const [x, y, z] = [r, g, b].map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  }
  function contrast(first, second) {
    const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode.parentElement;
    if (!walker.currentNode.textContent.trim() || !isVisible(node) || node.closest(".visually-hidden, .skip, :disabled, [aria-disabled=true], option")) continue;
    const style = getComputedStyle(node);
    const isSvg = node instanceof SVGElement;
    const [r, g, b, a] = rgba(isSvg ? style.fill : style.color);
    const background = backgroundOf(node);
    const shown = over([r, g, b, a * opacityOf(node)], background);
    const size = parseFloat(style.fontSize);
    const isLarge = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const ratio = contrast(shown, background);
    if (ratio < (isLarge ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}: ${label(node)}`);
  }

  // Links inside a sentence are as tall as their line; everything that stands alone is a target.
  for (const node of all("button, select, summary, a[href], label:has(input), input:not([type=radio], [type=checkbox])")) {
    if (node.matches("p a, dd a, .skip") || node.closest("[aria-hidden=true]")) continue;
    const box = (node.closest("h3")?.closest("li") ?? node).getBoundingClientRect();
    if (box.height < MIN_TARGET - 0.5 || box.width < MIN_TARGET - 0.5) problems.push(`target ${Math.round(box.width)}x${Math.round(box.height)}: ${label(node)}`);
  }
  return problems;
}

// Rebuild text lines from pdf.js text items, close to pdfplumber's extract_text():
// items whose baselines are within Y_TOL share a line; inside a line, items are sorted by x
// and joined with a space when the gap is wider than a fraction of the font size.
const Y_TOL = 3;

export function itemsToLines(items) {
  const runs = items
    .filter(it => it.str && it.str.trim() !== "")
    .map(it => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width,
                  size: Math.hypot(it.transform[2], it.transform[3]) || 8 }));
  runs.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const r of runs) {
    const line = lines.find(l => Math.abs(l.y - r.y) <= Y_TOL);
    if (line) line.runs.push(r); else lines.push({ y: r.y, runs: [r] });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map(l => {
    l.runs.sort((a, b) => a.x - b.x);
    let out = "", end = null;
    for (const r of l.runs) {
      if (end !== null && r.x - end > r.size * 0.15) out += " ";
      out += r.str;
      end = r.x + r.w;
    }
    return out.replace(/\s+/g, " ").trim();
  });
}

// opts.password for protected statements; opts.standardFontDataUrl to avoid font warnings.
// A wrong or missing password rejects with err.name === "PasswordException" (code 1 need, 2 wrong).
export async function pdfToText(pdfjs, data, opts = {}) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, ...opts }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(itemsToLines(content.items).join("\n"));
  }
  await doc.destroy();
  return pages.join("\n");
}

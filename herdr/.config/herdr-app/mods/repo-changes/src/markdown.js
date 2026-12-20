// Markdown as the pieces the file tab draws: text, pictures on this computer (TextView can't load
// those), and the headings the document links to, so a click can scroll there.

export const isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);

const PICTURE = /^ {0,3}!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+["'(].*)?\)\s*$/;
const DEFINITION = /^ {0,3}\[(?!\^)[^\]]+\]:\s*\S/;
export const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };

// A heading's anchor, as GitHub makes it.
const slug = (heading) => heading.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").trim().replace(/\s/g, "-");

// [{ text, anchor? } | { picture, alt }]. Cut only where needed: a selection can't cross pieces.
export function pieces(source) {
  // Settings at the top (a skill's, a memory's) would draw as a rule and a heading.
  const text = source.replace(/^\uFEFF/, "").replace(/^---\r?\n(?=[\w-]+:)([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/, "```yaml\n$1\n```\n");
  const lines = text.split(/\r?\n/);
  if (lines.some((line) => /^ {0,3}\[\^[^\]]+\]:/.test(line))) return [{ text }]; // footnotes work only in one piece
  const linked = new Set([...text.matchAll(/\]\(#([^)\s]+)|\]:\s*#(\S+)|href="#([^"]+)"/g)].map((m) => decode(m[1] ?? m[2] ?? m[3]).toLowerCase()));
  const out = [{ lines: [] }], definitions = [], seen = new Map();
  let fence = null;
  lines.forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark && !fence) fence = mark[1];
    else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
    else if (!fence) {
      // "# Title", or a line of its own underlined with === or ---.
      const heading = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)
        ?? (!lines[i - 1]?.trim() && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1] ?? "") ? /^ {0,3}([^\s>|*+-].*)$/.exec(line) : null);
      if (heading) {
        const name = slug(heading[1]), count = seen.get(name) ?? 0, anchor = count ? `${name}-${count}` : name;
        seen.set(name, count + 1);
        if (linked.has(anchor)) out.push({ anchor, lines: [] });
      }
      if (DEFINITION.test(line)) definitions.push(line);
      const picture = !lines[i - 1]?.trim() && !lines[i + 1]?.trim() && PICTURE.exec(line);
      const path = picture && (picture[2] ?? picture[3]);
      if (path && !/^([a-z][a-z\d+.-]*:|\/\/)/i.test(path)) return void out.push({ picture: decode(path.split(/[?#]/, 1)[0]), alt: picture[1] }, { lines: [] });
    }
    out.at(-1).lines.push(line);
  });
  // Each piece resolves its own [links][ref].
  const cut = out.length > 1 && definitions.length ? `\n\n${definitions.join("\n")}` : "";
  return out.filter((p) => p.picture || p.lines.some((line) => line.trim()))
    .map(({ lines, ...piece }) => (piece.picture ? piece : { ...piece, text: lines.join("\n") + cut }));
}

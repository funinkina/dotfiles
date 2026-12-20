// Which icon a file or a folder gets, as VS Code picks one from an icon theme: the whole name
// first, then its extensions from the longest ("d.ts" before "ts"), then the plain one.
// The icons and their table are the JetBrains IDEs' (icons/, MIT).

import { FILE, FOLDER, NAMES, EXTS, FOLDERS } from "./map.js";

const at = (icon, dark) => `mods/file-explorer/icons/${icon}_${dark ? "dark" : "light"}.svg`;
const find = (table, name) => (Object.hasOwn(table, name) ? table[name] : null);

export function fileIcon(name, dark) {
  const n = name.toLowerCase();
  let icon = find(NAMES, n);
  for (let dot = n.indexOf("."); !icon && dot !== -1; dot = n.indexOf(".", dot + 1)) icon = find(EXTS, n.slice(dot + 1));
  return at(icon ?? FILE, dark);
}

export const folderIcon = (name, dark) => at(find(FOLDERS, name.toLowerCase()) ?? FOLDER, dark);

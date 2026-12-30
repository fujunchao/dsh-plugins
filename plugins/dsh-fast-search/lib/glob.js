/**
 * 极简 glob 匹配器。
 *
 * 只在 **纯 Node 回退路径** 里使用（ripgrep 可用时由 ripgrep 自己匹配 glob）。
 * 支持：`*`（不含 `/` 的任意字符）、`**`（任意层级）、`?`（单个非 `/` 字符）、
 * `{a,b}` 并列。不含 `/` 的模式按 basename 匹配（任意层级），含 `/` 的模式按相对
 * 搜索根的路径匹配——和 ripgrep 的 `-g` 语义保持一致。
 *
 * @module dsh-fast-search/glob
 */

/**
 * 把一段字面文本转义成正则源码。
 * @param {string} text 字面文本。
 * @returns {string} 转义后的正则源码。
 */
function escapeLiteral(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 把 glob 编译成锚定的 RegExp。
 * @param {string} glob glob 模式（`/` 分隔）。
 * @returns {RegExp} 匹配整段路径/文件名的正则。
 */
export function globToRegExp(glob) {
  const text = String(glob).replace(/\\/g, "/");
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "*") {
      if (text[i + 1] === "*") {
        i += 1;
        if (text[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "{") {
      const end = text.indexOf("}", i);
      if (end === -1) {
        out += "\\{";
      } else {
        const alternatives = text
          .slice(i + 1, end)
          .split(",")
          .map((part) => escapeLiteral(part));
        out += `(?:${alternatives.join("|")})`;
        i = end;
      }
    } else {
      out += escapeLiteral(ch);
    }
  }
  return new RegExp(`^${out}$`, "u");
}

/**
 * 编译一个 glob 匹配函数。
 * @param {string} glob glob 模式。
 * @returns {(name: string, rel: string) => boolean} 命中返回 true；name 是 basename，rel 是 `/` 分隔的相对路径。
 */
export function compileGlob(glob) {
  const normalized = String(glob).replace(/\\/g, "/").replace(/^\.\//, "");
  const anchored = normalized.includes("/");
  const re = globToRegExp(normalized);
  return (name, rel) => (anchored ? re.test(rel) : re.test(name));
}

/**
 * 规整用户传入的 glob：反斜杠换成正斜杠、去掉开头的 `./`。
 * @param {string} glob 原始 glob。
 * @returns {string} 规整后的 glob。
 */
export function normalizeGlob(glob) {
  return String(glob).replace(/\\/g, "/").replace(/^\.\//, "");
}

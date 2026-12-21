import { readFileSync } from "node:fs";
import type { Marked } from "marked";

// 看板由本地服务内联提供，使用随 Codrive 安装的浏览器版本。
export const markedBrowser = readFileSync(
  new URL("./marked.umd.js", import.meta.resolve("marked")),
  "utf8",
).replaceAll(/<\/script/gi, "<\\/script");

export function createBoardMarkdown(Markdown: typeof Marked, escapeHtml: (value: string) => string) {
  const parser = new Markdown({
    breaks: true,
    renderer: {
      // 任务正文和 AI 摘要可能包含日志原文。只展示 HTML 与图片说明，不执行或加载。
      html: ({ text }) => escapeHtml(text),
      image: ({ text }) => escapeHtml(text),
      text(token) {
        return "tokens" in token && token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text);
      },
      link({ href, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (!/^https?:\/\//i.test(href)) return label;
        return '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      },
    },
  });
  return (markdown: string) => parser.parse(markdown || "", { async: false });
}

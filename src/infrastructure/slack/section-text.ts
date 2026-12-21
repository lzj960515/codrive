import { Lexer, type Token } from "marked";
import type { RichTextLink } from "@slack/types";

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** GFM 的自动链接会吞掉紧随 URL 的中文标点。显式 Markdown 链接按原地址处理。 */
export function webLink(token: Token): { link: RichTextLink; suffix: string } | null {
  const urlOnly = token.type === "codespan" && /^https?:\/\/\S+$/i.test(token.text);
  if (!urlOnly && token.type !== "link") return null;
  const raw: string = token.type === "link" ? token.href : token.text;
  const url = token.type === "link" && token.autolink && !token.raw.startsWith("<")
    ? raw.split(/[，。！？；：、（）【】「」]/, 1)[0]! : raw;
  if (!/^https?:\/\/[^<>|\s]+$/i.test(url) || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  const mr = parsed.pathname.match(/\/-\/merge_requests\/(\d+)\/?$/);
  const label = token.text && token.text !== raw ? token.text
    : mr ? `查看 MR !${mr[1]}` : parsed.host + (parsed.pathname === "/" ? "" : parsed.pathname);
  return { link: { type: "link", url, text: label }, suffix: raw.slice(url.length) };
}

/** Section 使用 Slack mrkdwn。仅显式生成网页链接，不让原文中的 @ 或尖括号触发提及。 */
export function sectionText(markdown: string): string {
  const seen = new Set<string>();
  function render(token: Token): string {
    const web = webLink(token);
    if (web) {
      const { link, suffix } = web;
      const label = escapeText(link.text ?? link.url).replaceAll("|", "｜");
      const anchor = seen.has(link.url) ? label : `<${escapeText(link.url)}|${label}>`;
      seen.add(link.url);
      return anchor + (suffix ? Lexer.lexInline(suffix).map(render).join("") : "");
    }
    if ((token.type === "strong" || token.type === "em" || token.type === "del") && token.tokens) {
      const marker = { strong: "*", em: "_", del: "~" }[token.type];
      return marker + token.tokens.map(render).join("") + marker;
    }
    if (token.type === "br") return "\n";
    return escapeText(token.raw);
  }
  const normalized = markdown.replace(/<(https?:\/\/[^\s<>|]+)\|([^\n<>\[\]|]+)>/gi, "[$2](<$1>)");
  return Lexer.lexInline(normalized).map(render).join("")
    .replace(/^[-*+]\s+/gm, "• ")
    .replace(/^#{1,6} +(.+)$/gm, "*$1*");
}

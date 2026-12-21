import { Lexer, Parser, type Token, type Tokens } from "marked";
import type { RichTextBlock, RichTextLink, RichTextText, TableBlock } from "@slack/types";

import type { SlackFormattedMessage, SlackReportBlock } from "./formatting-types.js";
import { sectionText, webLink } from "./section-text.js";

const markdownCharacterLimit = 12_000;
const messageBlockLimit = 50;
const tableRowLimit = 100;
const tableColumnLimit = 20;

interface ReportPart {
  block: SlackReportBlock;
  text: string;
}

/** 表格使用原生块，长报告按 Slack 的消息限制拆分，保留正文顺序。 */
export function buildSlackMessages(markdown: string): SlackFormattedMessage[] {
  const parts: ReportPart[] = [];
  let narrative = "";
  for (const token of Lexer.lex(markdown, { gfm: true })) {
    if (isTableToken(token)) {
      parts.push(...markdownParts(narrative));
      narrative = "";
      parts.push(...tableParts(token));
    } else {
      narrative += token.raw;
    }
  }
  parts.push(...markdownParts(narrative));
  return groupMessages(parts);
}

function isTableToken(token: Token): token is Tokens.Table {
  return token.type === "table" && "header" in token && "rows" in token;
}

function markdownParts(markdown: string): ReportPart[] {
  if (/https?:\/\//i.test(markdown) && !markdown.includes("```")) {
    const text = sectionText(markdown.trim());
    if (text.length <= 3_000) {
      return [{ block: { type: "section", text: { type: "mrkdwn", text, verbatim: true } }, text }];
    }
  }
  return splitText(markdown.trim(), markdownCharacterLimit).map((text) => ({
    block: { type: "markdown", text },
    text,
  }));
}

function tableParts(token: Tokens.Table): ReportPart[] {
  // Slack 原生表格最多二十列；保留宽表原文而不是截断数据。
  if (token.header.length > tableColumnLimit) {
    return splitText(token.raw.trim(), markdownCharacterLimit - 12).map((text) => ({
      block: { type: "markdown", text: `\`\`\`text\n${text}\n\`\`\`` },
      text,
    }));
  }

  const parser = new Parser();
  parser.textRenderer.html = () => "";
  parser.textRenderer.link = ({ href, tokens }) => cellLinkText(parser.parseInline(tokens, parser.textRenderer), href);
  parser.textRenderer.image = ({ href, text }) => cellLinkText(text, href);
  const header = token.header.map((cell) => tableCell(parser, cell, true));
  const rows = token.rows.map((row) => row.map((cell) => tableCell(parser, cell, false)));
  const parts: ReportPart[] = [];
  const bodyRowsPerTable = tableRowLimit - 1;
  for (let start = 0; start < Math.max(rows.length, 1); start += bodyRowsPerTable) {
    const body = rows.slice(start, start + bodyRowsPerTable);
    const block: TableBlock = {
      type: "table",
      rows: [header, ...body].map((row) => row.map((cell) => cell.block)),
      column_settings: token.align.map((align) => ({
        ...(align ? { align } : {}),
        is_wrapped: true,
      })),
    };
    parts.push({ block, text: [header, ...body].map((row) => row.map((cell) => cell.text).join("\t")).join("\n") });
  }
  return parts;
}

function tableCell(parser: Parser, cell: Tokens.TableCell, header: boolean) {
  const text = tableText(parser, cell.tokens).trim();
  if (!header && !cell.tokens.some((token) => webLink(token))) {
    return { text, block: { type: "raw_text" as const, text: text || " " } };
  }
  const elements: (RichTextText | RichTextLink)[] = [];
  for (const token of cell.tokens) {
    const web = webLink(token);
    if (web) {
      elements.push(web.link);
      if (web.suffix) elements.push({ type: "text", text: web.suffix });
    } else {
      const value = tableText(parser, [token]);
      if (value) elements.push({ type: "text", text: value });
    }
  }
  if (!elements.length) elements.push({ type: "text", text: " " });
  if (header) for (const element of elements) element.style = { bold: true };
  const block: RichTextBlock = { type: "rich_text", elements: [{ type: "rich_text_section", elements }] };
  return { text, block };
}

function cellLinkText(label: string, href: string): string {
  return label && label !== href ? `${label} (${href})` : href;
}

function tableText(parser: Parser, tokens: Token[]): string {
  return parser.parseInline(tokens, parser.textRenderer)
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ");
}

function groupMessages(parts: ReportPart[]): SlackFormattedMessage[] {
  const messages: SlackFormattedMessage[] = [];
  let current: ReportPart[] = [];
  let tableCount = 0;
  let markdownLength = 0;
  const finish = () => {
    if (current.length === 0) return;
    messages.push({
      blocks: current.map(({ block }) => block),
      text: current.map(({ text }) => text).join("\n\n").slice(0, 40_000),
    });
    current = [];
    tableCount = 0;
    markdownLength = 0;
  };

  for (const part of parts) {
    const isTable = part.block.type === "table";
    const textLength = part.block.type === "markdown" ? part.block.text.length : 0;
    if (
      current.length >= messageBlockLimit ||
      (isTable && tableCount > 0) ||
      markdownLength + textLength > markdownCharacterLimit
    ) finish();
    current.push(part);
    if (isTable) tableCount++;
    markdownLength += textLength;
  }
  finish();
  return messages;
}

function splitText(text: string, limit: number): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + limit, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end - 1);
      if (newline >= start + limit / 2) end = newline + 1;
      const lastCodeUnit = text.charCodeAt(end - 1);
      if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) end--;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

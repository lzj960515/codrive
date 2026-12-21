import type { ActionsBlock, HeaderBlock, MarkdownBlock, SectionBlock, TableBlock } from "@slack/types";

export type SlackReportBlock = MarkdownBlock | TableBlock | SectionBlock | HeaderBlock | ActionsBlock;

export interface SlackFormattedMessage {
  text: string;
  blocks: SlackReportBlock[];
}

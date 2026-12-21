import type { CodexAgentMessage } from "./codex-gateway.js";

/** 同一回合可能重写最终答复，保留最后一条非空正文及其完整段落。 */
export function finalAnswerText(messages: readonly CodexAgentMessage[]): string {
  const finalMessages = messages.filter((message) => message.phase === "final_answer" && message.text.trim());
  if (finalMessages.length) return finalMessages.at(-1)!.text;
  const unclassifiedMessages = messages.filter((message) => message.phase == null && message.text.trim());
  return unclassifiedMessages.at(-1)?.text ?? "";
}

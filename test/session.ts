import type { Message, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export function makeUserMessage(text: string): UserMessage {
	return {
		role: "user",
		content: [{ type: "text", text }],
		timestamp: Date.now(),
	};
}

export interface ToolResultInput {
	toolCallId?: string;
	toolName: string;
	text?: string;
	details?: unknown;
	isError?: boolean;
}

export function makeToolResult(input: ToolResultInput): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: input.toolCallId ?? `call-${input.toolName}-${Date.now()}`,
		toolName: input.toolName,
		content: input.text ? [{ type: "text", text: input.text }] : [],
		details: input.details,
		isError: input.isError ?? false,
		timestamp: Date.now(),
	} as unknown as ToolResultMessage;
}

export function makeMessageEntry(message: Message): SessionEntry {
	return { type: "message", message } as unknown as SessionEntry;
}

/** A `custom` session entry, as `pi.appendEntry(customType, data)` persists it (never sent to the LLM). */
export function makeCustomEntry(customType: string, data: unknown): SessionEntry {
	return { type: "custom", customType, data } as unknown as SessionEntry;
}

/** A root→leaf branch of message entries, chained by `id`/`parentId` like a real
 *  session path, so Pi's path-walking builders (`buildSessionContext`) traverse it. */
export function buildSessionEntries(messages: Message[]): SessionEntry[] {
	return messages.map(
		(message, i) =>
			({
				type: "message",
				id: `entry-${i}`,
				parentId: i === 0 ? null : `entry-${i - 1}`,
				message,
			}) as unknown as SessionEntry,
	);
}

export function makeTodoToolResult(details: unknown, text = "ok"): ToolResultMessage {
	return makeToolResult({ toolName: "todo", text, details });
}

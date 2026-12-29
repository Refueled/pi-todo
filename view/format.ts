import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { formatStatusLabel } from "../state/i18n-bridge.ts";
import { selectTaskSubjectById } from "../state/selectors.ts";
import type { TaskState } from "../state/state.ts";
import { type BranchProgress, buildTaskTree, hasTaskHierarchy, type TaskTreeNode } from "../state/tree.ts";
import { sanitizeTerminalText } from "../tool/sanitize.ts";
import type { Task, TaskAction, TaskDetails, TaskMutationParams, TaskStatus } from "../tool/types.ts";

// Re-export so legacy import paths (todo.ts, tests) continue to resolve;
// the canonical definitions live in state/i18n-bridge.ts and state/tree.ts.
export { type BranchProgress, buildTaskTree, formatStatusLabel, hasTaskHierarchy, type TaskTreeNode };

// ---------------------------------------------------------------------------
// Status presentation tables — the single source of truth for glyph/color.
// ---------------------------------------------------------------------------

export const STATUS_GLYPH: Record<TaskStatus, string> = {
	pending: "○",
	in_progress: "◐",
	completed: "●",
	deleted: "⊘",
};

/**
 * Color palette for the renderResult status echo. `deleted` uses `muted` so a
 * successful delete is visually distinct from the error branch (which uses
 * `error` + `✗`).
 */
export const STATUS_COLOR: Record<TaskStatus, "dim" | "warning" | "success" | "muted"> = {
	pending: "dim",
	in_progress: "warning",
	completed: "success",
	deleted: "muted",
};

/**
 * Per-action prefix glyph for renderCall. `+` create, `→` update, `×` delete,
 * `›` get, `☰` list, `∅` clear.
 */
export const ACTION_GLYPH: Record<TaskAction, string> = {
	create: "+",
	update: "→",
	delete: "×",
	get: "›",
	list: "☰",
	clear: "∅",
};

/**
 * Glyph for the persistent overlay's per-task row. Differs from `STATUS_GLYPH`
 * for `completed` (`✓` vs `●`) and `deleted` (`✗` vs `⊘`) because the
 * overlay caller never renders a `deleted` row but uses `✗` in its
 * error-toned palette.
 */
export function overlayStatusGlyph(status: TaskStatus, theme: Theme): string {
	switch (status) {
		case "pending":
			return theme.fg("dim", "○");
		case "in_progress":
			return theme.fg("warning", "◐");
		case "completed":
			return theme.fg("success", "✓");
		case "deleted":
			return theme.fg("error", "✗");
	}
}

export interface OverlayTaskLineOptions {
	depth?: number;
	status?: TaskStatus;
	progress?: BranchProgress;
	isOrphanParentId?: number;
}

/**
 * Format a single task row for the persistent overlay. The subject color
 * reflects task state while IDs and supporting metadata stay visually quiet.
 */
export function formatOverlayTaskLine(
	t: Task,
	theme: Theme,
	showId: boolean,
	options?: OverlayTaskLineOptions,
): string {
	const status = options?.status ?? t.status;
	const depth = Math.max(0, options?.depth ?? 0);
	const indent = depth > 0 ? "  ".repeat(depth) : "";
	const glyph = overlayStatusGlyph(status, theme);
	const subjectColor =
		status === "in_progress" ? "accent" : status === "completed" || status === "deleted" ? "muted" : "text";
	let subject = theme.fg(subjectColor, sanitizeTerminalText(t.subject));
	if (status === "completed" || status === "deleted") {
		subject = theme.strikethrough(subject);
	}
	let line = `${indent}${glyph}`;
	if (showId) line += ` ${theme.fg("dim", `#${t.id}`)}`;
	line += ` ${subject}`;
	if (options?.progress) {
		line += ` ${theme.fg("dim", `[${options.progress.completed}/${options.progress.total}]`)}`;
	}
	if (status === "in_progress" && t.activeForm) {
		line += ` ${theme.fg("muted", `(${sanitizeTerminalText(t.activeForm)})`)}`;
	}
	if (options?.isOrphanParentId !== undefined) {
		line += ` ${theme.fg("muted", `↑#${options.isOrphanParentId}`)}`;
	}
	if (t.blockedBy && t.blockedBy.length > 0) {
		line += ` ${theme.fg("muted", `⛓ ${t.blockedBy.map((id) => `#${id}`).join(",")}`)}`;
	}
	return line;
}

export interface CommandTaskLineOptions {
	depth?: number;
	status?: TaskStatus;
	progress?: BranchProgress;
	parentId?: number;
}

/**
 * Format a single task line for the `/todos` slash command (no glyph color,
 * indented bullet prefix).
 */
export function formatCommandTaskLine(t: Task, glyph: string, options?: CommandTaskLineOptions): string {
	const status = options?.status ?? t.status;
	const depth = Math.max(0, options?.depth ?? 0);
	const indent = depth > 0 ? "  ".repeat(depth) : "";
	const progress = options?.progress ? ` [${options.progress.completed}/${options.progress.total}]` : "";
	const parent = options?.parentId !== undefined ? ` (parent #${options.parentId})` : "";
	const form = status === "in_progress" && t.activeForm ? ` (${sanitizeTerminalText(t.activeForm)})` : "";
	const block = t.blockedBy?.length ? `    ⛓ ${t.blockedBy.map((id) => `#${id}`).join(",")}` : "";
	return `  ${indent}${glyph} #${t.id} ${sanitizeTerminalText(t.subject)}${progress}${parent}${form}${block}`;
}

// ---------------------------------------------------------------------------
// Tool render hooks — wrapped so `todo.ts` becomes a thin call-site.
// ---------------------------------------------------------------------------

function formatBatchCount(count: number): string {
	return count === 1 ? "1 task" : `${count} tasks`;
}

function countMarkdownTasks(markdown: string): number {
	let count = 0;
	for (const line of markdown.split(/\r?\n/)) {
		if (/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\S/.test(line)) count++;
	}
	return count;
}

/**
 * `renderCall` body. Receives the call's args, the theme, and the live
 * `TaskState` (resolved by the caller via `getRenderState()`). The args may
 * still be streaming or may fail validation, so `action` can be absent.
 */
export function renderTodoCall(
	args: TaskMutationParams & { action?: TaskAction },
	theme: Theme,
	state: TaskState,
): Text {
	let text = theme.fg("toolTitle", theme.bold("todo "));
	if (args.action) text += theme.fg("muted", ACTION_GLYPH[args.action] ?? args.action);

	if (args.action === "create" && args.subject) {
		text += ` ${theme.fg("dim", sanitizeTerminalText(args.subject))}`;
	} else if (args.action === "create" && Array.isArray(args.tasks)) {
		text += ` ${theme.fg("dim", formatBatchCount(args.tasks.length))}`;
	} else if (args.action === "create" && typeof args.markdown === "string") {
		const count = countMarkdownTasks(args.markdown);
		if (count > 0) text += ` ${theme.fg("dim", formatBatchCount(count))}`;
	} else if (args.action === "update" && Array.isArray(args.updates)) {
		text += ` ${theme.fg("dim", formatBatchCount(args.updates.length))}`;
	} else if (
		(args.action === "update" || args.action === "get" || args.action === "delete") &&
		args.id !== undefined
	) {
		const subject = selectTaskSubjectById(state, args.id);
		text += ` ${theme.fg("accent", subject ? sanitizeTerminalText(subject) : `#${args.id}`)}`;
	} else if (args.action === "list" && args.status) {
		text += ` ${theme.fg("muted", formatStatusLabel(args.status))}`;
	}
	return new Text(text, 0, 0);
}

/**
 * `renderResult` body. A failed call renders `✗` with its reason; a successful
 * `create`/`update`/`delete` echoes the task's status; anything else is `✓`.
 */
export function renderTodoResult(result: ToolResultView, theme: Theme, isError = false): Text {
	const failure = failureReason(result, isError);
	if (failure !== undefined) return new Text(theme.fg("error", failure ? `✗ ${failure}` : "✗"), 0, 0);

	const status = echoedStatus(result.details as TaskDetails | undefined);
	if (status) {
		return new Text(theme.fg(STATUS_COLOR[status], `${STATUS_GLYPH[status]} ${formatStatusLabel(status)}`), 0, 0);
	}
	return new Text(theme.fg("success", "✓"), 0, 0);
}

type ToolResultView = { content?: Array<{ type: string; text?: string }>; details?: unknown };

/**
 * First line of the failure message, or `undefined` when the call succeeded.
 * The reducer reports through `details.error`; Pi rejects a call before execute
 * with `isError` and the message as text content.
 */
function failureReason(result: ToolResultView, isError: boolean): string | undefined {
	const reducerError = (result.details as TaskDetails | undefined)?.error;
	if (!isError && !reducerError) return undefined;
	const message = reducerError ?? result.content?.find((c) => c.type === "text")?.text ?? "";
	return sanitizeTerminalText(message.split("\n")[0]);
}

/**
 * Status the result card echoes: the task the single-task call created,
 * updated or deleted. Batch operations (`tasks[]`, `markdown`, `updates[]`)
 * return `undefined` so the card shows `✓` rather than a misleading single status.
 */
function echoedStatus(details: TaskDetails | undefined): TaskStatus | undefined {
	if (!details) return undefined;
	const params = details.params as TaskMutationParams;
	switch (details.action) {
		case "create":
			if (params.markdown !== undefined || Array.isArray(params.tasks)) return undefined;
			return details.tasks.at(-1)?.status;
		case "update":
			if (Array.isArray(params.updates)) return undefined;
			return params.status ?? details.tasks.find((t) => t.id === params.id)?.status;
		case "delete":
			return details.tasks.find((t) => t.id === params.id)?.status;
		case "list":
		case "get":
		case "clear":
			return undefined;
	}
}

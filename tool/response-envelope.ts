import type { TaskState } from "../state/state.ts";
import type { Op } from "../state/state-reducer.ts";
import { deriveBlocks } from "../state/task-graph.ts";
import { buildTaskTree, type TaskTreeNode } from "../state/tree.ts";
import { sanitizeTerminalText } from "./sanitize.ts";
import type { Task, TaskAction, TaskDetails, TaskMutationParams } from "./types.ts";

function formatListParentTag(parentId: number, allById: ReadonlyMap<number, Task>): string {
	const parent = allById.get(parentId);
	if (!parent) return ` (parent #${parentId}, missing)`;
	if (parent.status === "deleted") return ` (parent #${parentId}, deleted)`;
	return ` (parent #${parentId})`;
}

/**
 * Format a single task as a `[status] #id subject [(activeForm)] [⛓ #dep,…]`
 * line (with indentation, branch progress, and parent link when hierarchical).
 */
function formatListLine(node: TaskTreeNode, displayDepth: number, allById: ReadonlyMap<number, Task>): string {
	const t = node.task;
	const indent = displayDepth > 0 ? "  ".repeat(displayDepth) : "";
	const progress = node.progress ? ` [${node.progress.completed}/${node.progress.total}]` : "";
	const parent = node.parentId !== undefined ? formatListParentTag(node.parentId, allById) : "";
	const block = t.blockedBy?.length ? ` ⛓ ${t.blockedBy.map((id) => `#${id}`).join(",")}` : "";
	const form =
		node.effectiveStatus === "in_progress" && t.activeForm ? ` (${sanitizeTerminalText(t.activeForm)})` : "";
	return `${indent}[${node.effectiveStatus}] #${t.id} ${sanitizeTerminalText(t.subject)}${progress}${parent}${form}${block}`;
}

/**
 * Multi-line presentation for the `get` action. Order of rows is pinned by
 * pre-refactor `todo.ts:354-376` — description, activeForm, blockedBy, blocks,
 * owner — so flat envelope-level snapshot tests stay byte-equivalent.
 * When hierarchy is present, `parent:` and `children:` rows appear right after
 * the header and the header uses derived status + branch progress.
 */
function formatGetLines(task: Task, state: TaskState): string {
	const blocks = deriveBlocks(state.tasks).get(task.id) ?? [];
	const node =
		task.status === "deleted"
			? undefined
			: buildTaskTree(state.tasks.filter((t) => t.status !== "deleted")).find((n) => n.task.id === task.id);
	const effectiveStatus = node?.effectiveStatus ?? task.status;
	const progress = node?.progress ? ` [${node.progress.completed}/${node.progress.total}]` : "";
	const lines = [`#${task.id} [${effectiveStatus}] ${sanitizeTerminalText(task.subject)}${progress}`];

	const parentId = task.parentId;
	if (parentId !== undefined) {
		const parent = state.tasks.find((t) => t.id === parentId);
		if (!parent) {
			lines.push(`  parent: #${parentId} (missing)`);
		} else if (parent.status === "deleted") {
			lines.push(`  parent: #${parentId} (deleted)`);
		} else {
			lines.push(`  parent: #${parentId} ${sanitizeTerminalText(parent.subject)}`);
		}
	}
	if (node && node.childIds.length > 0) {
		lines.push(`  children: ${node.childIds.map((id) => `#${id}`).join(", ")}`);
	}

	if (task.description) lines.push(`  description: ${sanitizeTerminalText(task.description)}`);
	if (task.activeForm) lines.push(`  activeForm: ${sanitizeTerminalText(task.activeForm)}`);
	if (task.blockedBy?.length) {
		lines.push(`  blockedBy: ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
	}
	if (blocks.length) {
		lines.push(`  blocks: ${blocks.map((id) => `#${id}`).join(", ")}`);
	}
	if (task.owner) lines.push(`  owner: ${sanitizeTerminalText(task.owner)}`);
	return lines.join("\n");
}

/**
 * Pure formatter: `(op, state) → string`. Closed switch on `op.kind` —
 * adding a new `Op` variant fails to compile here until a branch is added.
 * The strings on each branch are byte-equivalent to pre-refactor `todo.ts`
 * reducer output for flat task lists.
 */
export function formatContent(op: Op, state: TaskState): string {
	switch (op.kind) {
		case "create": {
			// Defensive — each `op.taskIds` entry resolves on the success path.
			return op.taskIds
				.map((id) => {
					const created = state.tasks.find((x) => x.id === id);
					if (!created) return `Created #${id}`;
					return `Created #${created.id}: ${sanitizeTerminalText(created.subject)} (${created.status})`;
				})
				.join("\n");
		}
		case "update": {
			if (!op.changed) {
				return `No change: #${op.id} already matches the requested values (status: ${op.toStatus})`;
			}
			const transition = op.fromStatus !== op.toStatus ? ` (${op.fromStatus} → ${op.toStatus})` : "";
			return `Updated #${op.id}${transition}`;
		}
		case "delete":
			return `Deleted #${op.id}: ${sanitizeTerminalText(op.subject)}`;
		case "clear":
			return `Cleared ${op.count} tasks`;
		case "list": {
			const baseView = op.includeDeleted ? state.tasks : state.tasks.filter((t) => t.status !== "deleted");
			const treeNodes = buildTaskTree(baseView);
			const filtered = op.statusFilter ? treeNodes.filter((n) => n.effectiveStatus === op.statusFilter) : treeNodes;
			if (filtered.length === 0) return "No tasks";

			const allById = new Map(state.tasks.map((t) => [t.id, t]));
			const visibleIds = new Set(filtered.map((n) => n.task.id));
			return filtered
				.map((node) => {
					const displayDepth = node.ancestorIds.filter((aid) => visibleIds.has(aid)).length;
					return formatListLine(node, displayDepth, allById);
				})
				.join("\n");
		}
		case "get":
			return formatGetLines(op.task, state);
		case "error":
			return `Error: ${op.message}`;
	}
}

/**
 * Build the LLM-facing tool envelope after the store has committed the
 * reducer's new state. `details` is the persistence + replay snapshot —
 * `state/replay.ts` consumes this exact shape on session lifecycle events.
 *
 * Mirrors `packages/rpiv-ask-user-question/tool/response-envelope.ts:13-47`.
 */
export function buildToolResult(
	action: TaskAction,
	params: TaskMutationParams,
	state: TaskState,
	op: Op,
): { content: Array<{ type: "text"; text: string }>; details: TaskDetails } {
	const text = formatContent(op, state);
	const details: TaskDetails = {
		action,
		params: params as Record<string, unknown>,
		tasks: state.tasks,
		nextId: state.nextId,
		...(op.kind === "error" ? { error: op.message } : {}),
	};
	return { content: [{ type: "text", text }], details };
}

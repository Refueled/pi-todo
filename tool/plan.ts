import type { TaskState } from "../state/state.ts";
import { applyTaskMutation, changesState, type Op } from "../state/state-reducer.ts";
import { reconcileParents } from "../state/task-graph.ts";
import { buildToolResult, formatContent } from "./response-envelope.ts";
import type { Task, TodoParams } from "./types.ts";

/** Stage each edit against immutable snapshots. The caller publishes only the final snapshot. */
export function runPlan(initial: TaskState, params: TodoParams) {
	const { action, markdown, updates, parentId } = params;
	let state = initial;
	function finish(op: Op, text?: string) {
		const result = buildToolResult(action, params, state, op);
		if (text !== undefined) result.content[0].text = text;
		return { state, result, changed: changesState(op) };
	}
	function fail(message: string) {
		state = initial;
		return finish({ kind: "error", message });
	}
	if (parentId !== undefined && action !== "create") return fail("parentId is for create only");
	if (markdown !== undefined) {
		if (action !== "create" || Object.keys(params).some((k) => !["action", "markdown", "parentId"].includes(k)))
			return fail("Use create with markdown and optional parentId only");
		const stack: { indent: number; id: number }[] = [];
		if (parentId !== undefined && !initial.tasks.some((t) => t.id === parentId && t.status !== "deleted"))
			return fail(`parentId: #${parentId} not found or deleted`);
		const created: Task[] = [];
		for (const [i, line] of markdown.split(/\r?\n/).entries()) {
			if (!line.trim()) continue;
			const problem = (reason: string) => fail(`Markdown line ${i + 1}: ${reason}`);
			const match = /^([ \t]*)(?:[-+*]|\d+[.)])[ \t]+(.*)$/.exec(line);
			if (!match) return problem("expected a list item, e.g. - [ ] Verify results");
			const indent = match[1].replaceAll("\t", "    ").length;
			const label = match[2].trim();
			const box = /^\[([ xX~])\](?:\s+|$)/.exec(label);
			if (!box && /^\[.?\](?:\s|$)/.test(label)) return problem("use [ ], [~] or [x]");
			const subject = label.slice(box?.[0].length ?? 0).trim();
			if (!subject) return problem("missing task subject");
			if (stack.length && indent < stack.at(-1)!.indent) {
				while (stack.length && indent < stack.at(-1)!.indent) stack.pop();
				if (stack.at(-1)?.indent !== indent) return problem("dedent must match a previous list level");
			}
			if (stack.at(-1)?.indent === indent) stack.pop();
			const status = box?.[1] === "~" ? "in_progress" : box?.[1].toLowerCase() === "x" ? "completed" : "pending";
			const id = initial.nextId + created.length;
			const parent = stack.at(-1)?.id ?? parentId;
			created.push({ id, subject, status, ...(parent !== undefined && { parentId: parent }) });
			stack.push({ indent, id });
		}
		if (!created.length) return fail("Markdown must contain at least one task");
		// All parent links point backwards. Roll up once, not after each line.
		state = { tasks: reconcileParents([...initial.tasks, ...created]), nextId: initial.nextId + created.length };
		return finish({ kind: "create", taskIds: created.map((t) => t.id) });
	}
	if (updates !== undefined) {
		if (action !== "update" || !updates.length || Object.keys(params).some((k) => !["action", "updates"].includes(k)))
			return fail("Use update with nonempty updates[] only");
		const messages: string[] = [];
		let last: Op | undefined;
		const ids = new Set<number>();
		for (const edit of updates) {
			if (ids.has(edit.id)) return fail(`Duplicate update for #${edit.id}`);
			ids.add(edit.id);
			const step = applyTaskMutation(state, "update", edit);
			if (step.op.kind === "error") return fail(step.op.message);
			state = step.state;
			messages.push(formatContent(step.op, state));
			if (!last || changesState(step.op)) last = step.op;
		}
		return finish(last!, messages.join("\n"));
	}
	const step = applyTaskMutation(state, action, params);
	state = step.state;
	return finish(step.op);
}

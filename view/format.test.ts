import type { Theme } from "@earendil-works/pi-coding-agent";
import { makeTheme } from "../test/theme.ts";
import { describe, expect, it } from "vitest";
import type { Task } from "../tool/types.ts";
import {
	buildTaskTree,
	formatCommandTaskLine,
	formatOverlayTaskLine,
	hasTaskHierarchy,
	renderTodoCall,
	renderTodoResult,
} from "./format.ts";

const recordingTheme = makeTheme({
	fg: (color, text) => `<${color}>${text}</${color}>`,
	strikethrough: (text) => `<strike>${text}</strike>`,
}) as unknown as Theme;

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: 1,
		subject: "quiet task",
		status: "pending",
		...overrides,
	};
}

describe("formatOverlayTaskLine — semantic color hierarchy", () => {
	it("keeps pending subjects primary while rendering IDs quietly", () => {
		expect(formatOverlayTaskLine(task(), recordingTheme, true)).toBe(
			"<dim>○</dim> <dim>#1</dim> <text>quiet task</text>",
		);
	});

	it("emphasizes the current task while muting its supporting metadata", () => {
		expect(
			formatOverlayTaskLine(
				task({ status: "in_progress", activeForm: "Working", blockedBy: [2, 3] }),
				recordingTheme,
				true,
			),
		).toBe(
			"<warning>◐</warning> <dim>#1</dim> <accent>quiet task</accent> <muted>(Working)</muted> <muted>⛓ #2,#3</muted>",
		);
	});

	it("mutes and strikes completed subjects", () => {
		expect(formatOverlayTaskLine(task({ status: "completed" }), recordingTheme, false)).toBe(
			"<success>✓</success> <strike><muted>quiet task</muted></strike>",
		);
	});
});

describe("formatOverlayTaskLine — terminal control characters", () => {
	it("strips escape sequences from subject and activeForm before theming", () => {
		expect(
			formatOverlayTaskLine(
				task({ status: "in_progress", subject: "quiet\u001b[2Jtask", activeForm: "Work\u009bcing" }),
				recordingTheme,
				false,
			),
		).toBe("<warning>◐</warning> <accent>quiettask</accent> <muted>(Working)</muted>");
	});
});

function htask(overrides: Partial<Task> & { id: number; subject: string }): Task {
	return {
		status: "pending",
		...overrides,
	};
}

describe("buildTaskTree — hierarchy, derived status, and edge cases", () => {
	it("preserves flat order and reports hasTaskHierarchy=false when no task has parentId", () => {
		const tasks = [htask({ id: 1, subject: "a" }), htask({ id: 2, subject: "b", status: "completed" })];
		expect(hasTaskHierarchy(tasks)).toBe(false);
		const nodes = buildTaskTree(tasks);
		expect(nodes.map((n) => n.task.id)).toEqual([1, 2]);
		expect(nodes.every((n) => n.depth === 0 && n.isLeaf && !n.isOrphan && n.progress === undefined)).toBe(true);
		expect(nodes.map((n) => n.effectiveStatus)).toEqual(["pending", "completed"]);
	});

	it("orders tasks depth-first preserving sibling order and computes recursive leaf progress", () => {
		const tasks = [
			htask({ id: 1, subject: "root" }),
			htask({ id: 2, subject: "other root" }),
			htask({ id: 3, subject: "branch A", parentId: 1 }),
			htask({ id: 4, subject: "leaf B", parentId: 1, status: "completed" }),
			htask({ id: 5, subject: "A1", parentId: 3, status: "completed" }),
			htask({ id: 6, subject: "A2", parentId: 3, status: "pending" }),
		];
		expect(hasTaskHierarchy(tasks)).toBe(true);
		const nodes = buildTaskTree(tasks);
		expect(nodes.map((n) => [n.task.id, n.depth, n.effectiveStatus, n.progress])).toEqual([
			[1, 0, "in_progress", { completed: 2, total: 3 }],
			[3, 1, "in_progress", { completed: 1, total: 2 }],
			[5, 2, "completed", undefined],
			[6, 2, "pending", undefined],
			[4, 1, "completed", undefined],
			[2, 0, "pending", undefined],
		]);
		expect(nodes[2]?.ancestorIds).toEqual([1, 3]);
		expect(nodes[0]?.isLeaf).toBe(false);
		expect(nodes[2]?.isLeaf).toBe(true);
	});

	it("derives branch status strictly from non-deleted children", () => {
		const allPending = buildTaskTree([
			htask({ id: 1, subject: "p", status: "in_progress" }),
			htask({ id: 2, subject: "c1", parentId: 1, status: "pending" }),
			htask({ id: 3, subject: "c2", parentId: 1, status: "pending" }),
		]);
		expect(allPending[0]?.effectiveStatus).toBe("pending");
		expect(allPending[0]?.progress).toEqual({ completed: 0, total: 2 });

		const allDone = buildTaskTree([
			htask({ id: 1, subject: "p", status: "pending" }),
			htask({ id: 2, subject: "c1", parentId: 1, status: "completed" }),
			htask({ id: 3, subject: "c2", parentId: 1, status: "completed" }),
			htask({ id: 4, subject: "c3", parentId: 1, status: "deleted" }),
		]);
		expect(allDone[0]?.effectiveStatus).toBe("completed");
		expect(allDone[0]?.progress).toEqual({ completed: 2, total: 2 });

		const allChildrenDeleted = buildTaskTree([
			htask({ id: 1, subject: "p", status: "pending" }),
			htask({ id: 2, subject: "c1", parentId: 1, status: "deleted" }),
		]);
		expect(allChildrenDeleted[0]?.effectiveStatus).toBe("pending");
		expect(allChildrenDeleted[0]?.progress).toBeUndefined();
		expect(allChildrenDeleted[0]?.isLeaf).toBe(true);
	});

	it("promotes orphans and breaks cycles deterministically without dropping tasks", () => {
		const orphan = buildTaskTree([htask({ id: 10, subject: "stray", parentId: 99 })]);
		expect(orphan).toHaveLength(1);
		expect(orphan[0]).toMatchObject({ depth: 0, isOrphan: true, parentId: 99 });

		const selfParent = buildTaskTree([htask({ id: 5, subject: "self", parentId: 5 })]);
		expect(selfParent).toHaveLength(1);
		expect(selfParent[0]).toMatchObject({ depth: 0, isOrphan: true, parentId: 5 });

		const cycle = buildTaskTree([
			htask({ id: 1, subject: "a", parentId: 2, status: "pending" }),
			htask({ id: 2, subject: "b", parentId: 1, status: "in_progress" }),
		]);
		expect(cycle.map((n) => n.task.id)).toEqual([1, 2]);
		expect(cycle[0]?.depth).toBe(0);
		expect(cycle[1]?.depth).toBe(1);
	});
});

describe("formatOverlayTaskLine & formatCommandTaskLine — hierarchical options", () => {
	it("indents rows, renders derived status/progress, and flags orphan parent links", () => {
		expect(
			formatOverlayTaskLine(task({ id: 1, subject: "epic", status: "pending" }), recordingTheme, false, {
				depth: 0,
				status: "in_progress",
				progress: { completed: 1, total: 2 },
			}),
		).toBe("<warning>◐</warning> <accent>epic</accent> <dim>[1/2]</dim>");

		expect(
			formatOverlayTaskLine(task({ id: 2, subject: "leaf", status: "pending" }), recordingTheme, true, {
				depth: 2,
				isOrphanParentId: 9,
			}),
		).toBe("    <dim>○</dim> <dim>#2</dim> <text>leaf</text> <muted>↑#9</muted>");

		expect(
			formatCommandTaskLine(task({ id: 3, subject: "child", status: "pending" }), "◐", {
				depth: 1,
				status: "in_progress",
				progress: { completed: 1, total: 3 },
				parentId: 1,
			}),
		).toBe("    ◐ #3 child [1/3] (parent #1)");
	});
});

describe("renderTodoCall & renderTodoResult — batch markdown/tasks/updates", () => {
	const emptyState = { tasks: [], nextId: 1 };

	it("shows task count on renderTodoCall for markdown create and updates", () => {
		expect(
			renderTodoCall(
				{
					action: "create",
					markdown: "- Epic\n  - [~] Measure\n  - [x] Verify\n\n* Follow-up",
				},
				recordingTheme,
				emptyState,
			).render(200)[0],
		).toContain("4 tasks");

		expect(
			renderTodoCall({ action: "create", markdown: "- [ ] Single" }, recordingTheme, emptyState).render(200)[0],
		).toContain("1 task");

		expect(
			renderTodoCall(
				{
					action: "update",
					updates: [
						{ id: 1, status: "completed" },
						{ id: 2, status: "in_progress" },
					],
				},
				recordingTheme,
				emptyState,
			).render(200)[0],
		).toContain("2 tasks");

		expect(
			renderTodoCall(
				{ action: "update", updates: [{ id: 1, status: "completed" }] },
				recordingTheme,
				emptyState,
			).render(200)[0],
		).toContain("1 task");
	});

	it("renders ✓ instead of a misleading single status for batch create/markdown/updates results", () => {
		const createdTasks = [
			task({ id: 1, subject: "a", status: "pending" }),
			task({ id: 2, subject: "b", status: "pending" }),
		];

		expect(
			renderTodoResult(
				{ details: { action: "create", params: { markdown: "- a\n- b" }, tasks: createdTasks, nextId: 3 } },
				recordingTheme,
			)
				.render(200)[0]
				.trimEnd(),
		).toBe("<success>✓</success>");

		expect(
			renderTodoResult(
				{
					details: {
						action: "create",
						params: { tasks: [{ subject: "a" }, { subject: "b" }] },
						tasks: createdTasks,
						nextId: 3,
					},
				},
				recordingTheme,
			)
				.render(200)[0]
				.trimEnd(),
		).toBe("<success>✓</success>");

		expect(
			renderTodoResult(
				{
					details: {
						action: "update",
						params: {
							updates: [
								{ id: 1, status: "completed" },
								{ id: 2, status: "in_progress" },
							],
						},
						tasks: createdTasks,
						nextId: 3,
					},
				},
				recordingTheme,
			)
				.render(200)[0]
				.trimEnd(),
		).toBe("<success>✓</success>");

		expect(
			renderTodoResult(
				{
					details: {
						action: "create",
						params: { subject: "single" },
						tasks: [task({ status: "in_progress" })],
						nextId: 2,
					},
				},
				recordingTheme,
			)
				.render(200)[0]
				.trimEnd(),
		).toBe("<warning>◐ in progress</warning>");
	});
});

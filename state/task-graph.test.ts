import { describe, expect, it } from "vitest";
import type { Task } from "../tool/types.ts";
import {
	deriveBlocks,
	deriveChildren,
	deriveParentStatus,
	detectCycle,
	getActiveChildIds,
	getTaskParentId,
	hasActiveChildren,
	reconcileAncestors,
	reconcileParents,
} from "./task-graph.ts";

const task = (overrides: Partial<Task> & { id: number; subject: string; parentId?: number }): Task =>
	({
		status: "pending",
		...overrides,
	}) as Task;

describe("detectCycle", () => {
	it("detects direct cycle", () => {
		const tasks = [task({ id: 1, subject: "a" }), task({ id: 2, subject: "b", blockedBy: [1] })];
		expect(detectCycle(tasks, 1, [2])).toBe(true);
	});

	it("returns false for acyclic graph", () => {
		const tasks = [task({ id: 1, subject: "a" }), task({ id: 2, subject: "b", blockedBy: [1] })];
		expect(detectCycle(tasks, 2, [1])).toBe(false);
	});
});

describe("deriveBlocks", () => {
	it("returns an empty map when no task has blockedBy", () => {
		const tasks: Task[] = [
			{ id: 1, subject: "a", status: "pending" },
			{ id: 2, subject: "b", status: "pending" },
		];
		expect(deriveBlocks(tasks).size).toBe(0);
	});

	it("inverts blockedBy into a blocks map", () => {
		const tasks: Task[] = [
			{ id: 1, subject: "root", status: "pending" },
			{ id: 2, subject: "dep", status: "pending", blockedBy: [1] },
			{ id: 3, subject: "dep2", status: "pending", blockedBy: [1, 2] },
		];
		const blocks = deriveBlocks(tasks);
		expect(blocks.get(1)).toEqual([2, 3]);
		expect(blocks.get(2)).toEqual([3]);
		expect(blocks.get(3)).toBeUndefined();
	});
});

describe("hierarchy helpers", () => {
	it("derives children excluding deleted by default and including when requested", () => {
		const tasks = [
			task({ id: 1, subject: "parent" }),
			task({ id: 2, subject: "active", parentId: 1 }),
			task({ id: 3, subject: "gone", status: "deleted", parentId: 1 }),
		];
		expect(getTaskParentId(tasks[0])).toBeUndefined();
		expect(getTaskParentId(tasks[1])).toBe(1);
		expect(
			deriveChildren(tasks)
				.get(1)
				?.map((t) => t.id),
		).toEqual([2]);
		expect(
			deriveChildren(tasks, { includeDeleted: true })
				.get(1)
				?.map((t) => t.id),
		).toEqual([2, 3]);
		expect(getActiveChildIds(tasks, 1)).toEqual([2]);
		expect(hasActiveChildren(tasks, 1)).toBe(true);
		expect(hasActiveChildren(tasks, 2)).toBe(false);
	});

	it("derives parent status from non-deleted children", () => {
		expect(deriveParentStatus([])).toBeUndefined();
		expect(deriveParentStatus([task({ id: 1, subject: "a", status: "deleted" })])).toBeUndefined();
		expect(
			deriveParentStatus([
				task({ id: 1, subject: "a", status: "pending" }),
				task({ id: 2, subject: "b", status: "deleted" }),
			]),
		).toBe("pending");
		expect(
			deriveParentStatus([
				task({ id: 1, subject: "a", status: "completed" }),
				task({ id: 2, subject: "b", status: "completed" }),
			]),
		).toBe("completed");
		expect(
			deriveParentStatus([
				task({ id: 1, subject: "a", status: "completed" }),
				task({ id: 2, subject: "b", status: "pending" }),
			]),
		).toBe("in_progress");
		expect(
			deriveParentStatus([
				task({ id: 1, subject: "a", status: "pending" }),
				task({ id: 2, subject: "b", status: "in_progress" }),
			]),
		).toBe("in_progress");
	});

	it("reconciles ancestors bottom-up regardless of task order", () => {
		const tasks = [
			task({ id: 3, subject: "leaf", status: "completed", parentId: 2 }),
			task({ id: 2, subject: "branch", status: "pending", parentId: 1 }),
			task({ id: 1, subject: "root", status: "pending" }),
		];
		const all = reconcileParents(tasks);
		expect(all.find((t) => t.id === 2)?.status).toBe("completed");
		expect(all.find((t) => t.id === 1)?.status).toBe("completed");
		expect(tasks.find((t) => t.id === 1)?.status).toBe("pending");

		const targeted = reconcileAncestors(tasks, [2]);
		expect(targeted.find((t) => t.id === 2)?.status).toBe("completed");
		expect(targeted.find((t) => t.id === 1)?.status).toBe("completed");
	});
});

import { describe, expect, it } from "vitest";
import type { Task } from "../tool/types.ts";
import { isTransitionValid } from "./invariants.ts";
import type { TaskState } from "./state.ts";
import { applyTaskMutation, changesState } from "./state-reducer.ts";

const emptyState = (): TaskState => ({ tasks: [], nextId: 1 });

const stateWith = (...tasks: Task[]): TaskState => ({
	tasks: [...tasks],
	nextId: Math.max(0, ...tasks.map((t) => t.id)) + 1,
});

const task = (overrides: Partial<Task> & { id: number; subject: string; parentId?: number }): Task =>
	({
		status: "pending",
		...overrides,
	}) as Task;

const byId = (tasks: readonly Task[], id: number): Task => {
	const found = tasks.find((t) => t.id === id);
	if (!found) throw new Error(`task #${id} not found`);
	return found;
};

describe("applyTaskMutation — create", () => {
	it("rejects empty subject", () => {
		const result = applyTaskMutation(emptyState(), "create", { subject: "" });
		expect(result.op).toEqual({ kind: "error", message: "subject required for create" });
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("rejects dangling blockedBy", () => {
		const result = applyTaskMutation(emptyState(), "create", { subject: "x", blockedBy: [99] });
		expect(result.op).toEqual({ kind: "error", message: "blockedBy: #99 not found" });
		expect(result.state.nextId).toBe(1);
	});

	it("rejects deleted blockedBy", () => {
		const state = stateWith(task({ id: 1, subject: "done", status: "deleted" }));
		const result = applyTaskMutation(state, "create", { subject: "new", blockedBy: [1] });
		expect(result.op).toEqual({ kind: "error", message: "blockedBy: #1 is deleted" });
	});

	it("creates with next id and preserves immutability", () => {
		const state = emptyState();
		const result = applyTaskMutation(state, "create", { subject: "write tests" });
		expect(result.state.tasks).toHaveLength(1);
		expect(result.state.tasks[0]).toMatchObject({ id: 1, subject: "write tests", status: "pending" });
		expect(result.state.nextId).toBe(2);
		expect(result.state.tasks).not.toBe(state.tasks);
		expect(result.op).toEqual({ kind: "create", taskIds: [1] });
	});

	it("rejects subject and tasks[] together", () => {
		const result = applyTaskMutation(emptyState(), "create", {
			subject: "one",
			tasks: [{ subject: "two" }],
		});
		expect(result.op).toEqual({ kind: "error", message: "create requires subject or tasks[], not both" });
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("rejects an empty tasks[] batch", () => {
		const result = applyTaskMutation(emptyState(), "create", { tasks: [] });
		expect(result.op).toEqual({ kind: "error", message: "tasks[] must be non-empty" });
		expect(result.state.nextId).toBe(1);
	});

	it("rejects a blank subject inside tasks[] and creates nothing", () => {
		const result = applyTaskMutation(emptyState(), "create", {
			tasks: [{ subject: "ok" }, { subject: "  " }],
		});
		expect(result.op).toEqual({ kind: "error", message: "tasks[1]: subject required for create" });
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("creates consecutive ids and preserves per-item fields", () => {
		const result = applyTaskMutation(emptyState(), "create", {
			tasks: [
				{ subject: "Inspect existing implementation" },
				{
					subject: "Add tests for batch create",
					description: "reducer + envelope",
					owner: "rpiv-todo",
				},
			],
		});
		expect(result.op).toEqual({ kind: "create", taskIds: [1, 2] });
		expect(result.state.nextId).toBe(3);
		expect(result.state.tasks).toEqual([
			{ id: 1, subject: "Inspect existing implementation", status: "pending" },
			{
				id: 2,
				subject: "Add tests for batch create",
				status: "pending",
				description: "reducer + envelope",
				owner: "rpiv-todo",
			},
		]);
	});

	it("allows batch blockedBy on a task that already exists", () => {
		const state = stateWith(task({ id: 1, subject: "root" }));
		const result = applyTaskMutation(state, "create", {
			tasks: [{ subject: "leaf", blockedBy: [1] }],
		});
		expect(result.op).toEqual({ kind: "create", taskIds: [2] });
		expect(result.state.tasks[1]).toMatchObject({ id: 2, subject: "leaf", blockedBy: [1] });
	});

	it("rejects sibling blockedBy and leaves state unchanged", () => {
		const result = applyTaskMutation(emptyState(), "create", {
			tasks: [{ subject: "first" }, { subject: "second", blockedBy: [1] }],
		});
		expect(result.op).toEqual({
			kind: "error",
			message:
				"blockedBy: #1 is another item in this batch; create the prerequisite first, then the dependent with blockedBy",
		});
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("rejects a dangling blockedBy in a batch and creates nothing", () => {
		const result = applyTaskMutation(emptyState(), "create", {
			tasks: [{ subject: "ok" }, { subject: "bad", blockedBy: [99] }],
		});
		expect(result.op).toEqual({ kind: "error", message: "blockedBy: #99 not found" });
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("rejects a deleted blockedBy in a batch and creates nothing", () => {
		const state = stateWith(task({ id: 1, subject: "done", status: "deleted" }));
		const result = applyTaskMutation(state, "create", {
			tasks: [{ subject: "ok" }, { subject: "bad", blockedBy: [1] }],
		});
		expect(result.op).toEqual({ kind: "error", message: "blockedBy: #1 is deleted" });
		expect(result.state.tasks).toHaveLength(1);
		expect(result.state.nextId).toBe(2);
	});

	it("rejects a blank subject alongside tasks[]: one-of is by presence, not by content", () => {
		const result = applyTaskMutation(emptyState(), "create", { subject: "", tasks: [{ subject: "a" }] });
		expect(result.op).toEqual({ kind: "error", message: "create requires subject or tasks[], not both" });
		expect(result.state.nextId).toBe(1);
	});

	it("rejects top-level task fields alongside tasks[] instead of dropping them", () => {
		const result = applyTaskMutation(emptyState(), "create", {
			tasks: [{ subject: "a" }],
			blockedBy: [1],
			description: "lost",
		});
		expect(result.op).toEqual({
			kind: "error",
			message: "create with tasks[] takes description, blockedBy on each item, not at the top level",
		});
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("rejects top-level status and parentId alongside tasks[]", () => {
		const state = stateWith(task({ id: 1, subject: "parent" }));
		const result = applyTaskMutation(state, "create", {
			tasks: [{ subject: "child" }],
			status: "in_progress",
			parentId: 1,
		});
		expect(result.op).toEqual({
			kind: "error",
			message: "create with tasks[] takes status, parentId on each item, not at the top level",
		});
		expect(result.state.tasks).toHaveLength(1);
	});

	it("supports status on single and batch create and rejects deleted/invalid status", () => {
		const single = applyTaskMutation(emptyState(), "create", { subject: "active", status: "in_progress" });
		expect(single.op).toEqual({ kind: "create", taskIds: [1] });
		expect(single.state.tasks[0].status).toBe("in_progress");

		const batch = applyTaskMutation(single.state, "create", {
			tasks: [{ subject: "done", status: "completed" }, { subject: "default" }],
		});
		expect(batch.op).toEqual({ kind: "create", taskIds: [2, 3] });
		expect(byId(batch.state.tasks, 2).status).toBe("completed");
		expect(byId(batch.state.tasks, 3).status).toBe("pending");

		const deletedSingle = applyTaskMutation(emptyState(), "create", { subject: "nope", status: "deleted" });
		expect(deletedSingle.op).toEqual({ kind: "error", message: 'cannot create a task with status "deleted"' });

		const invalidSingle = applyTaskMutation(emptyState(), "create", {
			subject: "nope",
			status: "bogus" as never,
		});
		expect(invalidSingle.op).toEqual({ kind: "error", message: "invalid status for create: bogus" });

		const deletedBatch = applyTaskMutation(emptyState(), "create", {
			tasks: [{ subject: "ok" }, { subject: "bad", status: "deleted" as never }],
		});
		expect(deletedBatch.op).toEqual({ kind: "error", message: 'cannot create a task with status "deleted"' });
		expect(deletedBatch.state.tasks).toHaveLength(0);
	});

	it("validates parentId on single and batch create", () => {
		const state = stateWith(task({ id: 1, subject: "parent" }), task({ id: 2, subject: "gone", status: "deleted" }));

		expect(applyTaskMutation(state, "create", { subject: "c", parentId: 99 }).op).toEqual({
			kind: "error",
			message: "parentId: #99 not found",
		});
		expect(applyTaskMutation(state, "create", { subject: "c", parentId: 2 }).op).toEqual({
			kind: "error",
			message: "parentId: #2 is deleted",
		});
		expect(applyTaskMutation(state, "create", { subject: "c", parentId: 1.5 }).op).toEqual({
			kind: "error",
			message: "parentId: 1.5 is not a valid task id",
		});
		expect(applyTaskMutation(state, "create", { subject: "c", parentId: "1" as never }).op).toEqual({
			kind: "error",
			message: "parentId: 1 is not a valid task id",
		});

		const siblingParent = applyTaskMutation(emptyState(), "create", {
			tasks: [{ subject: "parent" }, { subject: "child", parentId: 1 }],
		});
		expect(siblingParent.op).toEqual({
			kind: "error",
			message:
				"parentId: #1 is another item in this batch; create the parent first, then its children with parentId",
		});
		expect(siblingParent.state.tasks).toHaveLength(0);
		expect(siblingParent.state.nextId).toBe(1);

		const created = applyTaskMutation(state, "create", { subject: "child", parentId: 1 });
		expect(created.op).toEqual({ kind: "create", taskIds: [3] });
		expect(byId(created.state.tasks, 3)).toMatchObject({ id: 3, subject: "child", status: "pending", parentId: 1 });
	});
});

describe("applyTaskMutation — update", () => {
	it("rejects id-only update", () => {
		const state = stateWith(task({ id: 1, subject: "x" }));
		const result = applyTaskMutation(state, "update", { id: 1 });
		expect(result.op).toEqual({
			kind: "error",
			message:
				"update requires at least one mutable field: subject, description, activeForm, status, owner, metadata, addBlockedBy, or removeBlockedBy",
		});
	});

	it("allows reopening completed → in_progress and completed → pending on leaves", () => {
		const state = stateWith(task({ id: 1, subject: "x", status: "completed" }));
		const toInProgress = applyTaskMutation(state, "update", { id: 1, status: "in_progress" });
		expect(toInProgress.op).toEqual({
			kind: "update",
			id: 1,
			fromStatus: "completed",
			toStatus: "in_progress",
			changed: true,
		});
		expect(toInProgress.state.tasks[0].status).toBe("in_progress");

		const toPending = applyTaskMutation(state, "update", { id: 1, status: "pending" });
		expect(toPending.op).toEqual({
			kind: "update",
			id: 1,
			fromStatus: "completed",
			toStatus: "pending",
			changed: true,
		});
		expect(toPending.state.tasks[0].status).toBe("pending");
	});

	it("rejects transitions out of deleted", () => {
		const state = stateWith(task({ id: 1, subject: "x", status: "deleted" }));
		expect(applyTaskMutation(state, "update", { id: 1, status: "pending" }).op).toEqual({
			kind: "error",
			message: "illegal transition deleted → pending",
		});
		expect(applyTaskMutation(state, "update", { id: 1, status: "in_progress" }).op).toEqual({
			kind: "error",
			message: "illegal transition deleted → in_progress",
		});
		expect(applyTaskMutation(state, "update", { id: 1, status: "completed" }).op).toEqual({
			kind: "error",
			message: "illegal transition deleted → completed",
		});
	});

	it("allows completed → deleted transition", () => {
		const state = stateWith(task({ id: 1, subject: "x", status: "completed" }));
		const result = applyTaskMutation(state, "update", { id: 1, status: "deleted" });
		expect(result.op).toEqual({ kind: "update", id: 1, fromStatus: "completed", toStatus: "deleted", changed: true });
		expect(result.state.tasks[0].status).toBe("deleted");
	});

	it("flags a no-effect status update (status set to its current value) as changed:false", () => {
		const state = stateWith(task({ id: 1, subject: "x", status: "pending" }));
		const result = applyTaskMutation(state, "update", { id: 1, status: "pending" });
		expect(result.op).toEqual({ kind: "update", id: 1, fromStatus: "pending", toStatus: "pending", changed: false });
	});

	it("flags a re-sent identical field as changed:false", () => {
		const state = stateWith(task({ id: 1, subject: "x", description: "d" }));
		const result = applyTaskMutation(state, "update", { id: 1, subject: "x", description: "d" });
		expect(result.op).toMatchObject({ kind: "update", changed: false });
	});

	it("flags a blockedBy-only update as changed:true even when status is unchanged", () => {
		const state = stateWith(task({ id: 1, subject: "a" }), task({ id: 2, subject: "b" }));
		const result = applyTaskMutation(state, "update", { id: 1, addBlockedBy: [2] });
		expect(result.op).toEqual({ kind: "update", id: 1, fromStatus: "pending", toStatus: "pending", changed: true });
	});

	it("flags a subject-only update on a task with existing deps as changed:true (blockedBy unchanged)", () => {
		// Equal-length blockedBy on both sides — the changed signal comes from subject,
		// not the dependency list, which round-trips identically.
		const state = stateWith(task({ id: 1, subject: "old", blockedBy: [2] }), task({ id: 2, subject: "dep" }));
		const result = applyTaskMutation(state, "update", { id: 1, subject: "new" });
		expect(result.op).toEqual({ kind: "update", id: 1, fromStatus: "pending", toStatus: "pending", changed: true });
		expect(result.state.tasks[0].blockedBy).toEqual([2]);
	});

	it("flags swapping one dependency for another (same length) as changed:true", () => {
		const state = stateWith(
			task({ id: 1, subject: "a", blockedBy: [2] }),
			task({ id: 2, subject: "b" }),
			task({ id: 3, subject: "c" }),
		);
		const result = applyTaskMutation(state, "update", { id: 1, removeBlockedBy: [2], addBlockedBy: [3] });
		expect(result.op).toEqual({ kind: "update", id: 1, fromStatus: "pending", toStatus: "pending", changed: true });
		expect(result.state.tasks[0].blockedBy).toEqual([3]);
	});

	it("rejects self-block via addBlockedBy", () => {
		const state = stateWith(task({ id: 1, subject: "x" }));
		const result = applyTaskMutation(state, "update", { id: 1, addBlockedBy: [1] });
		expect(result.op).toEqual({ kind: "error", message: "cannot block #1 on itself" });
	});

	it("rejects cycle in blockedBy graph", () => {
		const state = stateWith(task({ id: 1, subject: "a", blockedBy: [2] }), task({ id: 2, subject: "b" }));
		const result = applyTaskMutation(state, "update", { id: 2, addBlockedBy: [1] });
		expect(result.op).toEqual({
			kind: "error",
			message: "addBlockedBy would create a cycle in the blockedBy graph",
		});
	});

	it("drops blockedBy field when merged set becomes empty", () => {
		const state = stateWith(task({ id: 1, subject: "a", blockedBy: [2] }), task({ id: 2, subject: "b" }));
		const result = applyTaskMutation(state, "update", { id: 1, removeBlockedBy: [2] });
		const updated = result.state.tasks[0];
		expect("blockedBy" in updated).toBe(false);
	});

	it("drops metadata key when value is null", () => {
		const state = stateWith(task({ id: 1, subject: "x", metadata: { a: 1, b: 2 } }));
		const result = applyTaskMutation(state, "update", { id: 1, metadata: { a: null } });
		expect(result.state.tasks[0].metadata).toEqual({ b: 2 });
	});

	it("sets and overwrites metadata keys when value is non-null", () => {
		// Covers the merged[k] = v branch (non-null partial merge): a is overwritten,
		// b is preserved, c is added.
		const state = stateWith(task({ id: 1, subject: "x", metadata: { a: 1, b: 2 } }));
		const result = applyTaskMutation(state, "update", { id: 1, metadata: { a: 99, c: 3 } });
		expect(result.state.tasks[0].metadata).toEqual({ a: 99, b: 2, c: 3 });
	});

	it("collapses metadata to undefined when every key is deleted", () => {
		// Covers the Object.keys(merged).length ? merged : undefined branch where
		// every existing key gets nulled out.
		const state = stateWith(task({ id: 1, subject: "x", metadata: { a: 1 } }));
		const result = applyTaskMutation(state, "update", { id: 1, metadata: { a: null } });
		expect("metadata" in result.state.tasks[0]).toBe(false);
	});
});

describe("applyTaskMutation — list/get/delete/clear", () => {
	it("list emits Op with includeDeleted flag and optional statusFilter", () => {
		const state = stateWith(
			task({ id: 1, subject: "a", status: "pending" }),
			task({ id: 2, subject: "b", status: "deleted" }),
		);
		const result = applyTaskMutation(state, "list", { includeDeleted: true, status: "deleted" });
		expect(result.op).toEqual({ kind: "list", includeDeleted: true, statusFilter: "deleted" });
		expect(result.state).toBe(state);
	});

	it("delete on already-deleted task errors", () => {
		const state = stateWith(task({ id: 1, subject: "x", status: "deleted" }));
		const result = applyTaskMutation(state, "delete", { id: 1 });
		expect(result.op).toEqual({ kind: "error", message: "#1 is already deleted" });
	});

	it("delete emits Op with id + subject", () => {
		const state = stateWith(task({ id: 1, subject: "x" }));
		const result = applyTaskMutation(state, "delete", { id: 1 });
		expect(result.op).toEqual({ kind: "delete", id: 1, subject: "x" });
		expect(result.state.tasks[0].status).toBe("deleted");
	});

	it("clear emits Op with prior count and resets nextId to 1", () => {
		const state = stateWith(task({ id: 5, subject: "x" }));
		const result = applyTaskMutation(state, "clear", {});
		expect(result.op).toEqual({ kind: "clear", count: 1 });
		expect(result.state.tasks).toHaveLength(0);
		expect(result.state.nextId).toBe(1);
	});

	it("get emits Op with the resolved task", () => {
		const state = stateWith(task({ id: 1, subject: "alpha" }));
		const result = applyTaskMutation(state, "get", { id: 1 });
		expect(result.op).toEqual({ kind: "get", task: state.tasks[0] });
	});
});

describe("changesState — which results persist a replay snapshot", () => {
	const pending = (id: number, subject = "t"): Task => ({ id, subject, status: "pending" });

	it.each([
		["create", () => applyTaskMutation(emptyState(), "create", { subject: "a" })],
		["delete", () => applyTaskMutation(stateWith(pending(1)), "delete", { id: 1 })],
		["clear", () => applyTaskMutation(stateWith(pending(1)), "clear", {})],
		[
			"an effective update",
			() => applyTaskMutation(stateWith(pending(1)), "update", { id: 1, status: "in_progress" }),
		],
	])("is true for %s", (_label, run) => {
		expect(changesState(run().op)).toBe(true);
	});

	it.each([
		["list", "list", () => applyTaskMutation(stateWith(pending(1)), "list", {})],
		["get", "get", () => applyTaskMutation(stateWith(pending(1)), "get", { id: 1 })],
		[
			"a no-effect update",
			"update",
			() => applyTaskMutation(stateWith(pending(1)), "update", { id: 1, status: "pending" }),
		],
		["an error", "error", () => applyTaskMutation(emptyState(), "update", { id: 99, status: "completed" })],
	])("is false for %s", (_label, kind, run) => {
		const { op } = run();
		expect(op.kind).toBe(kind);
		expect(changesState(op)).toBe(false);
	});
});

describe("isTransitionValid", () => {
	it("is idempotent on same→same", () => {
		expect(isTransitionValid("completed", "completed")).toBe(true);
	});

	it("allows completed → in_progress and completed → pending", () => {
		expect(isTransitionValid("completed", "in_progress")).toBe(true);
		expect(isTransitionValid("completed", "pending")).toBe(true);
	});

	it("allows completed → deleted", () => {
		expect(isTransitionValid("completed", "deleted")).toBe(true);
	});

	it("rejects transitions out of deleted", () => {
		expect(isTransitionValid("deleted", "pending")).toBe(false);
		expect(isTransitionValid("deleted", "in_progress")).toBe(false);
		expect(isTransitionValid("deleted", "completed")).toBe(false);
	});
});

describe("applyTaskMutation — hierarchy derivation, reopening, and guards", () => {
	it("reopens a completed leaf parent when adding a pending or in_progress child", () => {
		const completed = stateWith(task({ id: 1, subject: "epic", status: "completed" }));

		const withPending = applyTaskMutation(completed, "create", { subject: "new", parentId: 1 });
		expect(byId(withPending.state.tasks, 1).status).toBe("pending");
		expect(completed.tasks[0].status).toBe("completed");

		const withActive = applyTaskMutation(completed, "create", {
			subject: "new",
			parentId: 1,
			status: "in_progress",
		});
		expect(byId(withActive.state.tasks, 1).status).toBe("in_progress");

		const withCompleted = applyTaskMutation(completed, "create", {
			subject: "done",
			parentId: 1,
			status: "completed",
		});
		expect(byId(withCompleted.state.tasks, 1).status).toBe("completed");
	});

	it("reopens a completed branch parent to in_progress when adding a pending sibling alongside a completed child", () => {
		const state = stateWith(
			task({ id: 1, subject: "epic", status: "completed" }),
			task({ id: 2, subject: "done child", status: "completed", parentId: 1 }),
		);
		const result = applyTaskMutation(state, "create", { subject: "new child", parentId: 1 });
		expect(byId(result.state.tasks, 1).status).toBe("in_progress");
	});

	it("derives parent status from all batch children created under the same parent", () => {
		const state = stateWith(task({ id: 1, subject: "epic", status: "pending" }));
		const result = applyTaskMutation(state, "create", {
			tasks: [
				{ subject: "a", parentId: 1, status: "completed" },
				{ subject: "b", parentId: 1, status: "pending" },
			],
		});
		expect(byId(result.state.tasks, 1).status).toBe("in_progress");

		const allDone = applyTaskMutation(state, "create", {
			tasks: [
				{ subject: "a", parentId: 1, status: "completed" },
				{ subject: "b", parentId: 1, status: "completed" },
			],
		});
		expect(byId(allDone.state.tasks, 1).status).toBe("completed");
	});

	it("propagates status changes, reopenings, and deletions across multiple ancestor levels", () => {
		let state = stateWith(
			task({ id: 1, subject: "root", status: "pending" }),
			task({ id: 2, subject: "branch", status: "pending", parentId: 1 }),
			task({ id: 3, subject: "leaf-a", status: "pending", parentId: 2 }),
			task({ id: 4, subject: "leaf-b", status: "pending", parentId: 2 }),
		);

		state = applyTaskMutation(state, "update", { id: 3, status: "in_progress" }).state;
		expect(byId(state.tasks, 2).status).toBe("in_progress");
		expect(byId(state.tasks, 1).status).toBe("in_progress");

		state = applyTaskMutation(state, "update", { id: 3, status: "completed" }).state;
		expect(byId(state.tasks, 2).status).toBe("in_progress");
		expect(byId(state.tasks, 1).status).toBe("in_progress");

		state = applyTaskMutation(state, "update", { id: 4, status: "completed" }).state;
		expect(byId(state.tasks, 2).status).toBe("completed");
		expect(byId(state.tasks, 1).status).toBe("completed");

		// Reopening leaf-a reopens both branch and root.
		state = applyTaskMutation(state, "update", { id: 3, status: "pending" }).state;
		expect(byId(state.tasks, 2).status).toBe("in_progress");
		expect(byId(state.tasks, 1).status).toBe("in_progress");

		// Deleting the only non-completed child completes both branch and root.
		state = applyTaskMutation(state, "delete", { id: 3 }).state;
		expect(byId(state.tasks, 2).status).toBe("completed");
		expect(byId(state.tasks, 1).status).toBe("completed");
	});

	it("rejects direct status changes on a nonempty branch while allowing non-status edits and idempotent status", () => {
		const state = stateWith(
			task({ id: 1, subject: "epic", status: "pending" }),
			task({ id: 2, subject: "child", status: "pending", parentId: 1 }),
		);

		const statusChange = applyTaskMutation(state, "update", { id: 1, subject: "renamed", status: "completed" });
		expect(statusChange.op).toEqual({
			kind: "error",
			message:
				"cannot directly change status of branch task #1; its status is derived from its non-deleted children",
		});
		expect(byId(statusChange.state.tasks, 1).subject).toBe("epic");

		const deleteViaUpdate = applyTaskMutation(state, "update", { id: 1, status: "deleted" });
		expect(deleteViaUpdate.op).toEqual({
			kind: "error",
			message: "cannot delete #1 while it has non-deleted child task(s): #2",
		});

		const sameStatus = applyTaskMutation(state, "update", { id: 1, status: "pending" });
		expect(sameStatus.op).toEqual({
			kind: "update",
			id: 1,
			fromStatus: "pending",
			toStatus: "pending",
			changed: false,
		});

		const rename = applyTaskMutation(state, "update", { id: 1, subject: "renamed", owner: "me" });
		expect(rename.op).toEqual({
			kind: "update",
			id: 1,
			fromStatus: "pending",
			toStatus: "pending",
			changed: true,
		});
		expect(byId(rename.state.tasks, 1)).toMatchObject({ subject: "renamed", owner: "me", status: "pending" });
	});

	it("rejects deleting a nonempty branch and allows deleting/updating once all children are deleted", () => {
		let state = stateWith(
			task({ id: 1, subject: "epic", status: "in_progress" }),
			task({ id: 2, subject: "child-a", status: "completed", parentId: 1 }),
			task({ id: 3, subject: "child-b", status: "pending", parentId: 1 }),
		);

		const blockedDelete = applyTaskMutation(state, "delete", { id: 1 });
		expect(blockedDelete.op).toEqual({
			kind: "error",
			message: "cannot delete #1 while it has non-deleted child task(s): #2, #3",
		});

		state = applyTaskMutation(state, "delete", { id: 3 }).state;
		expect(byId(state.tasks, 1).status).toBe("completed");

		// Still nonempty (#2 remains).
		expect(applyTaskMutation(state, "delete", { id: 1 }).op).toEqual({
			kind: "error",
			message: "cannot delete #1 while it has non-deleted child task(s): #2",
		});

		// Deleting last child leaves parent as a leaf keeping its current status.
		state = applyTaskMutation(state, "delete", { id: 2 }).state;
		expect(byId(state.tasks, 1).status).toBe("completed");

		const reopened = applyTaskMutation(state, "update", { id: 1, status: "pending" });
		expect(reopened.op).toEqual({
			kind: "update",
			id: 1,
			fromStatus: "completed",
			toStatus: "pending",
			changed: true,
		});

		const deleted = applyTaskMutation(reopened.state, "delete", { id: 1 });
		expect(deleted.op).toEqual({ kind: "delete", id: 1, subject: "epic" });
		expect(byId(deleted.state.tasks, 1).status).toBe("deleted");
	});
});

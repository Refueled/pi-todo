import type { Task, TaskAction, TaskMutationParams, TaskStatus } from "../tool/types.ts";
import { isTransitionValid } from "./invariants.ts";
import type { TaskState } from "./state.ts";
import { detectCycle, getActiveChildIds, getTaskParentId, reconcileAncestors } from "./task-graph.ts";

const CREATABLE_STATUSES: ReadonlySet<unknown> = new Set<TaskStatus>(["pending", "in_progress", "completed"]);

/**
 * Reducer outcome. Closed tagged union — adding a new action requires extending
 * this union AND the response-envelope's `formatContent` switch (compiler-
 * enforced exhaustive). Mirrors the `Effect` pattern in
 * `packages/rpiv-ask-user-question/state/state-reducer.ts:14-30`.
 *
 * `error` carries the message in-band so callers can pattern-match on
 * `op.kind === "error"` without a side-channel boolean.
 */
export type Op =
	| { kind: "create"; taskIds: number[] }
	| { kind: "update"; id: number; fromStatus: TaskStatus; toStatus: TaskStatus; changed: boolean }
	| { kind: "delete"; id: number; subject: string }
	| { kind: "list"; statusFilter?: TaskStatus; includeDeleted: boolean }
	| { kind: "get"; task: Task }
	| { kind: "clear"; count: number }
	| { kind: "error"; message: string };

export interface ApplyResult {
	state: TaskState;
	op: Op;
}

/**
 * True when `op` changed the task state — the calls whose post-commit snapshot
 * must be persisted for replay. Reads (`list`/`get`), failures, and a no-effect
 * `update` leave state untouched. Exhaustive over `Op` (compiler-enforced), so a
 * new action must decide here whether it persists.
 */
export function changesState(op: Op): boolean {
	switch (op.kind) {
		case "create":
		case "delete":
		case "clear":
			return true;
		case "update":
			return op.changed;
		case "list":
		case "get":
		case "error":
			return false;
	}
}

function errorResult(state: TaskState, message: string): ApplyResult {
	return { state, op: { kind: "error", message } };
}

/** Per-task create fields: on a batch they belong to each `tasks[]` item. */
const BATCH_ITEM_FIELDS = [
	"description",
	"activeForm",
	"status",
	"blockedBy",
	"owner",
	"metadata",
	"parentId",
] as const;

function asCreateItem(value: unknown): TaskMutationParams | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as TaskMutationParams;
}

function validateCreateStatus(raw: unknown): { ok: true; status: TaskStatus } | { ok: false; message: string } {
	if (raw === undefined) return { ok: true, status: "pending" };
	if (raw === "deleted") return { ok: false, message: 'cannot create a task with status "deleted"' };
	if (!CREATABLE_STATUSES.has(raw)) {
		return { ok: false, message: `invalid status for create: ${String(raw)}` };
	}
	return { ok: true, status: raw as TaskStatus };
}

function validateCreateParentId(
	state: TaskState,
	raw: unknown,
	siblingIds: ReadonlySet<number>,
): { ok: true; parentId: number | undefined } | { ok: false; message: string } {
	if (raw === undefined) return { ok: true, parentId: undefined };
	if (typeof raw !== "number" || !Number.isSafeInteger(raw)) {
		return { ok: false, message: `parentId: ${String(raw)} is not a valid task id` };
	}
	if (siblingIds.has(raw)) {
		return {
			ok: false,
			message: `parentId: #${raw} is another item in this batch; create the parent first, then its children with parentId`,
		};
	}
	const parentTask = state.tasks.find((t) => t.id === raw);
	if (!parentTask) return { ok: false, message: `parentId: #${raw} not found` };
	if (parentTask.status === "deleted") return { ok: false, message: `parentId: #${raw} is deleted` };
	return { ok: true, parentId: raw };
}

function buildCreatedTask(
	id: number,
	spec: TaskMutationParams,
	subject: string,
	status: TaskStatus,
	parentId: number | undefined,
): Task {
	const newTask: Task = {
		id,
		subject,
		status,
	};
	if (spec.description) newTask.description = spec.description;
	if (spec.activeForm) newTask.activeForm = spec.activeForm;
	if (parentId !== undefined) newTask.parentId = parentId;
	if (spec.blockedBy?.length) newTask.blockedBy = [...spec.blockedBy];
	if (spec.owner) newTask.owner = spec.owner;
	if (spec.metadata) newTask.metadata = { ...spec.metadata };
	return newTask;
}

function formatBranchChildrenError(parentId: number, childIds: readonly number[]): string {
	const list = childIds.map((id) => `#${id}`).join(", ");
	return `cannot delete #${parentId} while it has non-deleted child task(s): ${list}`;
}

function validateCreateBlockedBy(
	state: TaskState,
	blockedBy: number[] | undefined,
	siblingIds: ReadonlySet<number>,
): string | undefined {
	if (!blockedBy?.length) return undefined;
	for (const dep of blockedBy) {
		if (siblingIds.has(dep)) {
			return `blockedBy: #${dep} is another item in this batch; create the prerequisite first, then the dependent with blockedBy`;
		}
		const depTask = state.tasks.find((t) => t.id === dep);
		if (!depTask) return `blockedBy: #${dep} not found`;
		if (depTask.status === "deleted") return `blockedBy: #${dep} is deleted`;
	}
	return undefined;
}

function sameNumberList(a: number[] | undefined, b: number[] | undefined): boolean {
	const x = a ?? [];
	const y = b ?? [];
	return x.length === y.length && x.every((v, i) => v === y[i]);
}

function sameRecord(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Did this `update` change anything? Compares the task before/after the params
 * are applied. A no-effect update — `status` set to its current value, or any
 * field re-sent unchanged — returns false, letting the response envelope say
 * "No change" instead of "Updated #N". Without this, a no-op update is
 * indistinguishable from a real mutation, which can drive a model to re-issue
 * the same call in a loop.
 *
 * blockedBy is order-sensitive (the reducer preserves insertion order);
 * metadata round-trips through JSON persistence, so JSON-equality is the
 * operative notion of "changed".
 */
function taskChanged(before: Task, after: Task): boolean {
	return (
		before.subject !== after.subject ||
		before.status !== after.status ||
		before.description !== after.description ||
		before.activeForm !== after.activeForm ||
		before.owner !== after.owner ||
		getTaskParentId(before) !== getTaskParentId(after) ||
		!sameNumberList(before.blockedBy, after.blockedBy) ||
		!sameRecord(before.metadata, after.metadata)
	);
}

/**
 * Pure reducer: (state, action, params) → (state, op). The response envelope (`tool/response-envelope.ts`) owns
 * formatting, the store (`state/store.ts`) owns commit.
 *
 * Validation is in-line: structural guards (`subject required`, `id required`,
 * `at least one mutable field`) plus state-aware checks (transition legality,
 * dangling/deleted blockedBy, self-block, cycles). Decision: validation stays
 * in-reducer.
 */
export function applyTaskMutation(state: TaskState, action: TaskAction, params: TaskMutationParams): ApplyResult {
	switch (action) {
		case "create": {
			const batch = params.tasks;

			if (Array.isArray(batch) && params.subject !== undefined) {
				return errorResult(state, "create requires subject or tasks[], not both");
			}

			if (Array.isArray(batch)) {
				// Each item carries its own fields; a top-level one would apply to no item.
				const topLevel = BATCH_ITEM_FIELDS.filter((field) => params[field] !== undefined);
				if (topLevel.length) {
					return errorResult(
						state,
						`create with tasks[] takes ${topLevel.join(", ")} on each item, not at the top level`,
					);
				}
				if (batch.length === 0) {
					return errorResult(state, "tasks[] must be non-empty");
				}
				const items: Array<{ spec: TaskMutationParams; subject: string }> = [];
				for (let i = 0; i < batch.length; i++) {
					const spec = asCreateItem(batch[i]);
					const subject = spec?.subject;
					if (!spec || !subject?.trim()) {
						return errorResult(state, `tasks[${i}]: subject required for create`);
					}
					items.push({ spec, subject });
				}
				const siblingIds = new Set(items.map((_, i) => state.nextId + i));
				const validated: Array<{
					spec: TaskMutationParams;
					subject: string;
					status: TaskStatus;
					parentId?: number;
				}> = [];
				const affectedParentIds: number[] = [];
				for (const item of items) {
					const statusCheck = validateCreateStatus(item.spec.status);
					if (!statusCheck.ok) return errorResult(state, statusCheck.message);
					const parentCheck = validateCreateParentId(state, item.spec.parentId, siblingIds);
					if (!parentCheck.ok) return errorResult(state, parentCheck.message);
					const blockedError = validateCreateBlockedBy(state, item.spec.blockedBy, siblingIds);
					if (blockedError) return errorResult(state, blockedError);
					if (parentCheck.parentId !== undefined) affectedParentIds.push(parentCheck.parentId);
					validated.push({
						spec: item.spec,
						subject: item.subject,
						status: statusCheck.status,
						parentId: parentCheck.parentId,
					});
				}
				const created = validated.map((item, i) =>
					buildCreatedTask(state.nextId + i, item.spec, item.subject, item.status, item.parentId),
				);
				const nextTasks =
					affectedParentIds.length > 0
						? reconcileAncestors([...state.tasks, ...created], affectedParentIds)
						: [...state.tasks, ...created];
				return {
					state: { tasks: nextTasks, nextId: state.nextId + created.length },
					op: { kind: "create", taskIds: created.map((t) => t.id) },
				};
			}

			if (!params.subject?.trim()) {
				return errorResult(state, "subject required for create");
			}
			const statusCheck = validateCreateStatus(params.status);
			if (!statusCheck.ok) return errorResult(state, statusCheck.message);
			const parentCheck = validateCreateParentId(state, params.parentId, new Set());
			if (!parentCheck.ok) return errorResult(state, parentCheck.message);
			const blockedError = validateCreateBlockedBy(state, params.blockedBy, new Set());
			if (blockedError) return errorResult(state, blockedError);
			const newTask = buildCreatedTask(
				state.nextId,
				params,
				params.subject,
				statusCheck.status,
				parentCheck.parentId,
			);
			const nextTasks =
				parentCheck.parentId !== undefined
					? reconcileAncestors([...state.tasks, newTask], [parentCheck.parentId])
					: [...state.tasks, newTask];
			return {
				state: { tasks: nextTasks, nextId: state.nextId + 1 },
				op: { kind: "create", taskIds: [newTask.id] },
			};
		}

		case "update": {
			if (params.id === undefined) return errorResult(state, "id required for update");
			const idx = state.tasks.findIndex((t) => t.id === params.id);
			if (idx === -1) return errorResult(state, `#${params.id} not found`);
			const current = state.tasks[idx];

			const hasMutation =
				params.subject !== undefined ||
				params.description !== undefined ||
				params.activeForm !== undefined ||
				params.status !== undefined ||
				params.owner !== undefined ||
				params.metadata !== undefined ||
				(params.addBlockedBy && params.addBlockedBy.length > 0) ||
				(params.removeBlockedBy && params.removeBlockedBy.length > 0);
			if (!hasMutation)
				return errorResult(
					state,
					"update requires at least one mutable field: subject, description, activeForm, status, owner, metadata, addBlockedBy, or removeBlockedBy",
				);

			let newStatus = current.status;
			if (params.status !== undefined) {
				const activeChildIds = getActiveChildIds(state.tasks, current.id);
				if (activeChildIds.length > 0 && params.status !== current.status) {
					if (params.status === "deleted") {
						return errorResult(state, formatBranchChildrenError(current.id, activeChildIds));
					}
					return errorResult(
						state,
						`cannot directly change status of branch task #${current.id}; its status is derived from its non-deleted children`,
					);
				}
				if (!isTransitionValid(current.status, params.status)) {
					return errorResult(state, `illegal transition ${current.status} → ${params.status}`);
				}
				newStatus = params.status;
			}

			let newBlockedBy = current.blockedBy ? [...current.blockedBy] : [];
			if (params.removeBlockedBy?.length) {
				const toRemove = new Set(params.removeBlockedBy);
				newBlockedBy = newBlockedBy.filter((dep) => !toRemove.has(dep));
			}
			if (params.addBlockedBy?.length) {
				for (const dep of params.addBlockedBy) {
					if (dep === current.id) return errorResult(state, `cannot block #${current.id} on itself`);
					const depTask = state.tasks.find((t) => t.id === dep);
					if (!depTask) return errorResult(state, `addBlockedBy: #${dep} not found`);
					if (depTask.status === "deleted") return errorResult(state, `addBlockedBy: #${dep} is deleted`);
					if (!newBlockedBy.includes(dep)) newBlockedBy.push(dep);
				}
				if (detectCycle(state.tasks, current.id, newBlockedBy)) {
					return errorResult(state, "addBlockedBy would create a cycle in the blockedBy graph");
				}
			}

			let newMetadata = current.metadata;
			if (params.metadata !== undefined) {
				const merged: Record<string, unknown> = { ...(current.metadata ?? {}) };
				for (const [k, v] of Object.entries(params.metadata)) {
					if (v === null) delete merged[k];
					else merged[k] = v;
				}
				newMetadata = Object.keys(merged).length ? merged : undefined;
			}

			const updated: Task = { ...current, status: newStatus };
			if (params.subject !== undefined) updated.subject = params.subject;
			if (params.description !== undefined) updated.description = params.description;
			if (params.activeForm !== undefined) updated.activeForm = params.activeForm;
			if (params.owner !== undefined) updated.owner = params.owner;
			if (newBlockedBy.length) updated.blockedBy = newBlockedBy;
			else delete updated.blockedBy;
			if (newMetadata === undefined) delete updated.metadata;
			else updated.metadata = newMetadata;

			const newTasks = [...state.tasks];
			newTasks[idx] = updated;
			const parentId = getTaskParentId(current);
			const finalTasks =
				current.status !== newStatus && parentId !== undefined
					? reconcileAncestors(newTasks, [parentId])
					: newTasks;
			return {
				state: { tasks: finalTasks, nextId: state.nextId },
				op: {
					kind: "update",
					id: updated.id,
					fromStatus: current.status,
					toStatus: newStatus,
					changed: taskChanged(current, updated),
				},
			};
		}

		case "list": {
			return {
				state,
				op: {
					kind: "list",
					includeDeleted: params.includeDeleted === true,
					...(params.status !== undefined ? { statusFilter: params.status } : {}),
				},
			};
		}

		case "get": {
			if (params.id === undefined) return errorResult(state, "id required for get");
			const task = state.tasks.find((t) => t.id === params.id);
			if (!task) return errorResult(state, `#${params.id} not found`);
			return { state, op: { kind: "get", task } };
		}

		case "delete": {
			if (params.id === undefined) return errorResult(state, "id required for delete");
			const idx = state.tasks.findIndex((t) => t.id === params.id);
			if (idx === -1) return errorResult(state, `#${params.id} not found`);
			const current = state.tasks[idx];
			if (current.status === "deleted") return errorResult(state, `#${current.id} is already deleted`);
			const activeChildIds = getActiveChildIds(state.tasks, current.id);
			if (activeChildIds.length > 0) {
				return errorResult(state, formatBranchChildrenError(current.id, activeChildIds));
			}
			const updated: Task = { ...current, status: "deleted" };
			const newTasks = [...state.tasks];
			newTasks[idx] = updated;
			const parentId = getTaskParentId(current);
			const finalTasks = parentId !== undefined ? reconcileAncestors(newTasks, [parentId]) : newTasks;
			return {
				state: { tasks: finalTasks, nextId: state.nextId },
				op: { kind: "delete", id: updated.id, subject: updated.subject },
			};
		}

		case "clear": {
			const count = state.tasks.length;
			return {
				state: { tasks: [], nextId: 1 },
				op: { kind: "clear", count },
			};
		}
	}
}

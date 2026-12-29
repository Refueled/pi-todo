import type { Task, TaskStatus } from "../tool/types.ts";

export function getTaskParentId(task: Task): number | undefined {
	return task.parentId;
}

/**
 * Detect whether merging `newBlockedBy` into `taskId`'s `blockedBy` set would
 * introduce a cycle in the dependency graph.
 *
 * Pure of any module state; takes the existing `taskList` and the proposed
 * additions explicitly so the reducer can ask "would this update cycle?"
 * without mutating state first.
 */
export function detectCycle(taskList: readonly Task[], taskId: number, newBlockedBy: readonly number[]): boolean {
	const edges = new Map<number, number[]>();
	for (const t of taskList) {
		if (t.id === taskId) {
			const merged = new Set([...(t.blockedBy ?? []), ...newBlockedBy]);
			edges.set(t.id, [...merged]);
		} else {
			edges.set(t.id, t.blockedBy ? [...t.blockedBy] : []);
		}
	}

	const visiting = new Set<number>();
	const visited = new Set<number>();
	const hasCycleFrom = (node: number): boolean => {
		if (visiting.has(node)) return true;
		if (visited.has(node)) return false;
		visiting.add(node);
		for (const nb of edges.get(node) ?? []) {
			if (hasCycleFrom(nb)) return true;
		}
		visiting.delete(node);
		visited.add(node);
		return false;
	};

	for (const node of edges.keys()) {
		if (hasCycleFrom(node)) return true;
	}
	return false;
}

/**
 * Build the inverse adjacency map: for each task `T`, which other tasks list
 * `T` in their `blockedBy`. Consumed by `selectShowTaskIds` (overlay gating)
 * and the `get` action's "blocks: #x, #y" suffix line.
 */
export function deriveBlocks(taskList: readonly Task[]): Map<number, number[]> {
	const blocks = new Map<number, number[]>();
	for (const t of taskList) {
		for (const dep of t.blockedBy ?? []) {
			const arr = blocks.get(dep) ?? [];
			arr.push(t.id);
			blocks.set(dep, arr);
		}
	}
	return blocks;
}

/**
 * Group tasks by their `parentId`. Excludes deleted children by default so
 * callers see the active hierarchy.
 */
export function deriveChildren(taskList: readonly Task[], options?: { includeDeleted?: boolean }): Map<number, Task[]> {
	const includeDeleted = options?.includeDeleted === true;
	const children = new Map<number, Task[]>();
	for (const t of taskList) {
		if (!includeDeleted && t.status === "deleted") continue;
		const parentId = getTaskParentId(t);
		if (parentId === undefined) continue;
		const arr = children.get(parentId) ?? [];
		arr.push(t);
		children.set(parentId, arr);
	}
	return children;
}

/** Ids of non-deleted direct children for `parentId`. */
export function getActiveChildIds(taskList: readonly Task[], parentId: number): number[] {
	const ids: number[] = [];
	for (const t of taskList) {
		if (t.status !== "deleted" && getTaskParentId(t) === parentId) {
			ids.push(t.id);
		}
	}
	return ids;
}

/** True when `taskId` has at least one non-deleted direct child. */
export function hasActiveChildren(taskList: readonly Task[], taskId: number): boolean {
	for (const t of taskList) {
		if (t.status !== "deleted" && getTaskParentId(t) === taskId) {
			return true;
		}
	}
	return false;
}

/**
 * Derive a parent task's status from its direct children (ignoring deleted):
 * - no non-deleted children → `undefined` (leaf keeps its own status)
 * - all non-deleted children `completed` → `"completed"`
 * - all non-deleted children `pending` → `"pending"`
 * - otherwise (any `in_progress`, or mix of `completed` and `pending`) → `"in_progress"`
 */
export function deriveParentStatus(children: readonly Task[]): TaskStatus | undefined {
	let hasPending = false;
	let hasCompleted = false;
	let hasInProgress = false;
	let count = 0;

	for (const child of children) {
		if (child.status === "deleted") continue;
		count++;
		if (child.status === "pending") hasPending = true;
		else if (child.status === "completed") hasCompleted = true;
		else if (child.status === "in_progress") hasInProgress = true;
	}

	if (count === 0) return undefined;
	if (hasInProgress || (hasPending && hasCompleted)) return "in_progress";
	if (hasCompleted) return "completed";
	return "pending";
}

function reconcileWithDirtySet(taskList: readonly Task[], dirtyIds: ReadonlySet<number> | null): Task[] {
	const indexById = new Map<number, number>();
	const childrenByParent = new Map<number, number[]>();
	for (let i = 0; i < taskList.length; i++) {
		const t = taskList[i];
		indexById.set(t.id, i);
		if (t.status === "deleted") continue;
		const parentId = getTaskParentId(t);
		if (parentId === undefined) continue;
		const arr = childrenByParent.get(parentId) ?? [];
		arr.push(t.id);
		childrenByParent.set(parentId, arr);
	}

	const next = [...taskList];
	let mutated = false;
	const visiting = new Set<number>();
	const resolved = new Set<number>();

	const shouldResolve = (id: number): boolean => dirtyIds === null || dirtyIds.has(id);

	const resolve = (id: number): void => {
		if (resolved.has(id) || visiting.has(id)) return;
		const idx = indexById.get(id);
		if (idx === undefined) return;
		const task = next[idx];
		if (task.status === "deleted") {
			resolved.add(id);
			return;
		}
		const childIds = childrenByParent.get(id);
		if (!childIds?.length) {
			resolved.add(id);
			return;
		}
		visiting.add(id);
		const activeChildren: Task[] = [];
		for (const cid of childIds) {
			if (shouldResolve(cid)) resolve(cid);
			const cIdx = indexById.get(cid);
			if (cIdx !== undefined) activeChildren.push(next[cIdx]);
		}
		visiting.delete(id);
		resolved.add(id);

		const derived = deriveParentStatus(activeChildren);
		if (derived !== undefined && derived !== task.status) {
			next[idx] = { ...task, status: derived };
			mutated = true;
		}
	};

	const targets = dirtyIds ?? new Set(childrenByParent.keys());
	for (const id of targets) {
		resolve(id);
	}

	return mutated ? next : [...taskList];
}

/**
 * Recompute statuses for `startParentIds` and all of their non-deleted
 * ancestors, bottom-up. Deleted tasks are never resurrected. Cycle-safe.
 */
export function reconcileAncestors(taskList: readonly Task[], startParentIds: Iterable<number>): Task[] {
	const indexById = new Map<number, number>();
	for (let i = 0; i < taskList.length; i++) {
		indexById.set(taskList[i].id, i);
	}

	const dirty = new Set<number>();
	const stack = [...startParentIds];
	while (stack.length > 0) {
		const id = stack.pop()!;
		if (dirty.has(id)) continue;
		const idx = indexById.get(id);
		if (idx === undefined) continue;
		dirty.add(id);
		const parentId = getTaskParentId(taskList[idx]);
		if (parentId !== undefined && !dirty.has(parentId)) {
			stack.push(parentId);
		}
	}

	if (dirty.size === 0) return [...taskList];
	return reconcileWithDirtySet(taskList, dirty);
}

/**
 * Recompute statuses for every non-deleted parent task in `taskList` from its
 * non-deleted children, bottom-up. Useful on replay to enforce the derived
 * parent status invariant.
 */
export function reconcileParents(taskList: readonly Task[]): Task[] {
	return reconcileWithDirtySet(taskList, null);
}

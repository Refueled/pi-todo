import type { Task, TaskStatus } from "../tool/types.ts";
import { deriveParentStatus } from "./task-graph.ts";

export interface BranchProgress {
	completed: number;
	total: number;
}

export interface TaskTreeNode {
	task: Task;
	depth: number;
	/** Effective status: derived from non-deleted children for branches, own status for leaves/deleted. */
	effectiveStatus: TaskStatus;
	/** Leaf completion progress for non-deleted branches; `undefined` for leaves and deleted tasks. */
	progress?: BranchProgress;
	/** Raw `parentId` if set on the task. */
	parentId?: number;
	/** Non-deleted direct child IDs (excluding cycle back-edges). */
	childIds: number[];
	/** True when `parentId` is set and the parent is absent (or self) in the input task list. */
	isOrphan: boolean;
	/** Ancestor IDs from outermost root down to immediate parent (excluding self). */
	ancestorIds: number[];
	/** True when the task has no non-deleted children in the input list. */
	isLeaf: boolean;
}

/** True when any task in the list carries a numeric `parentId`. */
export function hasTaskHierarchy(tasks: readonly Task[]): boolean {
	return tasks.some((t) => typeof t.parentId === "number");
}

/**
 * Derive branch status (via `deriveParentStatus`) and leaf progress bottom-up
 * from non-deleted children, then emit all tasks in depth-first pre-order
 * while preserving sibling order.
 *
 * - Orphans (missing/deleted/self parentId) are promoted to roots with `isOrphan: true`.
 * - Cycles are broken deterministically so every task appears exactly once.
 * - Flat lists (no `parentId`) return tasks in original order with `depth: 0`.
 */
export function buildTaskTree(tasks: readonly Task[]): TaskTreeNode[] {
	const byId = new Map<number, Task>();
	for (const task of tasks) {
		byId.set(task.id, task);
	}

	const childrenByParent = new Map<number, Task[]>();
	const naturalRoots: Task[] = [];

	for (const task of tasks) {
		const pid = task.parentId;
		if (pid !== undefined && pid !== task.id && byId.has(pid)) {
			const list = childrenByParent.get(pid);
			if (list) list.push(task);
			else childrenByParent.set(pid, [task]);
		} else {
			naturalRoots.push(task);
		}
	}

	interface DerivedInfo {
		effectiveStatus: TaskStatus;
		completedLeaves: number;
		totalLeaves: number;
		childIds: number[];
	}

	const derivedCache = new Map<number, DerivedInfo>();
	const deriving = new Set<number>();

	const derive = (task: Task): DerivedInfo => {
		const cached = derivedCache.get(task.id);
		if (cached) return cached;
		if (task.status === "deleted") {
			const info: DerivedInfo = {
				effectiveStatus: "deleted",
				completedLeaves: 0,
				totalLeaves: 0,
				childIds: [],
			};
			derivedCache.set(task.id, info);
			return info;
		}

		deriving.add(task.id);
		const derivedChildren: Task[] = [];
		const childIds: number[] = [];
		let completedLeaves = 0;
		let totalLeaves = 0;
		for (const child of childrenByParent.get(task.id) ?? []) {
			if (child.status === "deleted" || deriving.has(child.id)) continue;
			const childInfo = derive(child);
			childIds.push(child.id);
			derivedChildren.push({ ...child, status: childInfo.effectiveStatus });
			completedLeaves += childInfo.completedLeaves;
			totalLeaves += childInfo.totalLeaves;
		}
		deriving.delete(task.id);

		const derivedStatus = deriveParentStatus(derivedChildren);
		const info: DerivedInfo =
			derivedStatus === undefined
				? {
						effectiveStatus: task.status,
						completedLeaves: task.status === "completed" ? 1 : 0,
						totalLeaves: 1,
						childIds: [],
					}
				: {
						effectiveStatus: derivedStatus,
						completedLeaves,
						totalLeaves,
						childIds,
					};
		derivedCache.set(task.id, info);
		return info;
	};

	const result: TaskTreeNode[] = [];
	const visited = new Set<number>();

	const visit = (task: Task, depth: number, ancestorIds: number[]): void => {
		if (visited.has(task.id)) return;
		visited.add(task.id);

		const pid = task.parentId;
		const isOrphan = pid !== undefined && (pid === task.id || !byId.has(pid));
		const info = derive(task);

		result.push({
			task,
			depth,
			effectiveStatus: info.effectiveStatus,
			...(info.childIds.length > 0
				? { progress: { completed: info.completedLeaves, total: info.totalLeaves } }
				: {}),
			...(pid !== undefined ? { parentId: pid } : {}),
			childIds: info.childIds,
			isOrphan,
			ancestorIds,
			isLeaf: info.childIds.length === 0,
		});

		const nextAncestors = [...ancestorIds, task.id];
		for (const child of childrenByParent.get(task.id) ?? []) {
			visit(child, depth + 1, nextAncestors);
		}
	};

	for (const root of naturalRoots) {
		visit(root, 0, []);
	}
	// Fallback pass for pure cycles where no node lacks an in-list parent.
	for (const task of tasks) {
		if (!visited.has(task.id)) {
			visit(task, 0, []);
		}
	}

	return result;
}

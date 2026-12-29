import { createMockCtx, createMockPi } from "../test/pi.ts";
import { describe, expect, it } from "vitest";
import { registerTodoTool } from "../todo.ts";
import { runPlan } from "./plan.ts";
import type { TaskDetails } from "./types.ts";

const empty = { tasks: [], nextId: 1 };
const markdown =
	"1. Improve latency\r\n  - [X] Profile\n  - Optimize\n    * [~] Reduce allocations\n    + [ ] Compare\n\n2. Document";
const plan = runPlan(empty, { action: "create", markdown });

describe("one-call planning", () => {
	it("persists a complete tree in one entry, including the active leaf", async () => {
		const { pi, captured } = createMockPi();
		registerTodoTool(pi);
		const tool = captured.tools.get("todo")!;
		const result = await tool.execute?.(
			"test",
			{ action: "create", markdown } as never,
			undefined as never,
			undefined as never,
			createMockCtx() as never,
		);
		expect(captured.entries).toHaveLength(1);
		expect(captured.entries[0].data).toEqual(result?.details);
		expect((result!.details as TaskDetails).tasks.map((t) => [t.id, t.parentId, t.status])).toEqual([
			[1, undefined, "in_progress"],
			[2, 1, "completed"],
			[3, 1, "in_progress"],
			[4, 3, "in_progress"],
			[5, 3, "pending"],
			[6, undefined, "pending"],
		]);
		expect(plan.result.content[0].text).toContain("Reduce allocations (in_progress)");
	});
	it("adds a subtree under an existing goal and reopens ancestors", () => {
		const root = runPlan(empty, { action: "create", subject: "Tune", status: "completed" });
		const sub = runPlan(root.state, {
			action: "create",
			parentId: 1,
			markdown: "- Retry\n\t- [~] Measure\n- Validate",
		});
		expect(sub.state.tasks.map((t) => t.parentId)).toEqual([undefined, 1, 2, 1]);
		expect(sub.state.tasks[0].status).toBe("in_progress");
		expect(root.state.tasks[0].status).toBe("completed");
	});
	it.each(["", "- good\nnot a task", "- good\n- [ ]", "- a\n    - b\n  - c", "- [?] huh"])(
		"rolls back invalid markdown %j",
		(input) => {
			const failure = runPlan(plan.state, { action: "create", markdown: input });
			expect(failure.result.details.error).toBeTruthy();
			expect(failure.state).toBe(plan.state);
			expect(failure.changed).toBe(false);
		},
	);
	it("rejects competing inputs and unknown parents", () => {
		for (const args of [{ subject: "also" }, { parentId: 99 }, { tasks: [] }])
			expect(runPlan(empty, { action: "create", markdown, ...args }).changed).toBe(false);
	});
	it("advances leaves atomically, including rollback on a later invalid id", () => {
		const done = { id: 4, status: "completed" } as const;
		const advance = runPlan(plan.state, { action: "update", updates: [done, { id: 5, status: "in_progress" }] });
		expect(advance.state.tasks.slice(3, 5).map((t) => t.status)).toEqual(["completed", "in_progress"]);
		const failed = runPlan(plan.state, { action: "update", updates: [done, { id: 99, status: "in_progress" }] });
		expect(failed.state).toBe(plan.state);
		expect(failed.changed).toBe(false);
		expect(failed.state.tasks[3].status).toBe("in_progress");
	});
});

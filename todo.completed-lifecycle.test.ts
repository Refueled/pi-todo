import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createMockCtx, createMockPi, createMockUI } from "./test/pi.ts";
import { describe, expect, it, vi } from "vitest";
import registerTodo from "./index.ts";
import { commitState, getRenderState, setActiveRenderSession } from "./state/store.ts";
import { makeCustomEntry } from "./test/session.ts";
import { STATE_ENTRY_TYPE } from "./tool/types.ts";
import { TodoOverlay } from "./todo-overlay.ts";

const theme = {
	fg: (_color: string, text: string) => text,
	strikethrough: (text: string) => text,
};

function mount(ui: ExtensionUIContext) {
	const setWidget = ui.setWidget as ReturnType<typeof vi.fn>;
	const factory = setWidget.mock.calls[0][1] as (
		tui: { requestRender: () => void },
		factoryTheme: typeof theme,
	) => { render: (width: number) => string[] };
	return factory({ requestRender: vi.fn() }, theme);
}

async function completedParent() {
	const { pi, captured } = createMockPi();
	registerTodo(pi);
	const parent = createMockCtx({ hasUI: true, sessionId: "parent" });
	const emit = async (name: string, ctx = parent) => {
		for (const handler of captured.events.get(name) ?? []) {
			await handler({} as never, ctx as never);
		}
	};
	await emit("session_start");
	const tool = captured.tools.get("todo")!;
	for (const params of [
		{ action: "create", subject: "finished parent task" },
		{ action: "update", id: 1, status: "completed" },
	]) {
		await tool.execute?.("tc", params as never, undefined as never, undefined as never, parent);
	}
	for (const handler of captured.events.get("tool_execution_end") ?? []) {
		await handler({ toolName: "todo", isError: false } as never, parent as never);
	}
	const widget = mount(parent.ui);
	expect(widget.render(100).join("\n")).toContain("finished parent task");
	return { emit, parent, widget };
}

describe("completed todo visibility", () => {
	it("unmounts only on foreground settlement and keeps history available", async () => {
		const { emit, parent, widget } = await completedParent();
		await emit("agent_end");
		await emit("agent_settled", createMockCtx({ hasUI: true, sessionId: "child" }));
		expect(widget.render(100).join("\n")).toContain("finished parent task");
		await emit("agent_settled");
		expect(parent.ui.setWidget).toHaveBeenLastCalledWith("rpiv-todos", undefined);
		expect(widget.render(100)).toEqual([]);
		expect(getRenderState().tasks[0].status).toBe("completed");
	});

	it("keeps unfinished work on settlement and retires even unpainted completions next run", async () => {
		const { emit, widget, parent } = await completedParent();
		commitState("parent", {
			tasks: [
				...getRenderState().tasks,
				{ id: 2, subject: "never painted", status: "completed" },
				{ id: 3, subject: "open", status: "pending" },
			],
			nextId: 4,
		});
		await emit("agent_settled");
		expect(parent.ui.setWidget).toHaveBeenCalledTimes(1);
		await emit("agent_start");
		expect(widget.render(100)).toEqual(["● Todos (0/1)", "└─ ○ open", ""]);
	});

	it.each(["session_start", "session_compact", "session_tree"])(
		"%s does not inflate the next plan with completed history",
		async (event) => {
			const { pi, captured } = createMockPi();
			registerTodo(pi);
			const tasks = Array.from({ length: 67 }, (_, i) => ({ id: i + 1, subject: `old ${i}`, status: "completed" }));
			const branch = [makeCustomEntry(STATE_ENTRY_TYPE, { tasks, nextId: 68 })];
			const ctx = createMockCtx({ hasUI: true, sessionId: "parent", branch });
			async function emit(name: string) {
				for (const handler of captured.events.get(name) ?? [])
					await handler({ toolName: "todo" } as never, ctx as never);
			}
			await emit("session_start");
			expect(ctx.ui.setWidget).not.toHaveBeenCalled();
			await captured.tools
				.get("todo")!
				.execute?.(
					"tc",
					{ action: "create", markdown: "- New goal\n  - [~] A\n  - B\n  - C\n  - D" } as never,
					undefined as never,
					undefined as never,
					ctx,
				);
			await emit("tool_execution_end");
			const widget = mount(ctx.ui);
			branch.push(makeCustomEntry(STATE_ENTRY_TYPE, getRenderState()));
			await emit(event);
			const output = widget.render(120).join("\n");
			expect(output).toContain("Todos (0/4)");
			expect(output).toContain("New goal [0/4]");
			expect(output).not.toMatch(/old |more/);
		},
	);
	it("hides displayed completions when the foreground session starts its next agent run", async () => {
		const { emit, widget } = await completedParent();
		await emit("agent_start");
		expect(widget.render(100)).toEqual([]);
	});

	it("does not let a child session's agent start hide foreground completions", async () => {
		const { emit, widget } = await completedParent();
		const child = createMockCtx({ hasUI: true, sessionId: "child" });
		await emit("agent_start", child);
		expect(widget.render(100).join("\n")).toContain("finished parent task");
		await emit("agent_start");
		expect(widget.render(100)).toEqual([]);
	});

	it("unregisters the panel when its last displayed completion is hidden", () => {
		setActiveRenderSession("parent");
		commitState("parent", {
			tasks: [{ id: 1, subject: "finished", status: "completed" }],
			nextId: 2,
		});
		const overlay = new TodoOverlay();
		const ui = createMockUI() as unknown as ExtensionUIContext;
		overlay.setUICtx(ui);
		overlay.update();
		mount(ui).render(100);
		overlay.hideCompletedTasksFromPreviousTurn();
		expect(overlay.isRegistered()).toBe(false);
		expect(ui.setWidget).toHaveBeenLastCalledWith("rpiv-todos", undefined);
	});
});

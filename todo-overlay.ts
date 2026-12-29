/**
 * todo-overlay.ts — Persistent widget showing todo list above the editor.
 *
 * Lifecycle controller for Pi's `setWidget` contract: factory-form
 * registration in widgetContainerAbove, register-once + requestRender()
 * refresh, configurable collapse-not-scroll (default 12 content rows via
 * getMaxWidgetLines(); plus a trailing spacer row so the widget renders up
 * to 13 lines), Pi tool-output expansion awareness, auto-hide when empty, off when
 * getMaxWidgetLines() is 0.
 *
 * Reads live state via `getRenderState()` (the ctx-less foreground slot) at render
 * time — NEVER `replayFromBranch` from `tool_execution_end` (branch is stale;
 * `message_end` runs after).
 */

import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import { COLLAPSE_KEY_OFF, getMaxWidgetLines, resolveCollapseKey } from "./config.ts";
import { formatStatusLabel, t } from "./state/i18n-bridge.ts";
import { selectHasActive, selectOverlayLayout, selectShowTaskIds, selectTodoCounts } from "./state/selectors.ts";
import { getRenderState } from "./state/store.ts";
import { buildTaskTree, hasTaskHierarchy, type TaskTreeNode } from "./state/tree.ts";
import { formatOverlayTaskLine } from "./view/format.ts";

const WIDGET_KEY = "rpiv-todos";

/** Local row index of the heading inside the rendered widget. */
const HEADING_ROW = 0;

// English fallbacks for localized overlay chrome strings.
const OVERLAY_HEADING = "Todos";
const OVERLAY_MORE = "more";
const OVERLAY_EXPAND_HINT = "{key} to expand";
const OVERLAY_COLLAPSED = "collapsed";

interface HierarchicalOverlayLayout {
	visible: readonly TaskTreeNode[];
	hiddenCompleted: number;
	truncatedTail: number;
}

/**
 * Budget layout for hierarchical trees. Reserves a slot for the overflow
 * summary row when `nodes.length > budget`, then prioritizes:
 * 1. Active (`in_progress`) leaves so the running task is always visible.
 * 2. Their visible ancestors (nearest parent upward, round-robin across leaves).
 * 3. Remaining non-completed nodes in depth-first order.
 * 4. Completed nodes in depth-first order.
 */
function selectHierarchicalOverlayLayout(nodes: readonly TaskTreeNode[], budget: number): HierarchicalOverlayLayout {
	if (nodes.length <= budget) {
		return { visible: nodes, hiddenCompleted: 0, truncatedTail: 0 };
	}

	const innerBudget = Math.max(0, budget - 1);
	const keptIds = new Set<number>();
	const byId = new Map<number, TaskTreeNode>();
	for (const node of nodes) byId.set(node.task.id, node);

	const activeLeaves = nodes.filter((n) => n.isLeaf && n.effectiveStatus === "in_progress");
	for (const leaf of activeLeaves) {
		if (keptIds.size >= innerBudget) break;
		keptIds.add(leaf.task.id);
	}

	// Keep ancestors of kept active leaves, nearest parent first, fair across leaves.
	const maxAncestorLen = activeLeaves.reduce((m, leaf) => Math.max(m, leaf.ancestorIds.length), 0);
	for (let step = 0; step < maxAncestorLen && keptIds.size < innerBudget; step++) {
		for (const leaf of activeLeaves) {
			if (keptIds.size >= innerBudget) break;
			if (!keptIds.has(leaf.task.id)) continue;
			const idx = leaf.ancestorIds.length - 1 - step;
			if (idx < 0) continue;
			const aid = leaf.ancestorIds[idx];
			if (byId.has(aid)) keptIds.add(aid);
		}
	}

	for (const node of nodes) {
		if (keptIds.size >= innerBudget) break;
		if (node.effectiveStatus !== "completed") keptIds.add(node.task.id);
	}

	for (const node of nodes) {
		if (keptIds.size >= innerBudget) break;
		if (node.effectiveStatus === "completed") keptIds.add(node.task.id);
	}

	const visible = nodes.filter((n) => keptIds.has(n.task.id));
	let hiddenCompleted = 0;
	let truncatedTail = 0;
	for (const node of nodes) {
		if (keptIds.has(node.task.id)) continue;
		if (node.effectiveStatus === "completed") hiddenCompleted++;
		else truncatedTail++;
	}
	return { visible, hiddenCompleted, truncatedTail };
}

/** Draw only visible ancestry: a clipped parent must not leave a dangling guide. */
function treePrefixes({ visible, hiddenCompleted, truncatedTail }: HierarchicalOverlayLayout): string[] {
	const ids = new Set(visible.map((node) => node.task.id));
	const parents = visible.map((node) => node.ancestorIds.findLast((id) => ids.has(id)));
	const lastChild = new Map<number | undefined, number>();
	for (const [i, node] of visible.entries()) lastChild.set(parents[i], node.task.id);
	// The overflow summary, when present, is the final child of the heading.
	if (hiddenCompleted || truncatedTail) lastChild.delete(undefined);
	const singleRoot = lastChild.get(undefined) === visible[0]?.task.id;
	const guides = new Map<number, string>();
	return visible.map((node, i) => {
		const parent = parents[i];
		if (parent === undefined && singleRoot) return "";
		const indent = parent === undefined ? "" : guides.get(parent) ?? "";
		const last = lastChild.get(parent) === node.task.id;
		guides.set(node.task.id, indent + (last ? "   " : "│  "));
		return indent + (last ? "└─ " : "├─ ");
	});
}

export class TodoOverlay {
	private uiCtx: ExtensionUIContext | undefined;
	private widgetRegistered = false;
	private tui: TUI | undefined;
	private completedTaskIdsPendingHide = new Set<number>();
	private hiddenCompletedTaskIds = new Set<number>();
	private lastNextId: number | undefined;
	private collapsed = false;

	setUICtx(ctx: ExtensionUIContext): void {
		// Identity-compare so repeat session_start handlers are idempotent;
		// on identity change (/reload) invalidate so update() re-registers.
		if (ctx !== this.uiCtx) {
			this.uiCtx = ctx;
			this.widgetRegistered = false;
			this.tui = undefined;
		}
	}

	update(): void {
		if (!this.uiCtx) return;
		const snapshot = this.getSnapshot();
		const visible = this.selectOverlayNodes(snapshot);

		if (visible.length === 0) {
			if (this.widgetRegistered) {
				this.uiCtx.setWidget(WIDGET_KEY, undefined);
				this.widgetRegistered = false;
				this.tui = undefined;
			}
			return;
		}

		if (!this.widgetRegistered) {
			this.uiCtx.setWidget(
				WIDGET_KEY,
				(tui, factoryTheme) => {
					this.tui = tui;
					return {
						render: (width: number) => this.renderWidget(this.uiCtx?.theme ?? factoryTheme, width),
						invalidate: () => {
							// No rendered strings are cached. Pi invalidates on theme changes;
							// the next render reads uiCtx.theme.
						},
						handleMouse: (event: TuiMouseEvent) => this.handleHeadingClick(event),
					};
				},
				{ placement: "aboveEditor" },
			);
			this.widgetRegistered = true;
		} else {
			this.tui?.requestRender();
		}
	}

	/** Toggle the panel from a click on the heading row.
	 *
	 * Only an unmodified left click counts: task rows keep their own meaning (and
	 * there is no per-task action yet), while modified clicks, drags, wheels and
	 * press/release events stay available to the transcript's selection, scrolling
	 * and app-level bindings. The heading renders in both states, so the same row
	 * collapses and expands. Hosts without mouse dispatch never call this and keep
	 * the keyboard-only behavior. */
	private handleHeadingClick(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (event.shift || event.alt || event.ctrl) return undefined;
		if (event.y !== HEADING_ROW) return undefined;
		this.toggleCollapse();
		return { handled: true };
	}

	resetCompletedDisplayState(): void {
		this.completedTaskIdsPendingHide.clear();
		this.hiddenCompletedTaskIds.clear();
		this.lastNextId = undefined;
	}

	hideCompletedTasksFromPreviousTurn(): void {
		if (this.completedTaskIdsPendingHide.size === 0) return;
		for (const taskId of this.completedTaskIdsPendingHide) {
			this.hiddenCompletedTaskIds.add(taskId);
		}
		this.completedTaskIdsPendingHide.clear();
		// update(), not a bare repaint: hiding the last row must unregister the widget.
		this.update();
	}

	toggleCollapse(): void {
		this.collapsed = !this.collapsed;
		// Forced full redraw on the collapsed↔expanded height step, mirroring the
		// lane-dock's requestRender(shapeChanged); distinct from the non-forced
		// requestRender() refresh paths in update()/hideCompletedTasksFromPreviousTurn().
		this.tui?.requestRender(true);
	}

	isRegistered(): boolean {
		return this.widgetRegistered;
	}

	private getSnapshot() {
		const state = getRenderState();
		if (this.lastNextId !== undefined && state.nextId < this.lastNextId) {
			this.resetCompletedDisplayState();
		}
		this.lastNextId = state.nextId;
		const nonDeleted = state.tasks.filter((task) => task.status !== "deleted");
		const treeNodes = buildTaskTree(nonDeleted);
		const completedTaskIds = new Set(
			treeNodes.filter((node) => node.effectiveStatus === "completed").map((node) => node.task.id),
		);
		for (const taskId of this.completedTaskIdsPendingHide) {
			if (!completedTaskIds.has(taskId)) this.completedTaskIdsPendingHide.delete(taskId);
		}
		for (const taskId of this.hiddenCompletedTaskIds) {
			if (!completedTaskIds.has(taskId)) this.hiddenCompletedTaskIds.delete(taskId);
		}
		return { nonDeleted, treeNodes, nextId: state.nextId };
	}

	private selectOverlayNodes(snapshot: ReturnType<TodoOverlay["getSnapshot"]>): readonly TaskTreeNode[] {
		return snapshot.treeNodes.filter(
			(node) => !(node.effectiveStatus === "completed" && this.hiddenCompletedTaskIds.has(node.task.id)),
		);
	}

	private renderWidget(theme: Theme, width: number): string[] {
		// maxWidgetLines 0 turns the overlay off. Like the collapsed view below, return
		// before the completed-display tracking: a task that is never shown must not be
		// queued for hide.
		const maxWidgetLines = getMaxWidgetLines();
		if (maxWidgetLines === 0) return [];

		const snapshot = this.getSnapshot();
		const overlayNodes = this.selectOverlayNodes(snapshot);
		if (overlayNodes.length === 0) return [];

		const hierarchical = hasTaskHierarchy(snapshot.nonDeleted);
		const overlayTasks = overlayNodes.map((n) => n.task);
		const overlayState = { tasks: overlayTasks, nextId: snapshot.nextId };
		const truncate = (line: string): string => truncateToWidth(line, width, "…");

		let completedCount: number;
		let totalCount: number;
		let hasActive: boolean;
		let showIds: boolean;
		if (hierarchical) {
			const leafNodes = overlayNodes.filter((n) => n.isLeaf);
			const counted = leafNodes.length > 0 ? leafNodes : overlayNodes;
			totalCount = counted.length;
			completedCount = counted.filter((n) => n.effectiveStatus === "completed").length;
			hasActive = overlayNodes.some((n) => n.effectiveStatus === "in_progress" || n.effectiveStatus === "pending");
			showIds = selectShowTaskIds(overlayState) || overlayNodes.some((n) => n.isOrphan);
		} else {
			const counts = selectTodoCounts(overlayState);
			completedCount = counts.completed;
			totalCount = counts.total;
			hasActive = selectHasActive(overlayState);
			showIds = selectShowTaskIds(overlayState);
		}

		const headingColor = hasActive ? "accent" : "dim";
		const headingIcon = hasActive ? "●" : "○";
		const headingText = `${t("overlay.heading", OVERLAY_HEADING)} (${completedCount}/${totalCount})`;
		const heading = truncate(`${theme.fg(headingColor, headingIcon)} ${theme.fg(headingColor, headingText)}`);

		// Collapsed view: just the heading + a dim "└─" expand hint, then the
		// trailing spacer. Short-circuit before the budget math and the completed-
		// display tracking — nothing is shown to track, and skipping the tracking
		// when nothing is rendered is correctness, not optimization. The hint splices
		// the resolved key into the {key} placeholder (per-render, like the row
		// budget); a config edit needs /reload to re-bind the actual shortcut. The
		// "off" sentinel is reachable here mid-session (config edited after the
		// shortcut was bound and the overlay collapsed) — render a static collapsed
		// label instead of splicing the sentinel into the placeholder.
		if (this.collapsed) {
			const key = resolveCollapseKey();
			const hint =
				key === COLLAPSE_KEY_OFF
					? t("overlay.collapsed", OVERLAY_COLLAPSED)
					: t("overlay.expandHint", OVERLAY_EXPAND_HINT).replace("{key}", key);
			return this.withTrailingSpacer([heading, truncate(`${theme.fg("dim", "└─")} ${theme.fg("dim", hint)}`)]);
		}

		const lines: string[] = [heading];
		// Budget for content rows (heading + tasks/summary). The rendered widget is
		// one line taller — withTrailingSpacer() appends a blank row below the panel.
		// Pi's global tool-output expansion mode is read on every render so its
		// expand/collapse shortcut also expands this live widget. Optional chaining
		// preserves compatibility with hosts predating getToolsExpanded().
		const bodyBudget = this.uiCtx?.getToolsExpanded?.() === true ? overlayNodes.length : maxWidgetLines - 1;
		let hiddenCompleted: number;
		let truncatedTail: number;
		if (hierarchical) {
			const layout = selectHierarchicalOverlayLayout(overlayNodes, bodyBudget);
			hiddenCompleted = layout.hiddenCompleted;
			truncatedTail = layout.truncatedTail;
			const prefixes = treePrefixes(layout);
			for (const [i, node] of layout.visible.entries()) {
				lines.push(
					truncate(
						`${theme.fg("dim", prefixes[i])}${formatOverlayTaskLine(node.task, theme, showIds, {
							status: node.effectiveStatus,
							progress: node.progress,
							isOrphanParentId: node.isOrphan ? node.parentId : undefined,
						})}`,
					),
				);
			}
		} else {
			const layout = selectOverlayLayout(overlayState, bodyBudget);
			hiddenCompleted = layout.hiddenCompleted;
			truncatedTail = layout.truncatedTail;
			for (const task of layout.visible) {
				lines.push(truncate(`${theme.fg("dim", "├─")} ${formatOverlayTaskLine(task, theme, showIds)}`));
			}
		}

		const newlyDisplayedCompletedTaskIds = overlayNodes
			.filter(
				(node) =>
					node.effectiveStatus === "completed" &&
					!this.completedTaskIdsPendingHide.has(node.task.id) &&
					!this.hiddenCompletedTaskIds.has(node.task.id),
			)
			.map((node) => node.task.id);
		for (const taskId of newlyDisplayedCompletedTaskIds) {
			this.completedTaskIdsPendingHide.add(taskId);
		}

		if (hiddenCompleted === 0 && truncatedTail === 0) {
			const last = lines.length - 1;
			if (!hierarchical) lines[last] = lines[last].replace("├─", "└─");
			return this.withTrailingSpacer(lines);
		}

		const totalHidden = hiddenCompleted + truncatedTail;
		const overflowParts: string[] = [];
		if (hiddenCompleted > 0) overflowParts.push(`${hiddenCompleted} ${formatStatusLabel("completed")}`);
		if (truncatedTail > 0) overflowParts.push(`${truncatedTail} ${formatStatusLabel("pending")}`);
		const more = t("overlay.more", OVERLAY_MORE);
		const summary =
			overflowParts.length > 0 ? `+${totalHidden} ${more} (${overflowParts.join(", ")})` : `+${totalHidden} ${more}`;
		lines.push(truncate(`${theme.fg("dim", "└─")} ${theme.fg("dim", summary)}`));
		return this.withTrailingSpacer(lines);
	}

	/**
	 * Append a trailing blank line so the overlay isn't flush against the
	 * editor box. Pi's host adds a leading spacer above the widget but none
	 * below, which leaves the last "└─" row (or the "+N more" summary) glued
	 * to the input box. The empty string gives the "Todos" panel a little
	 * breathing room.
	 */
	private withTrailingSpacer(lines: string[]): string[] {
		if (lines.length === 0) return lines;
		lines.push("");
		return lines;
	}

	dispose(): void {
		if (this.uiCtx) this.uiCtx.setWidget(WIDGET_KEY, undefined);
		this.widgetRegistered = false;
		this.tui = undefined;
		this.uiCtx = undefined;
		this.collapsed = false;
		this.resetCompletedDisplayState();
	}
}

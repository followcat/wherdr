// The one rule for a coordinator at work or needing the user (coordinatorActive), read by its
// row's chips (app/utils/coordinatorChips.ts) and by "Show" on the Coordinators header
// (CoordinatorsSection.vue): which coordinators, and which members of a workspace, each option keeps.
import type { WorkCounts } from './coordinator'

// Widest to narrowest. all: every one; active: the running ones, and those of working;
// working: those coordinatorActive keeps.
export type CoordinatorShow = 'all' | 'active' | 'working'

// What the client sees live. status: its agent's pane state, none while stopped or offline;
// working, waiting: its project's task counts (a workspace's: its members' too, the server's, read
// every 30 s); chips: its live task agents that work or wait for the user (before the next counts).
export interface ActivityState { status?: string, working?: number, waiting?: number, chips?: number }

// Active: its agent works or waits for the user (blocked), or a task of its project works or waits for the user.
export const coordinatorActive = (s: ActivityState) =>
  s.status === 'working' || s.status === 'blocked' || !!s.working || !!s.waiting || !!s.chips

// running: the coordinator has its terminal (not stopped, not "not started").
export const coordinatorShown = (show: CoordinatorShow, s: ActivityState & { running: boolean }) =>
  show === 'all' || (show === 'active' && s.running) || coordinatorActive(s)

// A workspace's member has no coordinator of its own: its tasks (atWork: the projects whose live task
// agents work or wait), or its workspace's coordinator running.
export const memberShown = (show: CoordinatorShow, m: { key: string } & WorkCounts, live: { running: boolean, atWork: ReadonlySet<string> }) =>
  show === 'all' || (show === 'active' && live.running)
  || coordinatorActive({ working: m.working, waiting: m.waiting.length, chips: live.atWork.has(m.key) ? 1 : 0 })

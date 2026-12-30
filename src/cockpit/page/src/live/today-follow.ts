// When the list of tasks changes, does the open Today window write itself again from it?
export interface TodayState {
  /** A Today window is on the screen (not on its way out). */
  open: boolean;
  /** It shows the owner's own tasks (it has "Add a task" and "All tasks"), not a day the core answered with. */
  own: boolean;
  /** The cockpit talks to a real core (not the demo). */
  live: boolean;
  /** That core is connected. */
  online: boolean;
}

export function todayFollowsTasks({ open, own, live, online }: TodayState): boolean {
  // Its own tasks: always. A day the connected core answered with is the core's to change.
  return open && (own || !(live && online));
}

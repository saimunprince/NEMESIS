/**
 * The app's own drop-down (components/Select.tsx) keeps its choices out of the page until it is
 * opened. Each one leaves a handle here, by its button, so the code that reads and operates the
 * interface (services/appControl.ts) can see the choices and pick one without opening it.
 */
export interface ListChoice {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface ListHandle {
  /** The value shown now. */
  value: () => string;
  choices: () => readonly ListChoice[];
  /** Picks a choice the way the user would; false when there is no such choice or it is disabled. */
  choose: (value: string) => boolean;
}

const handles = new WeakMap<Element, ListHandle>();

/** @returns a function that takes the handle away again. */
export function registerList(el: Element, handle: ListHandle): () => void {
  handles.set(el, handle);
  return () => {
    if (handles.get(el) === handle) handles.delete(el);
  };
}

export const listHandle = (el: Element | null | undefined): ListHandle | undefined => (el ? handles.get(el) : undefined);

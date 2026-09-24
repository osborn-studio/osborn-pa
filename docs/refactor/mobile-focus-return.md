# Mobile navigation focus at breakpoint changes

The browser can close More before ResizeObserver commits the desktop breakpoint. The close handler correctly returns focus to the still-visible mobile trigger, but that trigger is then hidden. ResizableShell now moves focus from its mobile navigation into the main region before hiding that navigation. Focus inside an open native dialog is left alone; its close handler returns to main after the trigger is hidden.

The regression test covers both event orderings. The close-first case failed before the fix. Component tests are jsdom evidence; the actual local browser stress probe and headed sidebar suite are separate acceptance gates. Existing business children and auth behavior are unchanged.

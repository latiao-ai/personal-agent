import { useCallback, useEffect, useState, type CompositionEvent, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";

export const NO_AUTOFILL_PASSWORD_PROPS = {
  autoComplete: "new-password",
  "data-lpignore": "true",
  "data-1p-ignore": "",
  "data-bwignore": "true",
} as const;

export interface SearchInputGuardOptions {
  autoFocus?: boolean;
  onFocus?: (event: FocusEvent<HTMLInputElement>) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLInputElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  onCompositionStart?: (event: CompositionEvent<HTMLInputElement>) => void;
}

/**
 * Chromium ignores `autocomplete="off"` and pairs nearby non-password inputs
 * with any `<input type="password">` in the DOM (such as API key fields) to
 * autofill saved usernames. Keeping search inputs `readOnly` until user
 * interaction — and re-locking when blurred empty — blocks background autofill
 * even when password fields mount later in another panel.
 */
export function useSearchInputGuard(options?: SearchInputGuardOptions) {
  const autoFocus = options?.autoFocus === true;
  const onFocusProp = options?.onFocus;
  const onBlurProp = options?.onBlur;
  const onPointerDownProp = options?.onPointerDown;
  const onKeyDownProp = options?.onKeyDown;
  const onCompositionStartProp = options?.onCompositionStart;

  const [editable, setEditable] = useState(false);

  useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => setEditable(true), 150);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  const unlock = useCallback((element: HTMLInputElement) => {
    if (element.readOnly) element.readOnly = false;
    setEditable(true);
  }, []);

  const onPointerDown = useCallback((event: PointerEvent<HTMLInputElement>) => {
    unlock(event.currentTarget);
    onPointerDownProp?.(event);
  }, [unlock, onPointerDownProp]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    unlock(event.currentTarget);
    onKeyDownProp?.(event);
  }, [unlock, onKeyDownProp]);

  const onCompositionStart = useCallback((event: CompositionEvent<HTMLInputElement>) => {
    unlock(event.currentTarget);
    onCompositionStartProp?.(event);
  }, [unlock, onCompositionStartProp]);

  const onFocus = useCallback((event: FocusEvent<HTMLInputElement>) => {
    if (!autoFocus) unlock(event.currentTarget);
    onFocusProp?.(event);
  }, [autoFocus, unlock, onFocusProp]);

  const onBlur = useCallback((event: FocusEvent<HTMLInputElement>) => {
    if (!event.currentTarget.value) {
      event.currentTarget.readOnly = true;
      setEditable(false);
    }
    onBlurProp?.(event);
  }, [onBlurProp]);

  return {
    type: "search" as const,
    autoComplete: "off" as const,
    autoCorrect: "off" as const,
    autoCapitalize: "none" as const,
    spellCheck: false,
    "data-lpignore": "true",
    "data-1p-ignore": "",
    "data-bwignore": "true",
    "data-form-type": "other",
    readOnly: !editable,
    onPointerDown,
    onKeyDown,
    onCompositionStart,
    onFocus,
    onBlur,
  };
}

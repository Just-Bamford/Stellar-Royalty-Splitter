import {
  useCallback,
  useRef,
  type KeyboardEventHandler,
} from "react";

export function useKeyboardMenu(
  isOpen: boolean,
  setOpen: (open: boolean) => void,
  itemSelector = '[role="menuitem"]',
) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const focusItem = useCallback(
    (position: "first" | "last") => {
      requestAnimationFrame(() => {
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLElement>(itemSelector) ?? [],
        ).filter((item) => !item.hasAttribute("disabled"));

        const item =
          position === "first" ? items[0] : items[items.length - 1];
        item?.focus();
      });
    },
    [itemSelector],
  );

  const onTriggerKeyDown: KeyboardEventHandler<HTMLButtonElement> =
    useCallback(
      (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
          focusItem(event.key === "ArrowDown" ? "first" : "last");
        } else if (event.key === "Escape" && isOpen) {
          event.preventDefault();
          setOpen(false);
        }
      },
      [focusItem, isOpen, setOpen],
    );

  const onMenuKeyDown: KeyboardEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }

      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }

      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>(itemSelector) ?? [],
      ).filter((item) => !item.hasAttribute("disabled"));
      if (items.length === 0) return;

      event.preventDefault();
      const currentIndex = items.indexOf(
        document.activeElement as HTMLElement,
      );
      let nextIndex = currentIndex;

      if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = items.length - 1;
      else if (event.key === "ArrowDown") {
        nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
      } else {
        nextIndex =
          currentIndex < 0
            ? items.length - 1
            : (currentIndex - 1 + items.length) % items.length;
      }

      items[nextIndex]?.focus();
    },
    [itemSelector, setOpen],
  );

  return {
    triggerRef,
    menuRef,
    onTriggerKeyDown,
    onMenuKeyDown,
  };
}

import { useEffect, useState } from "react";
import { modRuntime } from "../kernel/runtime";
import { useMods } from "../stores/useMods";

export type ModSlotName = "statusbar" | "chat.header" | "chat.footer";

/**
 * Renders text produced by Mod `ui.render` hooks for the given slot.
 * Re-evaluates whenever the set of loaded mods changes.
 */
export function ModSlot({ slot, className }: { slot: ModSlotName; className?: string }) {
  const loadedIds = useMods((s) => s.loadedIds);
  const signature = useMods((s) => s.signature);
  const [text, setText] = useState("");

  useEffect(() => {
    let alive = true;
    if (loadedIds.length === 0) {
      setText("");
      return;
    }
    void modRuntime
      .runEvent<{ text?: string }>("ui.render", { slot, text: "" })
      .then((r) => {
        if (!alive) return;
        const next = typeof r?.text === "string" ? r.text.trim() : "";
        setText(next.slice(0, 500));
      })
      .catch(() => {
        if (alive) setText("");
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot, signature, loadedIds.join(",")]);

  if (!text) return null;
  return (
    <span className={className} data-mod-slot={slot} title={`由 Mod 通过 ui.render(${slot}) 渲染`}>
      {text}
    </span>
  );
}

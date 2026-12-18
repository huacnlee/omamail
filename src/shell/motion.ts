// The shell's own movements, on the ui layer's tokens (src/ui, motion).
// Each is a no-op under reduced motion, where the change lands at once.
import { LayoutAnimation, reduceMotion } from "nsh";

export function animateNextLayout(fold: "open" | "close"): void {
  if (reduceMotion()) return;
  LayoutAnimation.configureNext({
    duration: fold === "close" ? 150 : 200,
    update: { type: "bezier", bezier: [0.32, 0.72, 0, 1] },
    create: { type: "easeOut", property: "opacity" },
    delete: { type: "easeOut", property: "opacity", duration: 150 },
  });
}

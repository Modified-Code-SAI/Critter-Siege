import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  InputController,
  type InputCanvasTarget,
  type InputDocumentTarget,
  type InputGlobalTarget,
} from "../src/game/inputController.js";

describe("Client review fixes — InputController visibilitychange safety", () => {
  it("clears held movement keys and mouse distance-dialing when document becomes hidden", () => {
    const windowListeners = new Map<string, EventListenerOrEventListenerObject>();
    const docListeners = new Map<string, EventListenerOrEventListenerObject>();
    const canvasListeners = new Map<string, EventListenerOrEventListenerObject>();
    let docHidden = false;

    const canvas: InputCanvasTarget = {
      addEventListener: (t, l) => canvasListeners.set(t, l),
      removeEventListener: (t) => canvasListeners.delete(t),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    };
    const win: InputGlobalTarget = {
      addEventListener: (t, l) => windowListeners.set(t, l),
      removeEventListener: (t) => windowListeners.delete(t),
    };
    const doc: InputDocumentTarget = {
      pointerLockElement: null,
      get hidden() {
        return docHidden;
      },
      get visibilityState() {
        return docHidden ? "hidden" : "visible";
      },
      addEventListener: (t, l) => docListeners.set(t, l),
      removeEventListener: (t) => docListeners.delete(t),
    };

    const controller = new InputController(
      canvas,
      new THREE.PerspectiveCamera(),
      {
        onFire: () => {},
        onUtility: () => {},
        onRetreatBurrow: () => {},
        onDroneNudge: () => {},
        onDronePing: () => {},
        onSelectGadgetIndex: () => {},
        onToggleDrone: () => {},
        onFirstPersonChange: () => {},
      },
      undefined,
      win,
      doc,
    );
    controller.setCanAct(true, true, false);

    const keyDown = windowListeners.get("keydown");
    if (typeof keyDown === "function") {
      keyDown({
        code: "KeyW",
        key: "w",
        repeat: false,
        target: null,
        preventDefault: () => {},
      } as unknown as Event);
    }
    expect(controller.update(0.016).forward).toBe(1);

    docHidden = true;
    const visChange = docListeners.get("visibilitychange");
    if (typeof visChange === "function") {
      visChange({} as Event);
    }

    const afterHide = controller.update(0.016);
    expect(afterHide.forward).toBe(0);
    expect(afterHide.right).toBe(0);
    expect(afterHide.charging).toBe(false);

    controller.dispose();
    expect(docListeners.size).toBe(0);
    expect(windowListeners.size).toBe(0);
    expect(canvasListeners.size).toBe(0);
  });
});

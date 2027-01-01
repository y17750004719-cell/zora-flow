import {
  type OnMove,
  type Viewport,
  useReactFlow,
  useStoreApi,
} from "@xyflow/react";
import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";
import type { WorkflowNode } from "../types";
import { createAgentViewportFlight } from "../utils/agent-viewport-flight";
import { createViewportMotion } from "../utils/viewport-motion";

const WHEEL_ZOOM_OPTIONS = { dampingMs: 28, maxDurationMs: 180 };

const CAMERA_FOLLOW_OPTIONS = {
  dampingMs: 165,
  maxDurationMs: 1150,
  epsilon: 0.25,
};

export function useWorkflowViewportMotion(
  containerRef: RefObject<HTMLElement | null>,
  reducedMotion: boolean | null,
  onSettled: (viewport: Viewport) => void,
  onStarted?: () => void,
  rightInset = 0,
  followAgent = true,
) {
  const flow = useReactFlow();
  const store = useStoreApi();
  const latest = useRef({ flow, onSettled, onStarted });
  latest.current = { flow, onSettled, onStarted };
  const started = useRef(false);
  const start = useCallback(() => {
    if (!latest.current.onStarted || started.current) return;
    started.current = true;
    latest.current.onStarted();
  }, []);
  const committed = useRef<Viewport | null>(null);
  const following = useRef(false);
  const commit = useCallback((viewport: Viewport) => {
    following.current = false;
    const previous = committed.current;
    if (
      !started.current &&
      previous?.x === viewport.x &&
      previous.y === viewport.y &&
      previous.zoom === viewport.zoom
    )
      return;
    started.current = false;
    committed.current = viewport;
    latest.current.onSettled(viewport);
  }, []);
  const motion = useMemo(
    () =>
      createViewportMotion({
        read: () => latest.current.flow.getViewport(),
        write: (viewport) => void latest.current.flow.setViewport(viewport),
        settle: commit,
      }),
    [commit],
  );
  const pan = useRef<{ viewport: Viewport; time: number }[] | null>(null);
  const pointers = useRef(new Set<number>());
  const wheelUntil = useRef(0);
  const agentFlying = useRef(false);
  const focusNode = useCallback(
    (
      node: Pick<WorkflowNode, "position" | "width" | "height" | "measured">,
    ) => {
      const bounds = containerRef.current?.getBoundingClientRect();
      const { width, height } =
        bounds && bounds.width > 0 && bounds.height > 0
          ? bounds
          : { width: window.innerWidth, height: window.innerHeight };
      const usableWidth = Math.max(0, width - rightInset);
      if (usableWidth <= 0 || height <= 0) return;

      const current = latest.current.flow.getViewport();
      const nodeWidth = node.width ?? node.measured?.width ?? 400;
      const nodeHeight = node.height ?? node.measured?.height ?? 400;
      const target = {
        x: usableWidth / 2 - (node.position.x + nodeWidth / 2) * current.zoom,
        y: height / 2 - (node.position.y + nodeHeight / 2) * current.zoom,
        zoom: current.zoom,
      };
      if (Math.hypot(target.x - current.x, target.y - current.y) < 1) {
        if (following.current) motion.stop();
        return;
      }

      pan.current = null;
      if (reducedMotion) {
        motion.stop(false);
        void latest.current.flow.setViewport(target);
        commit(target);
        return;
      }
      following.current = true;
      start();
      motion.moveTo(target, CAMERA_FOLLOW_OPTIONS);
    },
    [commit, containerRef, motion, reducedMotion, rightInset, start],
  );

  const focusOptions = useRef({ followAgent, focusNode });
  focusOptions.current = { followAgent, focusNode };
  const isInteracting = useCallback(() => {
    const state = store.getState();
    return (
      pointers.current.size > 0 ||
      pan.current !== null ||
      (motion.running && !following.current) ||
      performance.now() < wheelUntil.current ||
      state.userSelectionActive ||
      state.nodes.some((node) => node.dragging || node.resizing)
    );
  }, [motion, store]);
  const flight = useMemo(
    () =>
      createAgentViewportFlight<string>({
        start(id) {
          const node = store.getState().nodeLookup.get(id);
          if (!node) return;
          focusOptions.current.focusNode(node);
          agentFlying.current = following.current;
        },
        isInteracting,
        isEnabled: () => focusOptions.current.followAgent,
        setTimer: (callback, delay) => window.setTimeout(callback, delay),
        clearTimer: (timer) => window.clearTimeout(timer),
      }),
    [isInteracting, store],
  );
  useEffect(() => () => flight.cancel(), [flight]);
  useEffect(() => {
    if (followAgent) return;
    flight.cancel();
    if (agentFlying.current && following.current) motion.stop();
    agentFlying.current = false;
  }, [flight, followAgent, motion]);
  const scheduleAgentFocus = useCallback(
    (node: WorkflowNode) => flight.schedule(node.id),
    [flight],
  );

  useEffect(() => {
    // Match the 40 px handle hit area even when the canvas is zoomed out.
    store.setState({ connectionRadius: 40 / store.getState().transform[2] });
    return store.subscribe((state, previous) => {
      if (state.transform[2] !== previous.transform[2])
        store.setState({ connectionRadius: 40 / state.transform[2] });
    });
  }, [store]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const stop = () => {
      motion.stop();
      pan.current = null;
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && container.contains(event.target))
        pointers.current.add(event.pointerId);
      stop();
    };
    const pointerUp = (event: PointerEvent) =>
      pointers.current.delete(event.pointerId);
    const blur = () => {
      pointers.current.clear();
      stop();
    };
    const interruptFollow = (event: WheelEvent) => {
      if (
        event.target instanceof Element &&
        container.contains(event.target) &&
        event.target.closest(".react-flow") &&
        !event.target.closest(
          ".nowheel, input, textarea, select, [contenteditable]",
        )
      ) {
        wheelUntil.current =
          performance.now() + WHEEL_ZOOM_OPTIONS.maxDurationMs;
      }
      if (following.current) stop();
    };
    const wheel = (event: WheelEvent) => {
      if (
        reducedMotion ||
        event.defaultPrevented ||
        event.buttons ||
        !event.deltaY ||
        !(event.target instanceof Element) ||
        !event.target.closest(".react-flow") ||
        event.target.closest(
          '.nowheel, input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        ) ||
        store.getState().userSelectionActive
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      pan.current = null;
      const current = latest.current.flow.getViewport();
      const bounds = container.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const factor = event.ctrlKey && /Mac/.test(navigator.userAgent) ? 10 : 1;
      const delta =
        -event.deltaY *
        (event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.002) *
        factor;
      const targetZoom = motion.target?.zoom ?? current.zoom;
      const baseZoom =
        (targetZoom - current.zoom) * delta < 0 ? current.zoom : targetZoom;
      const zoom = Math.min(2, Math.max(0.2, baseZoom * 2 ** delta));
      start();
      motion.moveTo(
        {
          x: x - ((x - current.x) / current.zoom) * zoom,
          y: y - ((y - current.y) / current.zoom) * zoom,
          zoom,
        },
        WHEEL_ZOOM_OPTIONS,
      );
    };
    container.addEventListener("wheel", wheel, {
      capture: true,
      passive: false,
    });
    // Stop before hit testing a node, edge or toolbar action against a moving canvas.
    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("pointerup", pointerUp, true);
    window.addEventListener("pointercancel", pointerUp, true);
    window.addEventListener("keydown", stop, true);
    window.addEventListener("blur", blur);
    window.addEventListener("wheel", interruptFollow, {
      capture: true,
      passive: true,
    });
    return () => {
      container.removeEventListener("wheel", wheel, true);
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("pointerup", pointerUp, true);
      window.removeEventListener("pointercancel", pointerUp, true);
      pointers.current.clear();
      window.removeEventListener("keydown", stop, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("wheel", interruptFollow, true);
      motion.stop(false);
      following.current = false;
    };
  }, [containerRef, motion, reducedMotion, start, store]);

  const onMoveStart: OnMove = useCallback(
    (event, viewport) => {
      if (motion.applying) return;
      motion.stop(false);
      following.current = false;
      start();
      pan.current =
        !reducedMotion &&
        (event?.type === "mousedown" ||
          (event?.type === "touchstart" &&
            "touches" in event &&
            event.touches.length === 1))
          ? [{ viewport, time: performance.now() }]
          : null;
    },
    [motion, reducedMotion, start],
  );
  const onMove: OnMove = useCallback(
    (event, viewport) => {
      if (motion.applying) return;
      motion.stop(false);
      following.current = false;
      const samples = pan.current;
      if (!samples) return;
      const previous = samples[samples.length - 1];
      if (
        !previous ||
        !event ||
        viewport.zoom !== previous.viewport.zoom ||
        ("touches" in event && event.touches.length !== 1)
      ) {
        pan.current = null;
        return;
      }
      const time = performance.now();
      samples.push({ viewport, time });
      while (samples.length > 2 && samples[0] && samples[0].time < time - 70)
        samples.shift();
    },
    [motion],
  );
  const onMoveEnd: OnMove = useCallback(
    (event, viewport) => {
      if (motion.running || (!event && pan.current)) return;
      const samples = pan.current;
      pan.current = null;
      const first = samples?.[0];
      const last = samples?.at(-1);
      if (
        !reducedMotion &&
        first &&
        last &&
        (event?.type === "mouseup" || event?.type === "touchend")
      ) {
        const elapsed = last.time - first.time;
        const dx = viewport.x - first.viewport.x;
        const dy = viewport.y - first.viewport.y;
        const speed = Math.hypot(dx, dy) / Math.max(elapsed, 1);
        if (performance.now() - last.time < 60 && elapsed > 8 && speed > 0.08) {
          const distance = (Math.min(speed, 1.5) * 55) / Math.hypot(dx, dy);
          motion.moveTo({
            x: viewport.x + dx * distance,
            y: viewport.y + dy * distance,
            zoom: viewport.zoom,
          });
          return;
        }
      }
      commit(viewport);
    },
    [commit, motion, reducedMotion],
  );

  return {
    onMoveStart,
    onMove,
    onMoveEnd,
    focusNode,
    scheduleAgentFocus,
    isInteracting,
  };
}

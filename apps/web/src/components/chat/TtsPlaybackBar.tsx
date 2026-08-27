import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { formatPlaybackClock, TTS_SEEK_STEP_MS } from "@t3tools/shared/speech";

import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
import {
  getTtsPlaybackState,
  pauseTts,
  resumeTts,
  seekTtsBy,
  seekTtsTo,
  stopTts,
  useTtsPlaybackStore,
} from "~/lib/ttsPlayback";

let dockedCount = 0;
const dockListeners = new Set<() => void>();

function emitDockChange() {
  for (const listener of dockListeners) {
    listener();
  }
}

export function registerTtsPlaybackDock(): () => void {
  dockedCount += 1;
  emitDockChange();
  return () => {
    dockedCount = Math.max(0, dockedCount - 1);
    emitDockChange();
  };
}

export function useTtsPlaybackDocked(): boolean {
  return useSyncExternalStore(
    (listener) => {
      dockListeners.add(listener);
      return () => {
        dockListeners.delete(listener);
      };
    },
    () => dockedCount > 0,
    () => false,
  );
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(0)} MB`;
}

export function TtsPlaybackBar({ className }: { readonly className?: string }) {
  const state = useTtsPlaybackStore();
  const [dragMs, setDragMs] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(state.elapsedMs);
  // While scrubbing, the store keeps advancing; ignore it so the thumb tracks
  // the pointer instead of fighting it.
  const draggingRef = useRef(false);

  useEffect(() => {
    if (draggingRef.current) {
      return;
    }
    setElapsedMs(state.elapsedMs);
  }, [state.elapsedMs, state.status]);

  useEffect(() => {
    if (state.status !== "playing") {
      return;
    }
    let frame = 0;
    // rAF rather than a 250ms interval: the clock and thumb move smoothly, and
    // it parks automatically when the tab is hidden.
    const tick = () => {
      if (!draggingRef.current) {
        setElapsedMs(getTtsPlaybackState().elapsedMs);
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [state.status]);

  if (state.status === "idle") {
    return null;
  }

  const loading = state.status === "loading";
  const buffering = state.status === "buffering";
  // The transport is usable once audio exists and we are past the initial fill.
  const hasAudio = state.durationMs > 0 && !loading && !buffering;
  const downloadFraction =
    state.totalBytes > 0 ? Math.min(1, state.loadedBytes / state.totalBytes) : 0;
  const busyLabel = loading
    ? state.totalBytes > 0
      ? `Downloading voice model — ${formatMegabytes(state.loadedBytes)} of ${formatMegabytes(state.totalBytes)}`
      : "Loading voice model…"
    : "Buffering speech…";
  const displayedElapsedMs = dragMs ?? elapsedMs;
  const durationMs = Math.max(state.durationMs, 1);
  const progress = Math.min(1, Math.max(0, displayedElapsedMs / durationMs));

  const commitSeek = (event: PointerEvent<HTMLInputElement>) => {
    draggingRef.current = false;
    const next = Number(event.currentTarget.value);
    if (Number.isFinite(next)) {
      setElapsedMs(next);
      seekTtsTo(next);
    }
    setDragMs(null);
  };

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 rounded-xl border border-border bg-background px-2 py-1.5 text-xs text-foreground shadow-sm",
        className,
      )}
      role="region"
      aria-label="Read aloud"
    >
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Stop"
        onClick={() => stopTts()}
      >
        <SquareIcon className="size-3" />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={state.status === "paused" ? "Play" : "Pause"}
        disabled={!hasAudio && state.status !== "paused"}
        onClick={() => (state.status === "paused" ? resumeTts() : pauseTts())}
      >
        {state.status === "paused" ? (
          <PlayIcon className="size-3" />
        ) : (
          <PauseIcon className="size-3" />
        )}
      </Button>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label="Back 15 seconds"
        className="px-1.5 font-mono tabular-nums"
        disabled={!hasAudio}
        onClick={() => seekTtsBy(-TTS_SEEK_STEP_MS)}
      >
        −15
      </Button>
      {!hasAudio ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
          <span className="truncate">{busyLabel}</span>
          {downloadFraction > 0 ? (
            <span aria-hidden className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-muted">
              <span
                className="block h-full rounded-full bg-foreground/60"
                style={{ width: `${downloadFraction * 100}%` }}
              />
            </span>
          ) : null}
        </span>
      ) : (
        <>
          <span className="min-w-8 text-right font-mono tabular-nums text-muted-foreground">
            {formatPlaybackClock(displayedElapsedMs)}
          </span>
          <input
            aria-label="Playback position"
            className="settings-slider min-w-0 flex-1"
            max={durationMs}
            min={0}
            onPointerDown={() => {
              draggingRef.current = true;
            }}
            onChange={(event) => {
              const next = Number(event.currentTarget.value);
              if (Number.isFinite(next)) {
                setDragMs(next);
              }
            }}
            onPointerUp={commitSeek}
            onKeyDown={() => {
              draggingRef.current = true;
            }}
            onKeyUp={(event) => {
              draggingRef.current = false;
              const next = Number(event.currentTarget.value);
              if (Number.isFinite(next)) {
                setElapsedMs(next);
                seekTtsTo(next);
              }
              setDragMs(null);
            }}
            step={250}
            style={
              {
                "--settings-slider-progress": `${progress * 100}%`,
                "--settings-slider-fill-offset": `${0.5 - progress}rem`,
              } as CSSProperties
            }
            type="range"
            value={displayedElapsedMs}
          />
          <span className="min-w-8 font-mono tabular-nums text-muted-foreground">
            {formatPlaybackClock(state.durationMs)}
          </span>
        </>
      )}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label="Forward 15 seconds"
        className="px-1.5 font-mono tabular-nums"
        disabled={!hasAudio}
        onClick={() => seekTtsBy(TTS_SEEK_STEP_MS)}
      >
        +15
      </Button>
    </div>
  );
}

export function TtsPlaybackComposerSlot() {
  useEffect(() => registerTtsPlaybackDock(), []);
  return <TtsPlaybackBar className="mb-2" />;
}

export function TtsPlaybackFloatingHost() {
  const docked = useTtsPlaybackDocked();
  const status = useTtsPlaybackStore((state) => state.status);
  if (docked || status === "idle") {
    return null;
  }
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
      <div className="pointer-events-auto w-full max-w-3xl">
        <TtsPlaybackBar />
      </div>
    </div>
  );
}

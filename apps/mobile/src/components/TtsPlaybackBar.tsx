import { useEffect, useMemo, useState } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";

import { formatPlaybackClock, TTS_SEEK_STEP_MS } from "@t3tools/shared/speech";

import { SymbolView, type AppSymbolName } from "./ui/AppSymbol";
import { AppText as Text } from "./ui/AppText";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import {
  getTtsPlaybackState,
  pauseTts,
  resumeTts,
  seekTtsBy,
  seekTtsTo,
  stopTts,
  useTtsPlayback,
} from "../lib/ttsPlayback";

const THUMB_SIZE = 16;
const TRACK_HEIGHT = 4;

export function TtsPlaybackBar() {
  const playback = useTtsPlayback();
  const [, setTick] = useState(0);
  const live = playback.status === "playing" ? getTtsPlaybackState() : playback;
  const theme = useUniwindTheme();
  const icon = theme["--color-icon"];
  const trackColor = String(theme["--color-secondary-border"]);
  const fillColor = String(theme["--color-primary"]);

  useEffect(() => {
    if (playback.status !== "playing") {
      return;
    }
    const timer = setInterval(() => setTick((tick) => tick + 1), 250);
    return () => clearInterval(timer);
  }, [playback.status]);

  const durationMs = Math.max(live.durationMs, 1);
  const fraction = Math.min(1, Math.max(0, live.elapsedMs / durationMs));
  const progress = useSharedValue(fraction);
  const trackWidth = useSharedValue(0);
  const dragging = useSharedValue(false);

  useEffect(() => {
    if (!dragging.value) {
      progress.value = fraction;
    }
  }, [dragging, fraction, progress]);

  const seekToFraction = (nextFraction: number) => {
    seekTtsTo(nextFraction * durationMs);
  };

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .onUpdate((event) => {
        dragging.value = true;
        const usable = trackWidth.value - THUMB_SIZE;
        if (usable <= 0) {
          return;
        }
        progress.value = Math.min(1, Math.max(0, (event.x - THUMB_SIZE / 2) / usable));
      })
      .onFinalize(() => {
        if (!dragging.value) {
          return;
        }
        dragging.value = false;
        runOnJS(seekToFraction)(progress.value);
      });
    return pan;
  }, [durationMs, dragging, progress, trackWidth]);

  const fillStyle = useAnimatedStyle(() => ({
    width: THUMB_SIZE / 2 + progress.value * Math.max(0, trackWidth.value - THUMB_SIZE),
  }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.value * Math.max(0, trackWidth.value - THUMB_SIZE) }],
  }));

  if (playback.status === "idle") {
    return null;
  }

  return (
    <View className="mx-4 mb-2 rounded-[18px] border border-border bg-card px-3 py-2">
      <View className="flex-row items-center gap-2">
        <ControlButton
          accessibilityLabel="Stop"
          icon={{ ios: "stop.fill", android: "stop" }}
          tintColor={icon}
          onPress={() => stopTts()}
        />
        <ControlButton
          accessibilityLabel={playback.status === "paused" ? "Play" : "Pause"}
          icon={
            playback.status === "paused"
              ? { ios: "play", android: "play_arrow" }
              : { ios: "pause.fill", android: "pause" }
          }
          tintColor={icon}
          onPress={() => (playback.status === "paused" ? resumeTts() : pauseTts())}
        />
        <ControlButton
          accessibilityLabel="Back 15 seconds"
          icon={{ ios: "gobackward.15", android: "replay" }}
          tintColor={icon}
          onPress={() => seekTtsBy(-TTS_SEEK_STEP_MS)}
        />
        <Text className="min-w-[36px] text-right font-t3-medium text-xs tabular-nums text-foreground-muted">
          {formatPlaybackClock(live.elapsedMs)}
        </Text>
        <GestureDetector gesture={gesture}>
          <View
            accessibilityLabel="Playback position"
            accessibilityRole="adjustable"
            className="h-8 flex-1 justify-center"
            onLayout={(event) => {
              trackWidth.value = event.nativeEvent.layout.width;
            }}
          >
            <View
              className="w-full rounded-full"
              style={{ backgroundColor: trackColor, height: TRACK_HEIGHT }}
            >
              <Animated.View
                className="absolute inset-y-0 left-0 rounded-full"
                style={[{ backgroundColor: fillColor }, fillStyle]}
              />
            </View>
            <Animated.View
              className="absolute left-0 rounded-full bg-white"
              style={[
                {
                  borderColor: "rgba(0, 0, 0, 0.06)",
                  borderWidth: 1,
                  height: THUMB_SIZE,
                  marginTop: -THUMB_SIZE / 2,
                  top: "50%",
                  width: THUMB_SIZE,
                },
                thumbStyle,
              ]}
            />
          </View>
        </GestureDetector>
        <Text className="min-w-[36px] font-t3-medium text-xs tabular-nums text-foreground-muted">
          {formatPlaybackClock(live.durationMs)}
        </Text>
        <ControlButton
          accessibilityLabel="Forward 15 seconds"
          icon={{ ios: "goforward.15", android: "fast_forward" }}
          tintColor={icon}
          onPress={() => seekTtsBy(TTS_SEEK_STEP_MS)}
        />
      </View>
    </View>
  );
}

function ControlButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly tintColor: ColorValue;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      hitSlop={6}
      onPress={props.onPress}
      className="h-8 w-8 items-center justify-center"
    >
      <SymbolView name={props.icon} size={16} tintColor={props.tintColor} type="monochrome" />
    </Pressable>
  );
}

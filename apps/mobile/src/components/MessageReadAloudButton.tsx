import { memo } from "react";
import { Pressable, type ColorValue } from "react-native";

import { SymbolView } from "./ui/AppSymbol";
import {
  toggleMessageReadAloud,
  useReadAloudPreferences,
  useTtsMessageActive,
} from "../lib/ttsPlayback";

export const MessageReadAloudButton = memo(function MessageReadAloudButton(props: {
  readonly messageId: string;
  readonly text: string;
  readonly tintColor: ColorValue;
  readonly buttonSize?: number;
  readonly iconSize?: number;
}) {
  const isActive = useTtsMessageActive(props.messageId);
  const readAloud = useReadAloudPreferences();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isActive ? "Stop reading aloud" : "Read aloud"}
      accessibilityState={{ selected: isActive }}
      hitSlop={8}
      onPress={() =>
        toggleMessageReadAloud({
          messageId: props.messageId,
          markdown: props.text,
          voiceUri: readAloud.voiceUri,
          rate: readAloud.rate,
        })
      }
      style={({ pressed }) => ({
        width: props.buttonSize ?? 30,
        height: props.buttonSize ?? 30,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 9,
        opacity: pressed ? 0.52 : 1,
      })}
    >
      <SymbolView
        name={
          isActive
            ? { ios: "stop.fill", android: "stop" }
            : { ios: "speaker.wave.2", android: "volume_up" }
        }
        size={props.iconSize ?? 13}
        tintColor={props.tintColor}
        type="monochrome"
      />
    </Pressable>
  );
});

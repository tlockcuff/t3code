import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/unstable/reactivity";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  DEFAULT_TTS_RATE,
  DEFAULT_TTS_VOICE_URI,
  MAX_TTS_RATE,
  MIN_TTS_RATE,
} from "@t3tools/contracts/settings";
import { snapTtsRate } from "@t3tools/shared/speech";

import { AndroidScreenHeader } from "../../components/AndroidScreenHeader";
import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { listTtsVoices, previewTts, subscribeTtsVoices } from "../../lib/ttsPlayback";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import { FontSizeSliderRow } from "./appearance/components/FontSizeSliderRow";
import { SettingsSection } from "./components/SettingsSection";

export function SettingsTtsRouteScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const icon = useUniwindTheme()["--color-icon"];
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  const [voices, setVoices] = useState(() => listTtsVoices());

  useEffect(() => subscribeTtsVoices(() => setVoices(listTtsVoices())), []);

  const ttsVoiceUri = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.ttsVoiceUri ?? DEFAULT_TTS_VOICE_URI)
    : DEFAULT_TTS_VOICE_URI;
  const ttsRate = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.ttsRate ?? DEFAULT_TTS_RATE)
    : DEFAULT_TTS_RATE;

  const voiceRows = useMemo(
    () => [
      { uri: DEFAULT_TTS_VOICE_URI, label: "System default" },
      ...voices.map((voice) => ({
        uri: voice.uri,
        label: voice.lang.length > 0 ? `${voice.name} (${voice.lang})` : voice.name,
      })),
    ],
    [voices],
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      {Platform.OS === "android" ? (
        <>
          <NativeStackScreenOptions options={{ headerShown: false }} />
          <AndroidScreenHeader title="Read aloud" onBack={() => navigation.goBack()} />
        </>
      ) : null}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <SettingsSection title="Speed" card>
          <FontSizeSliderRow
            icon="speaker.wave.2"
            label="Speed"
            valueLabel={`${ttsRate.toFixed(1)}×`}
            min={MIN_TTS_RATE}
            max={MAX_TTS_RATE}
            step={0.1}
            value={ttsRate}
            minIcon="minus"
            maxIcon="plus"
            onChange={(value) => savePreferences({ ttsRate: snapTtsRate(value) })}
          />
        </SettingsSection>

        <SettingsSection title="Voice" card>
          {voiceRows.map((voice) => {
            const selected = voice.uri === ttsVoiceUri;
            return (
              <Pressable
                key={voice.uri || "system"}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                className="flex-row items-center gap-3 px-4 py-3"
                onPress={() => {
                  savePreferences({ ttsVoiceUri: voice.uri });
                  previewTts({ voiceUri: voice.uri, rate: ttsRate });
                }}
              >
                <Text className="flex-1 text-lg text-foreground" numberOfLines={1}>
                  {voice.label}
                </Text>
                {selected ? (
                  <SymbolView
                    name="checkmark"
                    size={18}
                    tintColor={icon}
                    type="monochrome"
                    weight="semibold"
                  />
                ) : null}
              </Pressable>
            );
          })}
        </SettingsSection>

        <Text className="px-2 text-sm text-foreground-muted">
          Uses on-device system voices. Audio stays on this device.
        </Text>
      </ScrollView>
    </View>
  );
}

import { Volume2Icon } from "lucide-react";
import { useMemo, type CSSProperties } from "react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_TTS_RATE,
  MIN_TTS_RATE,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import {
  DEFAULT_KOKORO_VOICE_ID,
  formatKokoroVoiceLabel,
  KOKORO_VOICES,
} from "@t3tools/shared/kokoroVoices";
import { snapTtsRate } from "@t3tools/shared/speech";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { isTtsSupported, listTtsVoices, previewTts, usesKokoroEngine } from "~/lib/ttsPlayback";

function ttsRateSliderStyle(rate: number): CSSProperties {
  const ratio = (rate - MIN_TTS_RATE) / (MAX_TTS_RATE - MIN_TTS_RATE);
  return {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;
}

export function TtsSettingsSection({
  settings,
  updateSettings,
}: {
  settings: UnifiedSettings;
  updateSettings: (patch: Partial<UnifiedSettings>) => void;
}) {
  const searchableSetting = useSearchableSetting();
  const supported = isTtsSupported();
  const kokoro = usesKokoroEngine();
  // Kokoro ships a fixed voice list; the OS fallback exposes whatever the
  // platform installed, so it has to be read at runtime.
  const voiceOptions = useMemo(
    () =>
      kokoro
        ? KOKORO_VOICES.map((voice) => ({
            uri: voice.uri,
            label: formatKokoroVoiceLabel(voice),
          }))
        : listTtsVoices().map((voice) => ({ uri: voice.uri, label: voice.name })),
    [kokoro],
  );

  const fallbackVoice = kokoro ? DEFAULT_KOKORO_VOICE_ID : (voiceOptions[0]?.uri ?? "");
  const selectedVoice = voiceOptions.some((voice) => voice.uri === settings.ttsVoiceUri)
    ? settings.ttsVoiceUri
    : fallbackVoice;
  const selectedLabel =
    voiceOptions.find((voice) => voice.uri === selectedVoice)?.label ?? "System default";
  const canReset =
    settings.ttsVoiceUri !== DEFAULT_UNIFIED_SETTINGS.ttsVoiceUri ||
    settings.ttsRate !== DEFAULT_UNIFIED_SETTINGS.ttsRate;

  return (
    <SettingsSection
      id={searchableSetting("read-aloud").id}
      title="Read aloud"
      icon={<Volume2Icon className="size-3.5" />}
    >
      <SettingsRow
        {...searchableSetting("read-aloud-voice")}
        description={
          !supported
            ? "Read aloud needs a browser that can play audio."
            : kokoro
              ? "Kokoro runs locally on this device's GPU. The first read-aloud downloads the model and caches it."
              : "This browser has no WebGPU, so read aloud uses the voices installed on your system."
        }
        resetAction={
          canReset ? (
            <SettingResetButton
              ariaLabel="Reset read aloud to default"
              onClick={() =>
                updateSettings({
                  ttsVoiceUri: DEFAULT_UNIFIED_SETTINGS.ttsVoiceUri,
                  ttsRate: DEFAULT_UNIFIED_SETTINGS.ttsRate,
                })
              }
            />
          ) : null
        }
        control={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Select
              value={selectedVoice}
              disabled={!supported}
              onValueChange={(value) => {
                const option = voiceOptions.find((entry) => entry.uri === value);
                if (!option) return;
                updateSettings({ ttsVoiceUri: option.uri });
                previewTts({ voiceUri: option.uri, rate: settings.ttsRate });
              }}
            >
              <SelectTrigger className="w-full sm:w-56" aria-label="Read aloud voice">
                <SelectValue>{selectedLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {voiceOptions.map((option) => (
                  <SelectItem hideIndicator key={option.uri} value={option.uri}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Preview read aloud voice"
              disabled={!supported}
              onClick={() =>
                previewTts({
                  voiceUri: selectedVoice,
                  rate: settings.ttsRate,
                })
              }
            >
              <Volume2Icon className="size-4" />
            </Button>
          </div>
        }
      />

      <SettingsRow
        {...searchableSetting("read-aloud-speed")}
        description="How quickly the voice reads assistant replies."
        control={
          <div className="flex w-full items-center gap-3 sm:w-52">
            <output
              className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
              htmlFor="tts-rate"
            >
              {settings.ttsRate.toFixed(1)}×
            </output>
            <input
              aria-label="Read aloud speed"
              className="settings-slider min-w-0 flex-1"
              disabled={!supported}
              id="tts-rate"
              max={MAX_TTS_RATE}
              min={MIN_TTS_RATE}
              onChange={(event) => {
                const next = snapTtsRate(Number(event.currentTarget.value));
                if (next >= MIN_TTS_RATE && next <= MAX_TTS_RATE) {
                  updateSettings({ ttsRate: next });
                }
              }}
              step={0.1}
              style={ttsRateSliderStyle(settings.ttsRate)}
              type="range"
              value={settings.ttsRate}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}

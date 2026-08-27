import { memo } from "react";
import { LoaderIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import {
  isTtsSupported,
  prewarmTts,
  toggleMessageReadAloud,
  useTtsPlaybackStore,
} from "~/lib/ttsPlayback";

export const MessageReadAloudButton = memo(function MessageReadAloudButton({
  messageId,
  text,
  className,
}: {
  messageId: string;
  text: string;
  className?: string;
}) {
  const voiceUri = useClientSettings((settings) => settings.ttsVoiceUri);
  const rate = useClientSettings((settings) => settings.ttsRate);
  const status = useTtsPlaybackStore((state) =>
    state.messageId === messageId ? state.status : "idle",
  );
  const isActive = status !== "idle";
  const isPreparing = status === "loading" || status === "buffering";

  if (!isTtsSupported()) {
    return null;
  }

  const label = isPreparing
    ? "Preparing read aloud"
    : isActive
      ? "Stop reading aloud"
      : "Read aloud";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            aria-pressed={isActive}
            // The model is a large one-time download, so start fetching it as
            // soon as intent shows rather than on the click itself.
            onPointerEnter={() => prewarmTts()}
            onFocus={() => prewarmTts()}
            onClick={() =>
              toggleMessageReadAloud({
                messageId,
                markdown: text,
                voiceUri,
                rate,
              })
            }
            type="button"
            size="xs"
            variant="ghost"
            className={cn(
              "text-muted-foreground hover:text-foreground",
              isActive && "text-foreground",
              className,
            )}
          />
        }
      >
        {isPreparing ? (
          <LoaderIcon className="size-3 animate-spin" />
        ) : isActive ? (
          <SquareIcon className="size-3" />
        ) : (
          <Volume2Icon className="size-3" />
        )}
      </TooltipTrigger>
      <TooltipPopup>
        <p>{label}</p>
      </TooltipPopup>
    </Tooltip>
  );
});

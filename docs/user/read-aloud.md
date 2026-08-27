# Read aloud

Assistant replies can be spoken on the device you are using.

On web and desktop, T3 Code uses Kokoro, a local text-to-speech model that runs on your graphics
card. The first use downloads the model and caches it in the browser; after that, audio is generated
on this device and is not sent to a cloud speech service. Browsers that cannot run it use the voices
already installed on your system instead, which start instantly but sound less natural. If the model
fails to start on a machine that looked capable, read aloud switches to those system voices for the
rest of the session rather than failing.

Click the speaker on a finished assistant message. Speech buffers for a few seconds so it can play
straight through, then plays without breaks between sentences. The model starts downloading as soon
as you hover the speaker, so the first click has less to wait for, and the play bar shows download
progress the first time. On mobile, tap the same control next to Copy; mobile uses the operating
system's voices. While it is speaking, a play bar offers play, pause, stop, a position slider, and
skip buttons for 15 seconds back or forward.

Pick the voice and speed in **Settings → General → Read aloud** on web and desktop, or
**Settings → Read aloud** on mobile. Speed is a multiplier around 1.0. The voice list shows Kokoro
voices such as Heart, Bella, and Michael, or your system voices when Kokoro is unavailable.

Speech plays on the listening device, including when you are connected to a remote environment.
Starting another message stops the one that is currently speaking. If the play bar is off screen,
open the command palette and choose **Stop reading aloud** or **Pause reading aloud**.

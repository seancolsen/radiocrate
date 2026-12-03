import type { JSX } from "react";
import { Icons } from "../icons";
import { NOW_PLAYING_COVER_SHOWN } from "../state/settings";
import { selectNowPlayingCoverShown, selectQueueLength } from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import { MenuItem } from "./ui/Menu";

/** The now-playing bar's overflow menu body: dismiss the bar, jump back to the
 * playing track's result row, open the timeline manager on its audio file,
 * bring back the album cover the user hid, or empty the queue. "Locate" is
 * only live when the track has been found in the current results, "Show album
 * cover" is only there while covers are hidden, and "Clear queue" only while
 * something is queued. (Next sits on the bar itself.) */
export default function PlaybackActionsMenu(): JSX.Element {
  const rowIndex = useApp((s) => s.currentTrack?.rowIndex);
  const queued = useApp(selectQueueLength);
  const coverShown = useApp(selectNowPlayingCoverShown);
  const actions = useAppActions();
  return (
    <>
      <MenuItem
        icon={Icons.Close}
        label="Close"
        command="playback.close"
        onClick={() => actions.stopPlayback()}
      />
      <MenuItem
        icon={Icons.Locate}
        label="Locate"
        command="results.go_to_playing_track"
        disabled={rowIndex == null}
        onClick={() => actions.locateCurrentTrack()}
      />
      <MenuItem
        icon={Icons.Timeline}
        label="Manage timeline"
        command="playback.manage_timeline"
        onClick={() => actions.openTimeline()}
      />
      {!coverShown && (
        <MenuItem
          icon={Icons.Show}
          label="Show album cover"
          onClick={() =>
            actions.saveSetting(
              "now_playing_album_cover",
              NOW_PLAYING_COVER_SHOWN,
            )
          }
        />
      )}
      {queued > 0 && (
        <MenuItem
          icon={Icons.ClearQueue}
          label="Clear queue"
          command="queue.clear"
          onClick={() => actions.clearQueue()}
        />
      )}
    </>
  );
}

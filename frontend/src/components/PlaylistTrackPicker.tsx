import { useEffect, useState, type JSX } from "react";
import RecordPicker from "./RecordPicker";
import {
  recordPickerDefaults,
  recordPickerSections,
} from "../query/embeddedRecord";
import { runDisplayQuery } from "../query/recordData";
import { selectPreludeText, selectTableQuerydownOverride } from "../stores/app";
import { useApp, useAppActions, useStores } from "../stores/react";

/** The table a playlist's entries are, and the column its entries name. */
const TRACK = "track";
const TRACK_KEY = "id";

/** The record picker on `track`, raised by a playlist page's "Add tracks"
 * button: each track picked goes on the end of the playlist
 * (`addTracksToPlaylist`, which says so in a toast), and the picker closes.
 *
 * It opens with the sorting and display the user has settled on for the
 * track picker (the Data structure page's "Record picker", which the record
 * editor's pickers share), and what they change here is kept there too.
 *
 * Mount it only while it's open: what it opens with is read once. */
export default function PlaylistTrackPicker(props: {
  sourceId: string;
  onClose: () => void;
}): JSX.Element {
  const stores = useStores();
  const [sections] = useState(() => {
    const state = stores.app.store.getState();
    const defaults = recordPickerSections(
      TRACK,
      recordPickerDefaults(state.schema.allTables, TRACK),
    );
    const own = (setting: "recordPickerSorting" | "recordPickerDisplay") =>
      selectTableQuerydownOverride(state, TRACK, setting);
    return {
      defaults,
      initial: {
        sort: own("recordPickerSorting") ?? defaults.sort,
        display: own("recordPickerDisplay") ?? defaults.display,
      },
    };
  });
  const schemaJson = useApp((s) => s.schema.json);
  const prelude = useApp(selectPreludeText);
  const { addTracksToPlaylist, setTableQuerydown, flushTableQuerydown } =
    useAppActions();
  // Nothing typed waits on the idle queue once the picker has gone.
  useEffect(
    () => () => {
      flushTableQuerydown(TRACK, "recordPickerSorting");
      flushTableQuerydown(TRACK, "recordPickerDisplay");
    },
    [flushTableQuerydown],
  );

  return (
    <RecordPicker
      table={TRACK}
      keyColumn={TRACK_KEY}
      initialSort={sections.initial.sort}
      initialDisplay={sections.initial.display}
      defaultSort={sections.defaults.sort}
      defaultDisplay={sections.defaults.display}
      onSortChange={(text) =>
        setTableQuerydown(TRACK, "recordPickerSorting", text)
      }
      onDisplayChange={(text) =>
        setTableQuerydown(TRACK, "recordPickerDisplay", text)
      }
      runQuery={(query) =>
        schemaJson === undefined
          ? Promise.reject(new Error("The schema is still loading."))
          : runDisplayQuery(query, schemaJson)
      }
      definitions={prelude}
      onPick={(trackId) => {
        props.onClose();
        void addTracksToPlaylist(props.sourceId, [trackId]);
      }}
      onCancel={props.onClose}
    />
  );
}

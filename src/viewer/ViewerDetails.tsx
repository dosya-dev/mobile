import type { ReactNode } from "react";
import { FlatList, Pressable, View } from "react-native";
import { Text } from "@/ui/Text";
import { useT } from "@/lib/i18n";
import { fonts } from "@/theme/fonts";
import { FileThumb } from "@/files/FileThumb";
import type { FileItem } from "@/files/types";
import type { DetailRow } from "./viewerModel";

function SectionLabel({ children }: { children: string }) {
  return (
    <Text
      className="mb-2 text-[9.5px] uppercase text-muted-foreground"
      style={{ fontFamily: fonts.mono, letterSpacing: 1.5 }}
    >
      {children}
    </Text>
  );
}

/**
 * The pull-up record: the file's properties, then its neighbours.
 *
 * Everything here was already on the wire. `GET /api/files/:id` has always
 * selected region, uploader_name, folder_id and the share count; mobile's
 * FileItem type just never declared them, so they arrived and were discarded.
 * No endpoint changed to build this panel.
 */
/** A filmstrip tile and the gap after it, in points. */
const STRIP_TILE = 50;
const STRIP_GAP = 8;

export function ViewerDetails(props: {
  rows: DetailRow[];
  neighbours: FileItem[];
  currentId: string;
  onSelect: (file: FileItem) => void;
  /**
   * "In this photo": the people chips (src/personas/PeopleChips) for a photo
   * from this phone's Personas. Mounted only with the record, so the engine is
   * not touched until the sheet is pulled up; the chips stay silent while
   * Personas is not ready and on any failure.
   */
  people?: ReactNode;
}) {
  const t = useT();
  const showStrip = props.neighbours.length > 1;
  const currentIndex = Math.max(0, props.neighbours.findIndex((f) => f.id === props.currentId));

  return (
    <View testID="viewer-details" className="mt-4 border-t border-border pt-3.5">
      {props.people}
      <SectionLabel>{t("files.heading.details")}</SectionLabel>
      <View>
        {props.rows.map((row) => (
          <View key={row.label} className="flex-row justify-between gap-3.5 py-1.5">
            <Text className="text-[12.5px] text-muted-foreground">{row.label}</Text>
            <Text className="flex-1 text-right text-[12.5px] font-medium text-foreground" numberOfLines={1}>
              {row.value}
            </Text>
          </View>
        ))}
      </View>

      {showStrip ? (
        <View className="mt-3.5">
          <SectionLabel>{t("files.heading.inThisFolder")}</SectionLabel>
          {/* A list, not a ScrollView with a map: opened from the photo library
              the neighbours are every loaded photo, and mounting them all meant
              a thumbnail request and a decoded bitmap for each one - about 900
              tiles, 6,000 views and 400 MB on a Galaxy A06 (measured 11-27).
              Only the tiles near the current one exist now. */}
          <FlatList
            testID="viewer-filmstrip"
            horizontal
            data={props.neighbours}
            keyExtractor={(f) => f.id}
            extraData={props.currentId}
            showsHorizontalScrollIndicator={false}
            getItemLayout={(_d, i) => ({ length: STRIP_TILE + STRIP_GAP, offset: (STRIP_TILE + STRIP_GAP) * i, index: i })}
            // Start a couple of tiles before the current one, so it is in view with some context.
            initialScrollIndex={Math.max(0, currentIndex - 2)}
            initialNumToRender={10}
            maxToRenderPerBatch={8}
            windowSize={3}
            contentContainerStyle={{ paddingEnd: 16 }}
            renderItem={({ item: f }) => {
              const current = f.id === props.currentId;
              return (
                <Pressable
                  testID={`filmstrip-${f.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={f.name}
                  accessibilityState={{ selected: current }}
                  onPress={() => props.onSelect(f)}
                  style={{ marginEnd: STRIP_GAP }}
                  className={
                    "h-[50px] w-[50px] overflow-hidden rounded-lg border-2 " +
                    (current ? "border-primary" : "border-transparent")
                  }
                >
                  <FileThumb file={f} variant="grid" />
                </Pressable>
              );
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

import { Image } from "expo-image";
import { Pressable, View } from "react-native";
import { Icon } from "@/ui/Icon";
import { useColorTheme } from "@/theme/useColorTheme";
import type { PhotoIndexEntry } from "./format.generated";
import { useVaultThumbUri } from "./hooks";

/**
 * One square Vault photo tile (B3). The thumbnail is decrypted into the Vault
 * cache and shown by file uri; while it loads, or when the photo has none (a
 * format the phone could not decode), a placeholder tile stands in.
 *
 * `cachePolicy="memory"`: expo-image must never copy decrypted pixels into its
 * own disk cache, which lock() does not wipe.
 */
export function VaultThumb({ spaceId, entry, size, label, selected, onPress, onLongPress, testID, decorative }: {
  spaceId: string;
  entry: PhotoIndexEntry;
  size: number;
  label: string;
  /** undefined when not selecting. */
  selected?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  testID?: string;
  /** Part of a bigger control (a trip card, an album card): not a button of its own. */
  decorative?: boolean;
}) {
  const { tokens } = useColorTheme();
  const thumb = useVaultThumbUri(spaceId, entry.thumb);
  const uri = thumb.data ?? null;
  const body = uri ? (
    <Image
      testID={`vault-thumb-image-${entry.fileId}`}
      source={{ uri }}
      style={{ flex: 1, borderRadius: 2 }}
      contentFit="cover"
      cachePolicy="memory"
      recyclingKey={entry.fileId}
      accessible={false}
    />
  ) : (
    <View testID={`vault-thumb-placeholder-${entry.fileId}`} className="flex-1 items-center justify-center rounded-sm bg-muted">
      <Icon name="images-outline" size={20} color={tokens.mutedForeground} />
    </View>
  );
  if (decorative) {
    return (
      <View testID={testID ?? `vault-thumb-${entry.fileId}`} style={{ width: size, height: size }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID ?? `vault-thumb-${entry.fileId}`}
      accessibilityRole={selected === undefined ? "button" : "checkbox"}
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { checked: selected }}
      onPress={onPress}
      onLongPress={onLongPress}
      style={{ width: size, height: size, padding: 1 }}
    >
      {body}
      {selected !== undefined ? (
        <View
          className="absolute end-1.5 top-1.5 h-6 w-6 items-center justify-center rounded-full border-2"
          style={{ borderColor: tokens.background, backgroundColor: selected ? tokens.primary : tokens.muted, opacity: selected ? 1 : 0.85 }}
        >
          {selected ? <Icon name="checkmark" size={14} color={tokens.primaryForeground} /> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

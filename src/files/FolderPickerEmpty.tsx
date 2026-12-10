import { ActivityIndicator, View } from "react-native";
import { useT } from "@/lib/i18n";
import { EmptyState, ErrorState } from "@/ui/EmptyState";

/**
 * The list-empty slot of the folder pickers (Move/Copy to, Save to dosya,
 * save from an archive): a spinner while the folder loads, a compact error
 * with Try again when it fails, and a compact "No sub-folders" that points at
 * the button below (the folder on screen can still be chosen).
 */
export function FolderPickerEmpty({ query }: {
  query: { data?: unknown; isError: boolean; refetch: () => unknown };
}) {
  const t = useT();
  if (query.isError) {
    return <ErrorState compact testID="picker-error" icon="folder-open-outline" onRetry={() => void query.refetch()} />;
  }
  if (!query.data) {
    return (
      <View testID="picker-loading" className="mt-8 items-center">
        <ActivityIndicator accessibilityLabel={t("common.status.loading")} />
      </View>
    );
  }
  return (
    <EmptyState
      compact
      testID="picker-empty"
      icon="folder-open-outline"
      cards="files"
      title={t("common.label.noSubFolders")}
      body={t("files.description.youCanStillPickThisFolderWithTheButtonBelow")}
    />
  );
}

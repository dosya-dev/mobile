import { translateExternal } from "@/lib/external-text";
import { useCallback, useState } from "react";
import { FlatList, Pressable, View } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { File } from "expo-file-system";
import { Text } from "@/ui/Text";
import { ErrorText } from "@/ui/ErrorText";
import { ActionSheet, type SheetAction } from "@/ui/ActionSheet";
import { PromptDialog } from "@/ui/PromptDialog";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { toast } from "@/ui/toast";
import { useColorTheme } from "@/theme/useColorTheme";
import { pickPhotos, pickDocuments, scanDocument } from "@/upload/pickers";
import { scannerAvailable } from "../../../../../modules/dosya-document-scanner";
import { saveToDevice, saveOutcomeMessage, SaveCancelled } from "@/files/saveToDevice";
import { uploadTarget, useVault, type Transfer, type UploadTarget } from "@/vault/store";
import { UnlockCard } from "@/vault/ui/UnlockCard";
import { useSpaceHere } from "@/vault/ui/useSpaceHere";
import type { VaultEntry } from "@/vault/engine";
import { VaultEntryRow } from "@/vault/ui/VaultEntryRow";
import { TransferBar } from "@/vault/ui/TransferBar";
import { mimeFromName, extOf } from "@/vault/ui/mime";
import { useT } from "@/lib/i18n";
import { IconButton } from "@/ui/IconButton";
import { Icon, type IconName } from "@/ui/Icon";
import { fonts } from "@/theme/fonts";
import { useAlbumVaultEnabled } from "@/vault/album/enabled";
import { EmptyState, ErrorState } from "@/ui/EmptyState";
import { useVaultAlbumUploads } from "@/vault/album/hooks";

/**
 * The Album in Vault background work for an open Space folder: index what the
 * person uploads. The backfill is not started here (Photos and Albums start
 * it), so browsing Files costs no tree walk. Mounted only while the flag is
 * on, so a Space without it never touches the album code (or its query client).
 */
function VaultAlbumWork({ spaceId }: { spaceId: string }) {
  useVaultAlbumUploads(spaceId, true);
  return null;
}

/** A row above the root's entries that opens Photos or Albums (Album in Vault, B3). */
function AlbumEntryRow({ testID, icon, label, onPress }: { testID: string; icon: IconName; label: string; onPress: () => void }) {
  const { tokens } = useColorTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} className="min-h-[56px] flex-row items-center gap-3 px-5">
      <View className="h-9 w-9 items-center justify-center rounded-xl bg-muted">
        <Icon name={icon} size={20} color={tokens.foreground} />
      </View>
      <Text className="flex-1 text-[15px] text-foreground" style={{ fontFamily: fonts.medium }}>{label}</Text>
      <Icon name="chevron-forward" size={18} color={tokens.mutedForeground} />
    </Pressable>
  );
}

/** One folder inside one Space. The root arrives as folderId="root". */
export default function VaultSpaceFolderScreen() {
  const t = useT();
  const { id, folderId, name } = useLocalSearchParams<{ id: string; folderId: string; name?: string }>();
  const router = useRouter();
  const { tokens } = useColorTheme();
  const status = useVault((s) => s.status);
  const entries = useVault((s) => s.entries);
  const transfers = useVault((s) => s.transfers);
  const error = useVault((s) => s.error);
  // At the root of a Space the title is the SPACE's name, read live from the
  // store rather than the route param: opening a Space reconciles this
  // phone's label with the name the Space itself carries, and that can land a
  // moment after the screen does. A subfolder keeps the param, which is the
  // folder's own name and never changes underneath it.
  const spaceName = useVault((s) => s.spaces.find((sp) => sp.id === id)?.name);
  const title = (folderId === "root" ? spaceName ?? name : name) ?? t("vault.heading.space");
  const [adding, setAdding] = useState(false);
  const [naming, setNaming] = useState(false);
  const [canScan] = useState(scannerAvailable);
  const [actionsFor, setActionsFor] = useState<VaultEntry | null>(null);
  const [deleting, setDeleting] = useState<VaultEntry | null>(null);
  const here = useSpaceHere(id);
  // Album in Vault (B3): Photos and Albums rows on the Space root.
  const albumOn = useAlbumVaultEnabled(id);
  const showAlbumRows = albumOn && folderId === "root";

  /**
   * On every focus, not just on mount - and again the moment the Vault is
   * unlocked in place below, which is why `status` is a dependency.
   *
   * The store keeps ONE `entries` array for the whole Vault, so walking into a
   * subfolder replaces it - and coming back used to leave the parent showing
   * the child's contents until something else happened to re-list. Clearing
   * first means the window between focus and the new listing shows nothing
   * rather than the wrong folder (a tap in that window navigated with the
   * wrong folderId). Opening the Space first covers a deep link, a
   * back-and-forth between two Spaces, and a re-open after a lock.
   */
  useFocusEffect(
    useCallback(() => {
      if (status !== "unlocked" || !here) return;
      let alive = true;
      void (async () => {
        const store = useVault.getState();
        store.clearEntries();
        if (store.activeSpaceId !== id && !(await store.openSpace(id))) return;
        if (!alive) return;
        await useVault.getState().refreshFolder(folderId);
      })();
      return () => { alive = false; };
    }, [id, folderId, status, here]),
  );

  /** Try again after a failed open or listing: the same steps as a focus. */
  const reload = () => {
    void (async () => {
      const store = useVault.getState();
      if (store.activeSpaceId !== id && !(await store.openSpace(id))) return;
      await useVault.getState().refreshFolder(folderId);
    })();
  };
  // Opening the Space or listing this folder failed (the store's error is one of those two sentences).
  const loadFailed = entries.length === 0 && (error === t("vault.error.couldnTLoadThisFolder") || error === t("vault.error.couldnTOpenTheSpace"));

  /** The plaintext copy the picker made in the app's cache, best effort. */
  const forgetCopy = (uri: string) => {
    try {
      new File(uri).delete();
    } catch {
      // A copy the OS already cleaned up, or one it will not let us touch.
      // Losing the delete is not worth losing the upload's outcome over.
    }
  };

  /**
   * One file at a time: a phone has neither the memory nor the sockets for two
   * encrypted streams at once.
   *
   * The copy is deleted only once the ciphertext is actually up. The store
   * arms Retry with that very uri, so deleting it after a FAILED upload armed
   * a button that could not work.
   *
   * All of them go where the person was when they chose to add them
   * (`target`), whatever they look at by the time a file's turn comes.
   */
  const upload = async (drafts: { uri: string; name: string }[], target: UploadTarget) => {
    for (const draft of drafts) {
      if (await useVault.getState().uploadFromUri(folderId, draft.name, draft.uri, undefined, target)) forgetCopy(draft.uri);
    }
  };

  /**
   * The row is handed back to the store, so a retry never mints a second one.
   * The rows are the same on every Space's screens: a file goes to its own.
   */
  const retry = async (transfer: Transfer) => {
    if (!transfer.retry) return;
    const { spaceId, folderId: into, fileUri } = transfer.retry;
    if (await useVault.getState().uploadFromUri(into, transfer.name, fileUri, transfer.id, uploadTarget(spaceId))) forgetCopy(fileUri);
  };

  /**
   * Dismissing a FAILED upload is the end of that file's road: nothing points
   * at the picker's plaintext copy afterwards, so it goes with the row.
   * (The store cannot do this itself - `expo-file-system` must stay out of it.)
   */
  const dismiss = (transferId: string) => {
    const transfer = useVault.getState().transfers[transferId];
    if (transfer?.retry) forgetCopy(transfer.retry.fileUri);
    useVault.getState().dismissTransfer(transferId);
  };

  const pick = (picker: () => Promise<{ uri: string; name: string }[]>) => {
    const target = uploadTarget(id);
    void picker()
      .then((drafts) => upload(drafts, target))
      // A picker that never opens is otherwise a menu item that does nothing.
      .catch(() => toast(t("common.error.couldnTOpenThePicker"), "error"));
  };

  const save = async (entry: VaultEntry) => {
    const localUri = await useVault.getState().downloadToCache(folderId, entry);
    // A failed download already put its own sentence in the transfer row.
    if (!localUri) return;
    try {
      const outcome = await saveToDevice({
        localUri,
        fileName: entry.name,
        mimeType: mimeFromName(entry.name),
        extension: extOf(entry.name),
        sizeBytes: entry.size ?? 0,
      });
      toast(saveOutcomeMessage(outcome));
    } catch (e) {
      // Backing out of the folder picker or the permission prompt is a choice,
      // not a failure.
      if (e instanceof SaveCancelled) return;
      toast(e instanceof Error ? translateExternal(e.message) : t("common.error.couldnTSaveThisFile"), "error");
    }
  };

  const entryActions = (entry: VaultEntry): SheetAction[] => [
    ...(entry.kind === "file"
      ? [{ label: t("vault.action.saveToDevice"), icon: "download-outline" as const, onPress: () => void save(entry) }]
      : []),
    { label: t("common.delete"), icon: "trash-outline", destructive: true, onPress: () => setDeleting(entry) },
  ];

  // On its way back to the front screen (useSpaceHere).
  if (!here) {
    return (
      <View className="flex-1 bg-background">
        <Stack.Screen options={{ title: "", headerRight: undefined }} />
      </View>
    );
  }

  // Locked under the user's feet (the five-minute background lock, a lock from
  // the Vault index, a sign-out): the gate belongs here rather than an empty
  // listing and an action that fails with "Couldn't ...". Unlocking in place
  // re-opens the Space and re-lists through the focus effect above.
  if (status !== "unlocked") {
    return (
      <View className="flex-1 bg-background px-5">
        <Stack.Screen options={{ headerShown: true, title }} />
        <UnlockCard />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen
        options={{
          headerShown: true,
          title,
          headerRight: () => (
            <IconButton
              testID="vault-add"
              accessibilityLabel={t("vault.action.addToThisSpace")}
              onPress={() => setAdding(true)}
              android_ripple={{ borderless: true, radius: 20 }}
              className="h-10 w-10 items-center justify-center"
              icon="add"
              size={24}
              color={tokens.foreground}
              hitSlop={2}
            />
          ),
        }}
      />

      {albumOn ? <VaultAlbumWork spaceId={id} /> : null}

      <TransferBar
        transfers={Object.values(transfers)}
        onRetry={(transfer) => void retry(transfer)}
        onDismiss={dismiss}
      />

      {error && !loadFailed ? <ErrorText className="px-5 py-3 text-sm text-destructive">{error}</ErrorText> : null}

      <FlatList
        data={entries}
        keyExtractor={(entry) => entry.id}
        contentContainerStyle={{ flexGrow: 1 }}
        ListHeaderComponent={
          showAlbumRows ? (
            <View className="pt-1">
              <AlbumEntryRow testID="vault-photos-row" icon="images-outline" label={t("vault.album.photos")} onPress={() => router.push({ pathname: "/vault/space/[id]/photos", params: { id } })} />
              <AlbumEntryRow testID="vault-albums-row" icon="albums-outline" label={t("vault.album.albums")} onPress={() => router.push({ pathname: "/vault/space/[id]/albums", params: { id } })} />
              <Text accessibilityRole="header" className="px-5 pb-1 pt-4 text-[13px] text-muted-foreground" style={{ fontFamily: fonts.medium }}>{t("vault.album.files")}</Text>
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <VaultEntryRow
            entry={item}
            onPress={() =>
              item.kind === "folder"
                ? router.push({ pathname: "/vault/space/[id]/[folderId]", params: { id, folderId: item.id, name: item.name } })
                : router.push({
                    pathname: "/vault/file",
                    // An unlisted size travels as nothing, never as "0": the
                    // file screen would print "0 B" for a file it simply does
                    // not know the size of.
                    params: { spaceId: id, folderId: item.folderId ?? folderId, entryId: item.id, name: item.name, size: item.size === null ? "" : String(item.size) },
                  })
            }
            onMore={() => setActionsFor(item)}
          />
        )}
        ListEmptyComponent={
          loadFailed ? (
            // The listing (or opening the Space) failed: not "empty". Try again re-opens and re-lists.
            <ErrorState testID="vault-folder-error" icon="lock-closed-outline" cards="files" title={error ?? undefined} body={t("vault.description.yourFilesAreStillEncryptedAndSafe")} onRetry={reload} />
          ) : (
            <EmptyState
              testID="vault-folder-empty"
              icon={folderId === "root" ? "lock-closed-outline" : "folder-open-outline"}
              cards="files"
              compact={showAlbumRows}
              title={folderId === "root" ? t("vault.empty.thisSpaceIsEmpty") : t("files.description.thisFolderIsEmpty")}
              body={t("vault.description.filesYouAddAreEncryptedOnThisPhoneBeforeTheyUpload")}
              primary={{ label: t("vault.action.addToThisSpace"), onPress: () => setAdding(true), testID: "vault-folder-empty-add" }}
            />
          )
        }
      />

      <ActionSheet
        visible={adding}
        onClose={() => setAdding(false)}
        actions={[
          { label: t("vault.label.uploadPhotosOrVideos"), icon: "images-outline", onPress: () => pick(pickPhotos) },
          { label: t("vault.label.uploadAFile"), icon: "document-outline", onPress: () => pick(pickDocuments) },
          ...(canScan ? [{ label: t("vault.label.scanADocument"), icon: "scan-outline" as const, onPress: () => pick(scanDocument) }] : []),
          { label: t("common.action.newFolder"), icon: "folder-outline", onPress: () => setNaming(true) },
        ]}
      />

      <ActionSheet
        visible={actionsFor !== null}
        onClose={() => setActionsFor(null)}
        actions={actionsFor ? entryActions(actionsFor) : []}
      />

      {naming ? (
        <PromptDialog
          visible
          title={t("upload.heading.newFolder")}
          placeholder={t("vault.error.folderName")}
          confirmLabel={t("common.action.create")}
          onCancel={() => setNaming(false)}
          onSubmit={(folderName) => {
            setNaming(false);
            if (folderName) void useVault.getState().createFolder(folderId, folderName);
          }}
        />
      ) : null}

      <ConfirmDialog
        visible={deleting !== null}
        title={t("groups.heading.deleteDeleteTargetName", { deleteTargetName: deleting?.name ?? "" })}
        message={t("vault.description.thisCannotBeUndone")}
        confirmLabel={t("common.delete")}
        destructive
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) void useVault.getState().deleteEntry(folderId, target);
        }}
      />
    </View>
  );
}

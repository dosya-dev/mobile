// "Share link" on an album: the album's live links as cards (copy, the
// system share sheet, options, revoke) and the form that makes a new one.
// Mirrors web's components/album/links/album-link-dialog.tsx, minus the QR
// code (a phone hands the link over through the share sheet instead).
//
// The form opens with "Remove photo metadata" on (the server's default too),
// and "Show places" stays off and disabled while it is on: places are never
// shown beside stripped photos (the server refuses the pair with a 400).
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Share, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { ApiError } from "@/api/errors";
import { Button } from "@/ui/Button";
import { ConfirmDialog } from "@/ui/ConfirmDialog";
import { Icon } from "@/ui/Icon";
import { Text } from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useT } from "@/lib/i18n";
import { inputStartAlign } from "@/lib/direction";
import { formatDate } from "@/files/format";
import { useMe } from "@/profile/hooks";
import { ExpiryPicker, FieldLabel, FreeExpiryHint, Segmented, Sheet, SheetTitle, ToggleRow } from "@/share/controls";
import {
  CUSTOM, FREE_MAX_EXPIRY_DAYS, NEVER, choicesForDefault, choicesForExisting, daysForKey, isExpiryLockedOnFree, type ExpiryChoice,
} from "@/share/expiry";
import { useIsFreePlan, useWorkspaceShareDefault } from "@/share/hooks";
import type { AlbumLink, AlbumLinkOptions } from "../api";
import { useAlbumLinks, useAlbumLinkWrites } from "../hooks";

/** What the form holds; `password: ""` with `passwordOn` keeps an existing password. */
interface FormState {
  viewOnly: boolean;
  passwordOn: boolean;
  password: string;
  expiryKey: string;
  maxDownloads: string;
  strip: boolean;
  places: boolean;
  comments: boolean;
  hearts: boolean;
  notify: boolean;
  title: string;
  message: string;
}

const NEW_FORM: Omit<FormState, "expiryKey"> = {
  viewOnly: false, passwordOn: false, password: "", maxDownloads: "",
  // Remove photo metadata is on by default; places are opt-in.
  strip: true, places: false, comments: true, hearts: true, notify: true, title: "", message: "",
};

function formFromLink(l: AlbumLink, expiryKey: string): FormState {
  return {
    viewOnly: l.lock_mode === "view_only", passwordOn: l.password_protected, password: "", expiryKey,
    maxDownloads: l.max_downloads != null ? String(l.max_downloads) : "",
    strip: l.strip_metadata, places: l.show_places, comments: l.comments_on, hearts: l.reactions_on, notify: l.notify_owner,
    title: l.title ?? "", message: l.message ?? "",
  };
}

/** The picker's choices without "Pick a date": the album sheet keeps to durations. */
const withoutCustom = (choices: ExpiryChoice[]) => choices.filter((c) => c.key !== CUSTOM.key);

/** The typed download cap: null for none, NaN for something that is not a whole number of at least 1. */
function capOf(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 ? n : NaN;
}

/**
 * When the link ends for the selected chip; null (no end) only for "Never".
 * Undefined when that chip is not in the row, which happens when the
 * workspace's default changes under an open sheet: the request then names no
 * end, and the server applies the default instead of making the link endless.
 */
function expiresAtFor(choices: ExpiryChoice[], key: string): number | null | undefined {
  if (key === NEVER.key) return null;
  const days = daysForKey(choices, key);
  return days === undefined ? undefined : Math.floor(Date.now() / 1000 + days * 86400);
}

export function AlbumLinkSheet({ visible, wsId, albumId, onClose }: {
  visible: boolean;
  wsId: string;
  albumId: string;
  onClose: () => void;
}) {
  const t = useT();
  const links = useAlbumLinks(wsId, albumId, visible);
  const writes = useAlbumLinkWrites(wsId, albumId);
  const wsDefault = useWorkspaceShareDefault(visible ? wsId : null);
  const isFreePlan = useIsFreePlan();
  const me = useMe().data?.id;
  const createExpiry = useMemo(() => {
    const c = choicesForDefault(wsDefault.data, isFreePlan ? FREE_MAX_EXPIRY_DAYS : undefined);
    return { choices: withoutCustom(c.choices), selectedKey: c.selectedKey };
  }, [wsDefault.data, isFreePlan]);

  // "create" shows the new-link form; a link id shows that link's options; null the cards.
  const [editing, setEditing] = useState<"create" | string | null>(null);
  const [revoking, setRevoking] = useState<AlbumLink | null>(null);

  useEffect(() => {
    if (!visible) { setEditing(null); setRevoking(null); }
  }, [visible]);

  const open = (links.data ?? []).filter((l) => !l.revoked);
  // No link yet (and nothing still loading): straight to the form.
  const mode = editing ?? (links.isSuccess && open.length === 0 ? "create" : null);
  const editingLink = mode && mode !== "create" ? open.find((l) => l.id === mode) ?? null : null;

  const doRevoke = () => {
    const link = revoking;
    setRevoking(null);
    if (!link) return;
    writes.revoke.mutate(link.id, {
      onSuccess: () => toast(t("album.links.revoked")),
      onError: () => toast(t("album.links.error"), "error"),
    });
  };

  let body;
  if (mode === "create") {
    body = (
      <LinkForm
        key="create"
        initial={{ ...NEW_FORM, expiryKey: createExpiry.selectedKey }}
        choices={createExpiry.choices}
        capped={isFreePlan}
        submitLabel={t("album.links.create")}
        busy={writes.create.isPending}
        onCancel={open.length > 0 ? () => setEditing(null) : undefined}
        onSubmit={(f, fail) => {
          const opts: AlbumLinkOptions = {
            lock_mode: f.viewOnly ? "view_only" : "none",
            strip_metadata: f.strip,
            show_places: !f.strip && f.places,
            comments_on: f.comments,
            reactions_on: f.hearts,
            notify_owner: f.notify,
            expires_at: expiresAtFor(createExpiry.choices, f.expiryKey),
          };
          if (f.passwordOn) opts.password = f.password.trim();
          if (!f.viewOnly) opts.max_downloads = capOf(f.maxDownloads);
          if (f.title.trim()) opts.title = f.title.trim();
          if (f.message.trim()) opts.message = f.message.trim();
          writes.create.mutate(opts, { onSuccess: () => setEditing(null), onError: (e) => fail(errorText(t, e)) });
        }}
      />
    );
  } else if (editingLink) {
    // The server goes by the plan of whoever made the link, so ours says nothing about somebody else's.
    const capped = isFreePlan && editingLink.created_by === me;
    body = <EditLink link={editingLink} capped={capped} busy={writes.update.isPending} onCancel={() => setEditing(null)} onSave={(patch, fail) => {
      if (Object.keys(patch).length === 0) { setEditing(null); return; }
      writes.update.mutate({ linkId: editingLink.id, patch }, { onSuccess: () => setEditing(null), onError: (e) => fail(errorText(t, e)) });
    }} />;
  } else if (links.isLoading) {
    body = <ActivityIndicator testID="album-link-loading" accessibilityLabel={t("common.status.loading")} className="py-6" />;
  } else if (links.isError) {
    body = (
      <View className="items-center gap-3 py-4">
        <Text className="text-sm text-muted-foreground">{t("album.error.weCouldNotLoadThis")}</Text>
        <Button title={t("common.action.tryAgain")} variant="ghost" onPress={() => void links.refetch()} />
      </View>
    );
  } else {
    body = (
      <>
        {open.map((l) => (
          <LinkCard key={l.id} link={l} onEdit={() => setEditing(l.id)} onRevoke={() => setRevoking(l)} />
        ))}
        <Button testID="album-link-new" title={t("album.links.create")} variant="ghost" onPress={() => setEditing("create")} />
      </>
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetTitle title={t("album.links.title")} onClose={onClose} />
      <View testID="album-link-sheet" style={{ gap: 14 }}>{body}</View>
      <ConfirmDialog
        visible={!!revoking}
        title={t("common.heading.areYouSure")}
        message={t("album.links.revokeConfirm")}
        confirmLabel={t("album.links.revoke")}
        destructive
        onConfirm={doRevoke}
        onCancel={() => setRevoking(null)}
      />
    </Sheet>
  );
}

/** The server's own sentence for a refused setting (400), the link cap for a 409, else the generic line. */
function errorText(t: ReturnType<typeof useT>, e: unknown): string {
  if (e instanceof ApiError && e.status === 409 && /limit/i.test(e.message)) return t("album.links.limit");
  if (e instanceof ApiError && e.status === 400 && e.message) return e.message;
  return t("album.links.error");
}

function LinkCard({ link, onEdit, onRevoke }: { link: AlbumLink; onEdit: () => void; onRevoke: () => void }) {
  const t = useT();
  const { tokens } = useColorTheme();
  // Copy and share only for a caller the server lets hand the link out.
  const url = link.can.see_token ? link.url : null;
  const share = () => {
    if (!url) return;
    // iOS shares a URL as a link (preview, AirDrop); Android only reads `message`.
    void Share.share(Platform.OS === "ios" ? { url } : { message: url });
  };
  return (
    <View testID={`album-link-${link.id}`} className="gap-3 rounded-xl border border-border p-3">
      <View className="flex-row items-center gap-2">
        <Icon name="link-outline" size={16} color={tokens.mutedForeground} />
        <Text className="min-w-0 flex-1 text-sm text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>
          {link.title || t("album.links.title")}
        </Text>
        {link.live ? (
          <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: `${tokens.primary}22` }}>
            <Text className="text-[11px]" style={{ color: tokens.primaryText, fontFamily: fonts.medium }}>{t("album.links.live")}</Text>
          </View>
        ) : null}
      </View>
      {url ? (
        <View className="flex-row items-center gap-2 rounded-lg bg-muted px-3 py-2.5">
          <Icon name="globe-outline" size={13} color={tokens.mutedForeground} />
          <Text className="flex-1 text-[11px] text-foreground" style={{ fontFamily: fonts.mono }} numberOfLines={1} selectable>
            {url.replace(/^https?:\/\//, "")}
          </Text>
        </View>
      ) : null}
      {/* The real end. It can be sooner than what was picked: the workspace and the plan have limits of their own. */}
      <Text testID="album-link-end" className="text-[11px] text-muted-foreground">
        {t("album.links.expires")}{" "}
        <Text className="text-[11px] text-foreground">{link.expires_at === null ? t("common.label.never") : formatDate(link.expires_at)}</Text>
      </Text>
      <Text className="text-[11px] text-muted-foreground">
        {t("album.links.counts", { views: link.counts.views, comments: link.counts.comments, hearts: link.counts.hearts })}
      </Text>
      {url ? (
        <View className="flex-row gap-2">
          <View className="flex-1">
            <Button
              testID="album-link-copy"
              title={t("album.links.copy")}
              variant="ghost"
              onPress={async () => { await Clipboard.setStringAsync(url); toast(t("album.links.copied"), "copied"); }}
            />
          </View>
          <View className="flex-1">
            <Button testID="album-link-share" title={t("common.action.share")} onPress={share} />
          </View>
        </View>
      ) : null}
      {link.can.edit || link.can.revoke ? (
        <View className="flex-row gap-2">
          {link.can.edit ? (
            <View className="flex-1"><Button testID="album-link-edit" title={t("common.edit")} variant="ghost" onPress={onEdit} /></View>
          ) : null}
          {link.can.revoke ? (
            <View className="flex-1">
              <Button
                testID="album-link-revoke"
                title={t("album.links.revoke")}
                variant="ghost"
                accessibilityHint={t("common.accessibility.destructiveAction")}
                onPress={onRevoke}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** A link's options, saved as a patch of what changed. */
function EditLink({ link, capped, busy, onCancel, onSave }: {
  link: AlbumLink;
  capped: boolean;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: Partial<AlbumLinkOptions>, fail: (msg: string) => void) => void;
}) {
  const t = useT();
  const expiry = useMemo(() => {
    const c = choicesForExisting(link.expires_at, Math.floor(Date.now() / 1000));
    return { choices: withoutCustom(c.choices), selectedKey: c.selectedKey };
  }, [link.expires_at]);
  // The link as it was when the form opened. Comparing with a link that has
  // changed since would send fields nobody touched, its end among them.
  const [initial] = useState(() => formFromLink(link, expiry.selectedKey));
  return (
    <LinkForm
      key={link.id}
      initial={initial}
      choices={expiry.choices}
      capped={capped}
      keepsPassword={link.password_protected}
      submitLabel={t("common.save")}
      busy={busy}
      onCancel={onCancel}
      onSubmit={(f, fail) => {
        const patch: Partial<AlbumLinkOptions> = {};
        if (f.viewOnly !== initial.viewOnly) patch.lock_mode = f.viewOnly ? "view_only" : "none";
        if (f.strip !== initial.strip) patch.strip_metadata = f.strip;
        const places = !f.strip && f.places;
        if (places !== initial.places) patch.show_places = places;
        if (f.comments !== initial.comments) patch.comments_on = f.comments;
        if (f.hearts !== initial.hearts) patch.reactions_on = f.hearts;
        if (f.notify !== initial.notify) patch.notify_owner = f.notify;
        const end = f.expiryKey !== initial.expiryKey ? expiresAtFor(expiry.choices, f.expiryKey) : undefined;
        if (end !== undefined) patch.expires_at = end;
        if (!f.passwordOn && initial.passwordOn) patch.password = null;
        else if (f.passwordOn && f.password.trim()) patch.password = f.password.trim();
        if (!f.viewOnly && f.maxDownloads.trim() !== initial.maxDownloads) patch.max_downloads = capOf(f.maxDownloads);
        if (f.title.trim() !== initial.title) patch.title = f.title.trim() || null;
        if (f.message.trim() !== initial.message) patch.message = f.message.trim() || null;
        onSave(patch, fail);
      }}
    />
  );
}

function LinkForm({ initial, choices, capped, keepsPassword, submitLabel, busy, onCancel, onSubmit }: {
  initial: FormState;
  choices: ExpiryChoice[];
  /** The Free plan ends this link after 7 days: longer choices are locked. */
  capped: boolean;
  /** Editing a link that has a password: an empty field keeps it. */
  keepsPassword?: boolean;
  submitLabel: string;
  busy: boolean;
  onCancel?: () => void;
  onSubmit: (f: FormState, fail: (msg: string) => void) => void;
}) {
  const t = useT();
  const { tokens } = useColorTheme();
  const [f, setF] = useState<FormState>(initial);
  const [error, setError] = useState("");
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((prev) => ({ ...prev, [k]: v }));

  const submit = () => {
    setError("");
    if (!f.viewOnly && Number.isNaN(capOf(f.maxDownloads))) {
      setError(t("common.error.downloadLimitMustBeAWholeNumberOfAtLeast1"));
      return;
    }
    if (f.passwordOn && !f.password.trim() && !keepsPassword) {
      setError(t("common.error.enterAPasswordOrTurnPasswordProtectionOff"));
      return;
    }
    onSubmit(f, setError);
  };

  return (
    <View testID="album-link-form" style={{ gap: 14 }}>
      <Segmented
        testID="album-link-mode"
        value={f.viewOnly ? "view" : "download"}
        onChange={(k) => set("viewOnly", k === "view")}
        options={[{ key: "download", label: t("album.links.downloads") }, { key: "view", label: t("album.links.viewOnly") }]}
      />

      <View style={{ gap: 8 }}>
        <FieldLabel>{t("album.links.expires")}</FieldLabel>
        <ExpiryPicker
          choices={choices}
          value={f.expiryKey}
          onChange={(k) => set("expiryKey", k)}
          isLocked={capped ? isExpiryLockedOnFree : undefined}
          lockedHint={t("sharing.label.freePlanLinksLastUpTo7Days")}
        />
        {capped ? <FreeExpiryHint text={t("sharing.label.freePlanLinksLastUpTo7Days")} /> : null}
      </View>

      <ToggleRow icon="key-outline" label={t("album.links.password")} value={f.passwordOn} onChange={(v) => set("passwordOn", v)} testID="album-link-password-on" />
      {f.passwordOn ? (
        <TextField
          value={f.password}
          onChangeText={(v) => set("password", v)}
          placeholder={t("common.placeholder.atLeast8Characters")}
          secureTextEntry
          autoCapitalize="none"
          textContentType="none"
          autoComplete="off"
          testID="album-link-password"
        />
      ) : null}

      {/* A download cap means nothing on a view-only link, so it goes away there. */}
      {!f.viewOnly ? (
        <View style={{ gap: 8 }}>
          <FieldLabel>{t("album.links.maxDownloads")}</FieldLabel>
          <TextInput
            testID="album-link-max-downloads"
            value={f.maxDownloads}
            onChangeText={(v) => set("maxDownloads", v)}
            placeholder={t("common.placeholder.unlimited")}
            placeholderTextColor={tokens.mutedForeground}
            keyboardType="number-pad"
            accessibilityLabel={t("album.links.maxDownloads")}
            className="rounded-lg border border-border bg-background px-3 py-2.5 text-foreground"
            style={{ fontFamily: fonts.regular, ...inputStartAlign() }}
          />
        </View>
      ) : null}

      <ToggleRow
        icon="shield-checkmark-outline"
        label={t("album.links.stripMetadata")}
        hint={t("album.links.stripHint")}
        value={f.strip}
        // Turning stripping on takes places off with it.
        onChange={(v) => setF((prev) => ({ ...prev, strip: v, places: v ? false : prev.places }))}
        testID="album-link-strip"
      />
      <ToggleRow
        icon="location-outline"
        label={t("album.links.showPlaces")}
        hint={t("album.links.showPlacesHint")}
        value={!f.strip && f.places}
        onChange={(v) => set("places", v)}
        disabled={f.strip}
        testID="album-link-places"
      />
      <ToggleRow icon="chatbubble-ellipses-outline" label={t("album.links.comments")} value={f.comments} onChange={(v) => set("comments", v)} testID="album-link-comments" />
      <ToggleRow icon="heart-outline" label={t("album.links.hearts")} value={f.hearts} onChange={(v) => set("hearts", v)} testID="album-link-hearts" />
      <ToggleRow icon="notifications-outline" label={t("album.links.notifyMe")} value={f.notify} onChange={(v) => set("notify", v)} testID="album-link-notify" />

      <View style={{ gap: 8 }}>
        <FieldLabel>{t("album.links.linkTitle")}</FieldLabel>
        <TextField value={f.title} onChangeText={(v) => set("title", v)} accessibilityLabel={t("album.links.linkTitle")} testID="album-link-title" />
      </View>
      <View style={{ gap: 8 }}>
        <FieldLabel>{t("album.links.message")}</FieldLabel>
        <TextInput
          testID="album-link-message"
          value={f.message}
          onChangeText={(v) => set("message", v)}
          accessibilityLabel={t("album.links.message")}
          multiline
          className="min-h-[64px] rounded-lg border border-border bg-background px-3 py-2.5 text-foreground"
          style={{ fontFamily: fonts.regular, textAlignVertical: "top", ...inputStartAlign() }}
        />
      </View>

      {error ? <Text className="text-xs text-destructive" testID="album-link-error" accessibilityLiveRegion="polite">{error}</Text> : null}

      <Button testID="album-link-submit" title={submitLabel} onPress={submit} loading={busy} />
      {onCancel ? <Button title={t("common.cancel")} variant="ghost" onPress={onCancel} /> : null}
    </View>
  );
}

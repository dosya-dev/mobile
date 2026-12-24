// /album/search: search inside Album Photos (B1), opened from the search icon
// on the Photos tab. Typing shows what we understood at once (people named on
// this phone, a date, a country); a pause of 600 ms (3+ characters, or a
// date, country or person on their own) or the keyboard's Search key runs the
// search. Each run gets its own AbortController and a sequence number, so
// only the newest answer lands.
//
// People never leave the phone: the request carries q, the range and country
// codes only (searchAlbum). A person in the query is applied here, from the
// persona's own file set: with other words the server is asked for ids only
// and the hits are kept when the person is in them; a person alone shows that
// persona's photos and asks the server nothing.
//
// Results: the places row (opens /album/search-place/[key]), the albums row,
// then the ranked 3-up grid; archived photos carry the Archived badge. Pages
// follow next_cursor, never the page length. The query stays while a place or
// an album is open on top (this screen stays mounted, and `q` is kept in the
// route too). Mirrors the web's components/album/photo-search.tsx.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FlashList } from "@shopify/flash-list";
import { Image as ExpoImage } from "expo-image";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import type { PersonasEngine } from "@dosya-dev/personas-engine";
import { Icon } from "@/ui/Icon";
import { IconButton } from "@/ui/IconButton";
import { Text } from "@/ui/Text";
import { toast } from "@/ui/toast";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { useLocale, useT } from "@/lib/i18n";
import { inputStartAlign } from "@/lib/direction";
import { fileOpenPath } from "@/files/file-open";
import { libraryCellKey, type LibraryCell } from "@/library/LibraryBrowser";
import { useViewerList } from "@/viewer/viewerStore";
import { CONTENT_NOT_ASKED, mergeSearchItems, searchAlbum, type AlbumSearchResult, type SearchItem } from "@/album/api";
import { parseAlbumQuery, type ParsedAlbumQuery, type PersonLookup } from "@/album/searchQuery";
import { countryName, placeLabel } from "@/album/places";
import { coverSource } from "@/album/components/AlbumCard";
import { useAlbumSearchEnabled, useAlbumState, useAlbumWorkspace } from "@/album/useAlbumEnabled";
import { AlbumEmpty } from "@/album/components/TimelineGrid";
import { ErrorState } from "@/ui/EmptyState";
import { ContentNote, SEARCH_COLUMNS, SearchTile, rankedCells, searchCellType } from "@/album/components/SearchGrid";
import type { PhotoRow } from "@/personas/device/engine-host";

export const SEARCH_DEBOUNCE_MS = 600;
const MIN_CHARS = 3;
/** The engine's largest page of a persona's photos. */
const PERSONA_PAGE = 500;
const PEOPLE_SUGGESTIONS = 5;

// The engine host is required lazily (as PeopleChips does): it pulls in the
// e2ee bundle, which must not load with Album.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const loadEngineHost = () => require("@/personas/device/engine-host") as typeof import("@/personas/device/engine-host");

export default function AlbumSearchScreen() {
  const t = useT();
  const state = useAlbumState();
  const searchOn = useAlbumSearchEnabled();
  const { wsId } = useAlbumWorkspace();
  const params = useLocalSearchParams<{ q?: string }>();
  const initial = typeof params.q === "string" ? params.q : "";
  return (
    <SafeAreaView className="flex-1 bg-background" edges={["bottom"]}>
      <Stack.Screen options={{ headerShown: true, title: t("album.search.label") }} />
      {state === "loading" ? (
        <View className="flex-1 items-center justify-center"><ActivityIndicator testID="album-loading" accessibilityLabel={t("common.status.loading")} /></View>
      ) : state === "off" || !searchOn || !wsId ? (
        <AlbumEmpty testID="album-off" icon="images-outline" title={t("album.empty.albumIsNotAvailableInThisWorkspace")} />
      ) : (
        <PhotoSearch key={wsId} wsId={wsId} initial={initial} />
      )}
    </SafeAreaView>
  );
}

/**
 * The workspace's Personas engine on this phone: `pending` until its status
 * answers, then `ready` with the engine, or `none` (off, locked, signed out,
 * offline). Searches wait while it is pending, so a person's name typed (or
 * handed in by the route) before the engine answers is never sent as text.
 */
type People = { state: "pending"; engine: null } | { state: "ready"; engine: PersonasEngine } | { state: "none"; engine: null };
const PEOPLE_PENDING: People = { state: "pending", engine: null };
const PEOPLE_NONE: People = { state: "none", engine: null };

function useReadyPeople(wsId: string): People {
  const [people, setPeople] = useState<People>(PEOPLE_PENDING);
  useEffect(() => {
    let alive = true;
    setPeople(PEOPLE_PENDING);
    void (async () => {
      try {
        const e = loadEngineHost().personasEngine(wsId);
        const st = await e.status();
        if (alive) setPeople(st.state === "ready" ? { state: "ready", engine: e } : PEOPLE_NONE);
      } catch {
        // Off, signed out, offline: no people, nothing said.
        if (alive) setPeople(PEOPLE_NONE);
      }
    })();
    return () => {
      alive = false;
    };
  }, [wsId]);
  return people;
}

/** Every file id of a persona (all engine pages of 500). */
function personaFileIds(engine: PersonasEngine, personaId: string): Set<string> {
  const ids = new Set<string>();
  let cursor: string | null = null;
  try {
    do {
      const page = engine.personaPhotos(personaId, cursor, PERSONA_PAGE);
      for (const f of page.files) ids.add(f.file_id);
      cursor = page.next;
    } while (cursor);
  } catch {
    // The persona is gone (merged or removed): no photos.
  }
  return ids;
}

/**
 * A Personas listing row as a grid item. Its archive state is not known here,
 * so `archived` stays absent: no badge, and the viewer offers no archive action.
 */
function personaItem(r: PhotoRow, wsId: string): SearchItem {
  const created = r.created_at ?? 0;
  return {
    id: r.id, name: r.name ?? "", size_bytes: r.size_bytes ?? 0, mime_type: r.mime_type ?? "", extension: r.extension ?? null,
    created_at: created, updated_at: r.updated_at ?? created, current_version: r.current_version ?? 1,
    lock_mode: r.lock_mode ?? "none", is_hidden: r.is_hidden ?? 0, share_count: 0, comment_count: 0,
    folder_id: r.folder_id, workspace_id: wsId, uploaded_by: r.uploaded_by ?? null, live_video_id: r.live_video_id, live_video_photo_id: r.live_video_photo_id,
    taken_at: Number(r.taken_at ?? created),
  } as SearchItem;
}

/** A person alone: that persona's photos, newest first, from this phone only. */
async function personaOnly(wsId: string, ids: Set<string>): Promise<SearchItem[]> {
  const rows = await loadEngineHost().personasPhotoRows(wsId);
  return [...ids]
    .map((id) => rows.get(id))
    .filter((r): r is PhotoRow => !!r)
    .map((r) => personaItem(r, wsId))
    .sort((a, b) => b.taken_at - a.taken_at);
}

const asksServer = (p: ParsedAlbumQuery) => p.text !== "" || p.range !== null || p.countries.length > 0;

type Phase = { kind: "loading" } | { kind: "ready"; r: AlbumSearchResult } | { kind: "error" };

function PhotoSearch({ wsId, initial }: { wsId: string; initial: string }) {
  const t = useT();
  const router = useRouter();
  const { locale } = useLocale();
  const { tokens } = useColorTheme();
  const peopleState = useReadyPeople(wsId);
  const engine = peopleState.engine;
  const people: PersonLookup | null = engine;
  const setViewerList = useViewerList((s) => s.setViewerList);
  const handed = useViewerList((s) => s.files);

  const [text, setText] = useState(initial);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [active, setActive] = useState<{ raw: string; parsed: ParsedAlbumQuery } | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);

  const seq = useRef(0);
  const ctl = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const parse = useCallback((raw: string) => parseAlbumQuery(raw, { locale, now: new Date(), people }), [locale, people]);
  // The timer and the held run read the newest engine and parser, never the ones of the render that set them.
  const peopleRef = useRef(peopleState);
  peopleRef.current = peopleState;
  const parseRef = useRef(parse);
  parseRef.current = parse;
  /** A run asked for while Personas had not answered yet; it goes once it has. */
  const held = useRef<string | null>(null);
  /** The cursor a page is being read for, so a second end-reached for it does nothing. */
  const pagingCursor = useRef<string | null>(null);

  useEffect(() => () => {
    clearTimeout(timer.current);
    ctl.current?.abort();
    // An answer arriving after the screen left sets nothing.
    seq.current++;
  }, []);

  const run = useCallback(async (raw: string) => {
    const query = raw.trim();
    clearTimeout(timer.current);
    if (!query) return;
    const ppl = peopleRef.current;
    if (ppl.state === "pending") {
      // Wait for Personas: parsed now, a person's name would travel as q.
      held.current = query;
      ctl.current?.abort();
      seq.current++;
      setActive({ raw: query, parsed: { text: query, range: null, dateLabel: null, person: null, countries: [] } });
      setPhase({ kind: "loading" });
      setSuggestOpen(false);
      return;
    }
    held.current = null;
    pagingCursor.current = null;
    const eng = ppl.engine;
    const parsed = parseRef.current(query);
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    const my = ++seq.current;
    setActive({ raw: query, parsed });
    setPhase({ kind: "loading" });
    setLoadingMore(false);
    setSuggestOpen(false);
    router.setParams({ q: query });
    try {
      let r: AlbumSearchResult;
      if (parsed.person && eng) {
        const ids = personaFileIds(eng, parsed.person.id);
        if (!asksServer(parsed)) {
          r = { places: [], albums: [], items: await personaOnly(wsId, ids), nextCursor: null, content: CONTENT_NOT_ASKED };
        } else {
          const res = await searchAlbum(wsId, parsed, { idsOnly: true, signal: c.signal });
          r = { ...res, places: [], albums: [], items: res.items.filter((i) => ids.has(i.id)), nextCursor: null };
        }
      } else {
        r = await searchAlbum(wsId, parsed, { signal: c.signal });
      }
      if (my !== seq.current) return;
      setPhase({ kind: "ready", r });
    } catch {
      if (my !== seq.current) return;
      setPhase({ kind: "error" });
    }
  }, [wsId, router]);

  // A run held while Personas was pending goes as soon as it has answered.
  useEffect(() => {
    if (peopleState.state !== "pending" && held.current) void run(held.current);
  }, [peopleState.state, run]);

  // The viewer marks a row it archived or unarchived in the handed-over list;
  // fold that back so the badge (and the next viewer hand-off) stay right.
  useEffect(() => {
    const marks = new Map<string, boolean>();
    for (const f of handed) {
      const a = (f as { archived?: unknown }).archived;
      if (typeof a === "boolean") marks.set(f.id, a);
    }
    if (marks.size === 0) return;
    setPhase((p) => {
      if (p.kind !== "ready") return p;
      let changed = false;
      const items = p.r.items.map((i) => {
        const a = marks.get(i.id);
        if (a === undefined || i.archived === undefined || a === i.archived) return i;
        changed = true;
        return { ...i, archived: a };
      });
      return changed ? { kind: "ready", r: { ...p.r, items } } : p;
    });
  }, [handed]);

  // A query handed in by the route (coming back to a remounted screen) runs once.
  const ranInitial = useRef(false);
  useEffect(() => {
    if (ranInitial.current || !initial.trim()) return;
    ranInitial.current = true;
    void run(initial);
  }, [initial, run]);

  const clear = useCallback(() => {
    clearTimeout(timer.current);
    ctl.current?.abort();
    seq.current++;
    held.current = null;
    pagingCursor.current = null;
    setText("");
    setActive(null);
    setSuggestOpen(false);
    setLoadingMore(false);
    router.setParams({ q: "" });
  }, [router]);

  const runRef = useRef(run);
  runRef.current = run;

  const onChange = (value: string) => {
    setText(value);
    setSuggestOpen(true);
    clearTimeout(timer.current);
    if (held.current !== null) {
      // The held query is no longer what the field says: drop it.
      held.current = null;
      seq.current++;
      setActive(null);
    }
    const query = value.trim();
    if (!query) {
      clear();
      return;
    }
    const p = parse(query);
    if ([...query].length >= MIN_CHARS || p.range || p.countries.length > 0 || p.person) {
      timer.current = setTimeout(() => { void runRef.current(query); }, SEARCH_DEBOUNCE_MS);
    }
  };

  const hasMore = phase.kind === "ready" && !!phase.r.nextCursor;
  const loadMore = useCallback(() => {
    if (phase.kind !== "ready" || !phase.r.nextCursor || loadingMore || !active) return;
    const cursor = phase.r.nextCursor;
    if (pagingCursor.current === cursor) return;
    pagingCursor.current = cursor;
    const my = seq.current;
    setLoadingMore(true);
    searchAlbum(wsId, active.parsed, { cursor, signal: ctl.current?.signal }).then(
      (res) => {
        pagingCursor.current = null;
        if (my !== seq.current) return;
        // Keep paging on next_cursor, never on page length; the first page's
        // content note stays (later pages do not ask content again).
        setPhase((p) => (p.kind === "ready" ? { kind: "ready", r: { ...p.r, items: mergeSearchItems(p.r.items, res.items), nextCursor: res.nextCursor } } : p));
        setLoadingMore(false);
      },
      () => {
        pagingCursor.current = null;
        if (my !== seq.current) return;
        setLoadingMore(false);
        toast(t("album.search.error"), "error");
      },
    );
  }, [phase, loadingMore, active, wsId, t]);

  // What we understood so far, shown as the person types.
  const draft = useMemo(() => (text.trim() ? parse(text.trim()) : null), [text, parse]);
  const personHits = useMemo(() => {
    if (!engine || !draft) return [];
    const last = text.trim().split(/\s+/).pop() ?? "";
    if ([...last].length < 2) return [];
    return engine.findByName(last, PEOPLE_SUGGESTIONS).filter((p) => p.name !== null && p.id !== draft.person?.id);
  }, [engine, draft, text]);

  const pickPerson = (name: string) => {
    const tokens = text.trim().split(/\s+/);
    tokens[tokens.length - 1] = name;
    const next = tokens.join(" ");
    setText(next);
    void run(next);
  };

  const understood = !!draft && (!!draft.person || !!draft.dateLabel || draft.countries.length > 0);
  // Suggestions open on typing only, and never over the results of the text that ran.
  const showSuggest = suggestOpen && !!draft && text.trim() !== active?.raw && (personHits.length > 0 || understood);

  const field = (
    <View className="px-4 pb-2 pt-3">
      <View className="relative justify-center">
        <View pointerEvents="none" className="absolute start-3 z-10">
          <Icon name="search" size={18} color={tokens.mutedForeground} />
        </View>
        <TextInput
          testID="album-search-input"
          value={text}
          onChangeText={onChange}
          onSubmitEditing={() => void run(text)}
          returnKeyType="search"
          autoFocus={!initial}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={t("album.search.placeholder")}
          placeholderTextColor={tokens.mutedForeground}
          accessibilityLabel={t("album.search.label")}
          className="rounded-lg border border-input-border bg-card py-2.5 pe-11 ps-10 text-foreground"
          style={{ fontFamily: fonts.regular, fontSize: 16, ...inputStartAlign() }}
        />
        {text ? (
          <IconButton
            testID="album-search-clear"
            accessibilityLabel={t("album.search.clear")}
            onPress={clear}
            icon="close-circle"
            size={20}
            color={tokens.mutedForeground}
            className="absolute end-2.5"
          />
        ) : null}
      </View>
      {showSuggest && draft ? (
        <View testID="album-search-suggestions" className="mt-2 gap-2">
          {understood ? (
            <View className="flex-row flex-wrap gap-2">
              {draft.person ? (
                <Chip testID="album-search-person-chip" icon="people-outline" label={t("album.search.withPerson", { name: draft.person.name })} onPress={() => void run(text)} />
              ) : null}
              {draft.dateLabel ? <Chip testID="album-search-date-chip" icon="calendar-outline" label={draft.dateLabel} onPress={() => void run(text)} /> : null}
              {draft.countries.map((cc) => (
                <Chip key={cc} testID={`album-search-country-chip-${cc}`} icon="globe-outline" label={countryName(cc, cc, locale)} onPress={() => void run(text)} />
              ))}
            </View>
          ) : null}
          {personHits.length > 0 ? (
            <View>
              <Text className="mb-1 text-xs uppercase tracking-wider text-muted-foreground" style={{ fontFamily: fonts.bold }}>{t("album.label.people")}</Text>
              {personHits.map((p) => (
                <Pressable
                  key={p.id}
                  testID={`album-search-person-${p.id}`}
                  accessibilityRole="button"
                  onPress={() => pickPerson(p.name!)}
                  className="min-h-[44px] flex-row items-center gap-2"
                >
                  <Icon name="people-outline" size={18} color={tokens.mutedForeground} />
                  <Text className="text-[15px] text-foreground">{p.name}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  if (!active) return <View className="flex-1">{field}</View>;

  let body;
  if (phase.kind === "loading") {
    body = <View className="flex-1 items-center justify-center"><ActivityIndicator testID="album-search-loading" accessibilityLabel={t("common.status.loading")} /></View>;
  } else if (phase.kind === "error") {
    body = (
      <ErrorState
        testID="album-search-error"
        icon="search-outline"
        cards="photos"
        title={t("album.search.errorTitle")}
        body={t("shared-link.description.checkYourConnectionAndTryAgain")}
        onRetry={() => void run(active.raw)}
      />
    );
  } else {
    const { places, albums, items, content } = phase.r;
    const cells = rankedCells(items, SEARCH_COLUMNS);
    const open = (f: SearchItem) => {
      // Each row says whether it is archived: the viewer offers Archive or Unarchive to match (none when unknown).
      setViewerList(items, active.raw, "byItem");
      router.push(fileOpenPath(f) as never);
    };
    body = (
      <FlashList
        testID="album-search-results"
        data={cells}
        keyExtractor={libraryCellKey}
        numColumns={SEARCH_COLUMNS}
        getItemType={searchCellType}
        contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: 1 }}
        keyboardShouldPersistTaps="handled"
        onEndReached={hasMore ? loadMore : undefined}
        onEndReachedThreshold={0.6}
        ListHeaderComponent={
          <View>
            <ContentNote content={content} />
            {places.length > 0 ? (
              <ResultRow title={t("album.label.places")}>
                {places.map((p) => (
                  <ResultCard
                    key={p.key}
                    testID={`album-search-place-${p.key}`}
                    coverId={p.cover_file_id}
                    pin
                    title={placeLabel({ key: p.key.startsWith("cc:") ? p.country_code : p.key, name: p.name, country: p.country }, t, locale)}
                    subtitle={`${p.name !== p.country ? `${countryName(p.country_code, p.country, locale)} · ` : ""}${t("album.label.countItems", { count: p.count })}`}
                    onPress={() => router.push({ pathname: "/album/search-place/[key]", params: { key: p.key } })}
                  />
                ))}
              </ResultRow>
            ) : null}
            {albums.length > 0 ? (
              <ResultRow title={t("album.label.albums")}>
                {albums.map((a) => (
                  <ResultCard
                    key={a.id}
                    testID={`album-search-album-${a.id}`}
                    coverId={a.cover?.file_id ?? null}
                    title={a.title}
                    subtitle={t("album.label.countItems", { count: a.count })}
                    onPress={() => router.push({ pathname: "/album/[id]", params: { id: a.id } })}
                  />
                ))}
              </ResultRow>
            ) : null}
            {items.length === 0 && !hasMore ? (
              <AlbumEmpty
                testID="album-search-empty"
                icon="search-outline"
                compact
                title={t("album.search.noResults", { query: active.raw })}
                description={places.length === 0 && albums.length === 0 ? t("common.description.checkTheSpellingOrTryOtherWords") : undefined}
              />
            ) : null}
          </View>
        }
        ListFooterComponent={loadingMore ? <View className="py-6"><ActivityIndicator testID="album-search-more" /></View> : null}
        renderItem={({ item: cell }: { item: LibraryCell }) => {
          if (cell.t !== "file") return null;
          const f = cell.file as SearchItem;
          return <SearchTile file={f} row={cell.row} col={cell.col} onOpen={() => open(f)} />;
        }}
      />
    );
  }

  return (
    <View className="flex-1">
      {field}
      {showSuggest ? null : body}
    </View>
  );
}

function Chip({ icon, label, onPress, testID }: { icon: "people-outline" | "calendar-outline" | "globe-outline"; label: string; onPress: () => void; testID: string }) {
  const { tokens } = useColorTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" onPress={onPress} hitSlop={{ top: 6, bottom: 6 }} className="h-8 flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3">
      <Icon name={icon} size={14} color={tokens.mutedForeground} />
      <Text className="text-[13px] text-foreground" style={{ fontFamily: fonts.medium }}>{label}</Text>
    </Pressable>
  );
}

function ResultRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="pb-2 pt-3">
      <Text accessibilityRole="header" className="px-3 pb-2 text-[15px] text-foreground" style={{ fontFamily: fonts.bold }}>{title}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-3 px-3">{children}</ScrollView>
    </View>
  );
}

function ResultCard({ coverId, title, subtitle, onPress, testID, pin }: { coverId: string | null; title: string; subtitle: string; onPress: () => void; testID: string; pin?: boolean }) {
  const { tokens } = useColorTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${title}, ${subtitle}`} onPress={onPress} className="w-36" style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
      <View className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-muted">
        {coverId ? (
          <ExpoImage source={coverSource(coverId)} style={{ width: "100%", height: "100%" }} contentFit="cover" cachePolicy="disk" recyclingKey={coverId} />
        ) : (
          <View className="flex-1 items-center justify-center"><Icon name="images-outline" size={26} color={tokens.mutedForeground} /></View>
        )}
        {pin ? (
          <View className="absolute bottom-2 start-2">
            <Icon name="location" size={16} color="#ffffff" />
          </View>
        ) : null}
      </View>
      <Text className="mt-1.5 text-sm text-foreground" style={{ fontFamily: fonts.medium }} numberOfLines={1}>{title}</Text>
      <Text className="text-xs text-muted-foreground" numberOfLines={1}>{subtitle}</Text>
    </Pressable>
  );
}

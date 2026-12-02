import { useEffect, useState } from "react";
import { Keyboard, Platform, View } from "react-native";
import { useRouter, useSegments } from "expo-router";
import { OrbitBarView, type OrbitBarItem } from "./OrbitTabBar";
import { showsRootTabBar } from "./rootTabBarRoutes";
import { useTabBarState } from "./tabBarState";
import { useOrbitTabs } from "./tabs";

/** A stack pop takes about this long; the bar holds through it (see below). */
const POP_MS = 350;

/**
 * The bottom bar over screens pushed outside the tabs navigator.
 *
 * It is the same view the tabs draw (OrbitBarView), pinned to the same place,
 * so pushing Deleted or Search from a tab reads as the page changing above a
 * bar that never moved. The screens under it pad their bottom by the bar's
 * height (the root Stack's contentStyle in app/_layout.tsx).
 *
 * A tab press pops everything pushed over the tabs and, if it is another tab,
 * switches to it. The tab already in front just pops - the way a tab bar's
 * own tab takes you back to where you were.
 *
 * Gone while the keyboard is up: with it shown, a screen's own input row
 * (comments, live chat, search) would sit above a bar above the keyboard.
 */
export function RootTabBar() {
  const segments = useSegments();
  const router = useRouter();
  const tabs = useOrbitTabs();
  const activeTab = useTabBarState((s) => s.activeTab);
  const wanted = showsRootTabBar(segments);
  const backOnTabs = segments[0] === "(tabs)";

  // Popping back to the tabs: stay up while the screen slides away, so its
  // padded bottom does not drag an empty band across the tabs' own bar.
  const [shown, setShown] = useState(wanted);
  useEffect(() => {
    if (wanted) {
      setShown(true);
      return;
    }
    if (!backOnTabs) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(false), POP_MS);
    return () => clearTimeout(timer);
  }, [wanted, backOnTabs]);

  const [keyboardUp, setKeyboardUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardUp(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  if (!shown || keyboardUp) return null;

  const items: OrbitBarItem[] = tabs.map((tab) => ({
    name: tab.name,
    label: tab.title,
    focused: tab.name === activeTab,
    icon: ({ color, size }) => tab.icon({ color, size }),
    onPress: () => {
      if (router.canDismiss()) router.dismissAll();
      if (tab.name !== activeTab) router.navigate(tab.href);
    },
  }));

  return (
    <View testID="root-tab-bar" pointerEvents="box-none" style={{ position: "absolute", start: 0, end: 0, bottom: 0 }}>
      <OrbitBarView items={items} />
    </View>
  );
}

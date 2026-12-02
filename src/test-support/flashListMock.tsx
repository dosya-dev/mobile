import { createElement, forwardRef, type ComponentType, type Ref } from "react";
import { FlatList, type FlatListProps, type ScrollViewProps } from "react-native";

type Props = Omit<FlatListProps<unknown>, "renderScrollComponent"> & {
  /** FlashList takes a component here; FlatList takes a function that renders one. */
  renderScrollComponent?: ComponentType<ScrollViewProps>;
};

/**
 * FlashList under jest. The real one measures layout to decide what to draw,
 * and jest has no layout, so it would draw nothing. This renders every item
 * through a FlatList: the tests are about what a list shows and does, not
 * about recycling. Wired up in jest-setup.ts.
 */
export const FlashList = forwardRef(function FlashList({ renderScrollComponent: Scroll, ...props }: Props, ref: Ref<FlatList<unknown>>) {
  return (
    <FlatList
      {...props}
      ref={ref}
      initialNumToRender={props.data?.length ?? 0}
      renderScrollComponent={Scroll ? (p) => createElement(Scroll, p) : undefined}
    />
  );
});

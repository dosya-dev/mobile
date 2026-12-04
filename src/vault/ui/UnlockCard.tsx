import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Text } from "@/ui/Text";
import { ErrorText } from "@/ui/ErrorText";
import { Icon } from "@/ui/Icon";
import { fonts } from "@/theme/fonts";
import { useColorTheme } from "@/theme/useColorTheme";
import { inputStartAlign } from "@/lib/direction";
import { useVault } from "@/vault/store";
import { useT } from "@/lib/i18n";
import { PrimaryPill, QuietButton } from "./onboarding/OnboardingFrame";
import { IconButton } from "@/ui/IconButton";

/**
 * The lock screen for a Vault that already exists on this account.
 *
 * Two ways in, one at a time: the passphrase, or the recovery key for the day
 * the passphrase is gone. Whichever field is showing is cleared after every
 * attempt, successful or not - the screen holds no secret between taps.
 *
 * `screen` (the default) fills the space it is given and centres itself, for
 * the Vault tab and a Space opened while locked. `card` is the compact block
 * other screens drop inline (Personas' first run).
 */
export function UnlockCard(props: { variant?: "screen" | "card" }) {
  const variant = props.variant ?? "screen";
  const t = useT();
  const { tokens } = useColorTheme();
  const busy = useVault((s) => s.busy);
  const error = useVault((s) => s.error);
  const [useRecoveryKey, setUseRecoveryKey] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  // The store keeps its error until the next attempt; once they start typing
  // again it has been read, so it steps aside.
  const [errorRead, setErrorRead] = useState(false);
  const submitted = useRef(false);
  const inputRef = useRef<TextInput>(null);

  const reduceMotion = useReducedMotion();
  const shake = useSharedValue(0);
  const pulse = useSharedValue(0);

  // A wrong answer shakes the field once, the way a lock refuses a key.
  useEffect(() => {
    if (busy || !submitted.current) return;
    submitted.current = false;
    if (!error || reduceMotion) return;
    shake.value = withSequence(
      withTiming(-10, { duration: 50 }),
      withTiming(10, { duration: 70 }),
      withTiming(-7, { duration: 70 }),
      withTiming(5, { duration: 60 }),
      withTiming(0, { duration: 50 }),
    );
  }, [busy, error, reduceMotion, shake]);

  // The rings round the lock breathe while the keys are being unwrapped.
  useEffect(() => {
    if (busy && !reduceMotion) {
      pulse.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else {
      cancelAnimation(pulse);
      pulse.value = withTiming(0, { duration: 200 });
    }
  }, [busy, reduceMotion, pulse]);

  const shakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shake.value }] })); // rtl-ok: physical geometry (a symmetric shake, the same in either direction)
  const innerRing = useAnimatedStyle(() => ({ transform: [{ scale: 1 + pulse.value * 0.06 }], opacity: 1 - pulse.value * 0.3 }));
  const outerRing = useAnimatedStyle(() => ({ transform: [{ scale: 1 + pulse.value * 0.1 }], opacity: 1 - pulse.value * 0.5 }));

  const value = useRecoveryKey ? recoveryKey : passphrase;
  const showError = !!error && !errorRead;

  const submit = () => {
    if (value.length === 0 || busy) return;
    submitted.current = true;
    setErrorRead(false);
    if (useRecoveryKey) {
      setRecoveryKey("");
      void useVault.getState().unlockWithRecoveryKey(value);
    } else {
      setPassphrase("");
      void useVault.getState().unlock(value);
    }
  };

  const onChange = (text: string) => {
    if (error) setErrorRead(true);
    if (useRecoveryKey) setRecoveryKey(text);
    else setPassphrase(text);
  };

  const toggleMode = () => {
    // Whatever was typed into the other field goes with the switch.
    setPassphrase("");
    setRecoveryKey("");
    setVisible(false);
    setErrorRead(true);
    setUseRecoveryKey((on) => !on);
  };

  const borderColor = showError ? tokens.destructive : focused ? tokens.primary : tokens.border;
  const label = useRecoveryKey ? t("vault.label.recoveryKey") : t("vault.label.passphrase");

  const field = (
    <Animated.View style={shakeStyle}>
      <Pressable
        accessible={false}
        onPress={() => inputRef.current?.focus()}
        className="h-14 flex-row items-center gap-3 rounded-2xl bg-card px-4"
        style={{ borderWidth: focused || showError ? 1.5 : 1, borderColor }}
      >
        <Icon
          name={useRecoveryKey ? "key-outline" : "lock-closed-outline"}
          size={18}
          color={showError ? tokens.destructive : focused ? tokens.primary : tokens.mutedForeground}
        />
        <TextInput
          ref={inputRef}
          testID={useRecoveryKey ? "vault-recovery-key" : "vault-unlock-pass"}
          className="h-full flex-1 text-foreground"
          style={
            useRecoveryKey
              ? { fontFamily: fonts.mono, fontSize: 15, letterSpacing: 0.5, ...inputStartAlign() }
              : { fontFamily: fonts.regular, fontSize: 16, ...inputStartAlign() }
          }
          accessibilityLabel={label}
          placeholder={label}
          placeholderTextColor={tokens.mutedForeground}
          value={value}
          onChangeText={onChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          secureTextEntry={!useRecoveryKey && !visible}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete={useRecoveryKey ? "off" : "current-password"}
          textContentType={useRecoveryKey ? "none" : "password"}
          returnKeyType="go"
          onSubmitEditing={submit}
          editable={!busy}
        />
        {!useRecoveryKey ? (
          <IconButton
            testID="vault-unlock-pass-eye"
            onPress={() => setVisible((v) => !v)}
            accessibilityLabel={visible ? t("common.accessibility.hidePassword") : t("common.accessibility.showPassword")}
            hitSlop={10}
            icon={visible ? "eye-off-outline" : "eye-outline"}
            size={20}
            color={tokens.mutedForeground}
          />
        ) : null}
      </Pressable>
      {showError ? (
        <View className="mt-2.5 flex-row items-start gap-1.5 px-1" accessibilityLiveRegion="polite">
          <Icon name="alert-circle-outline" size={16} color={tokens.destructive} />
          <ErrorText className="flex-1 text-sm text-destructive">{error}</ErrorText>
        </View>
      ) : null}
    </Animated.View>
  );

  const actions = (
    <View className="gap-1">
      <PrimaryPill
        title={useRecoveryKey ? t("vault.action.unlockWithRecoveryKey") : t("common.action.unlock")}
        testID={useRecoveryKey ? "vault-recovery-submit" : "vault-unlock-submit"}
        disabled={value.length === 0 && !busy}
        loading={busy}
        onPress={submit}
      />
      <QuietButton
        testID="vault-recovery-toggle"
        title={useRecoveryKey ? t("vault.action.useYourPassphrase") : t("vault.action.useRecoveryKey")}
        onPress={toggleMode}
      />
    </View>
  );

  if (variant === "card") {
    return (
      <View className="gap-4 rounded-3xl border border-border bg-card p-5">
        <View className="flex-row items-center gap-3.5">
          <View className="h-12 w-12 items-center justify-center rounded-2xl bg-primary">
            <Icon name={useRecoveryKey ? "key-outline" : "lock-closed-outline"} size={22} color={tokens.primaryForeground} />
          </View>
          <View className="flex-1">
            <Text accessibilityRole="header" className="text-lg text-foreground" style={{ fontFamily: fonts.bold }}>
              {t("vault.label.unlockYourVault")}
            </Text>
            <Text className="text-sm text-muted-foreground">{t("vault.description.yourVaultStaysLockedUntilYouUnlockItOnThisPhone")}</Text>
          </View>
        </View>
        {field}
        {actions}
      </View>
    );
  }

  return (
    <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView
        testID="vault-unlock"
        className="flex-1"
        contentContainerClassName="flex-grow justify-center py-6"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View className="items-center" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View className="h-[168px] w-[168px] items-center justify-center">
            <Animated.View className="absolute h-[168px] w-[168px] rounded-full border border-border" style={outerRing} />
            <Animated.View className="absolute h-[128px] w-[128px] rounded-full border border-border bg-card" style={innerRing} />
            <View
              className="h-[88px] w-[88px] items-center justify-center rounded-[26px] bg-primary"
              style={{ shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: 0, height: 10 }, elevation: 8 }}
            >
              <View className="absolute inset-1.5 rounded-[21px] border border-primary-foreground/20" />
              <Icon name={useRecoveryKey ? "key-outline" : "lock-closed-outline"} size={34} color={tokens.primaryForeground} />
            </View>
          </View>
        </View>

        <View className="mb-6 mt-[18px] items-center gap-2 px-2">
          <Text accessibilityRole="header" className="text-center text-[28px] leading-tight text-foreground" style={{ fontFamily: fonts.bold }}>
            {t("vault.label.unlockYourVault")}
          </Text>
          <Text className="text-center text-base leading-6 text-muted-foreground">
            {t("vault.description.yourVaultStaysLockedUntilYouUnlockItOnThisPhone")}
          </Text>
        </View>

        <View className="gap-[18px]">
          {field}
          {actions}
        </View>

        <View className="mt-3.5 items-center">
          <View className="h-8 flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3">
            <Icon name="shield-checkmark-outline" size={14} color={tokens.brandText} />
            <Text className="text-xs" style={{ color: tokens.brandText, fontFamily: fonts.medium }}>
              {t("vault.label.endToEndEncrypted")}
            </Text>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

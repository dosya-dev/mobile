import { useState } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { Text } from "@/ui/Text";
import { ErrorBanner } from "@/ui/ErrorText";
import { useAuthStore } from "@/auth/authStore";
import { fonts } from "@/theme/fonts";
import { AuthCard } from "@/ui/AuthCard";
import { BrandHeader } from "@/ui/BrandHeader";
import { TextField } from "@/ui/TextField";
import { Button } from "@/ui/Button";
import { useT } from "@/lib/i18n";

export default function TwoFactorScreen() {
  const t = useT();
  const [code, setCode] = useState("");
  const [isRecovery, setIsRecovery] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submit2fa = useAuthStore((s) => s.submit2fa);
  const pending = useAuthStore((s) => s.pending2fa);
  const error = useAuthStore((s) => s.error);
  const cancelPendingStep = useAuthStore((s) => s.cancelPendingStep);
  const router = useRouter();

  const onSubmit = async () => {
    setSubmitting(true);
    await submit2fa(code.trim(), isRecovery);
    setSubmitting(false);
  };

  const hint = isRecovery
    ? t("two-factor.label.enterOneOfYourRecoveryCodes")
    : pending?.method === "email"
      ? t("common.label.enterTheCodeWeEmailedYou")
      : t("two-factor.label.enterTheCodeFromYourAuthenticatorApp");

  return (
    <AuthCard>
      <BrandHeader title={t("common.heading.twoFactorAuthentication")} subtitle={hint} />

      <ErrorBanner message={error} />

      <TextField
        label={isRecovery ? t("two-factor.label.recoveryCode") : t("common.label.code")}
        testID="code"
        value={code}
        onChangeText={setCode}
        keyboardType={isRecovery ? "default" : "number-pad"}
        autoCapitalize="none"
        textContentType={isRecovery ? "none" : "oneTimeCode"}
        autoComplete={isRecovery ? "off" : "one-time-code"}
      />

      <Button title={t("common.action.verify")} onPress={onSubmit} loading={submitting} testID="verify" />
      <View className="h-3" />
      <Button
        title={isRecovery ? t("two-factor.action.useAuthenticatorCode") : t("two-factor.action.useARecoveryCode")}
        variant="ghost"
        onPress={() => setIsRecovery((v) => !v)}
        testID="toggle-recovery"
      />
      <View className="mt-6 flex-row justify-center">
        <Pressable
          testID="back-to-login"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => {
            // Clear the pending step first: the root layout redirects back here while it is set.
            cancelPendingStep();
            router.replace("/(auth)/login");
          }}
        >
          <Text className="text-sm text-muted-foreground underline" style={{ fontFamily: fonts.regular }}>
            {t("reset-password.action.backToLogIn")}
          </Text>
        </Pressable>
      </View>
    </AuthCard>
  );
}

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

export default function VerifyScreen() {
  const t = useT();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const verifyEmail = useAuthStore((s) => s.verifyEmail);
  const email = useAuthStore((s) => s.pendingVerificationEmail);
  const error = useAuthStore((s) => s.error);
  const cancelPendingStep = useAuthStore((s) => s.cancelPendingStep);
  const router = useRouter();

  const onSubmit = async () => {
    setSubmitting(true);
    await verifyEmail(code.trim());
    setSubmitting(false);
  };

  return (
    <AuthCard>
      <BrandHeader
        title={t("verify.heading.verifyYourEmail")}
        subtitle={email ? t("verify.label.enterTheCodeWeEmailedToEmail", { email }) : t("common.label.enterTheCodeWeEmailedYou")}
      />

      <ErrorBanner message={error} />

      <TextField label={t("common.label.verificationCode")} testID="code" value={code} onChangeText={setCode} keyboardType="number-pad" autoCapitalize="none" textContentType="oneTimeCode" autoComplete="one-time-code" placeholder="123456" />

      <Button title={t("common.action.verify")} onPress={onSubmit} loading={submitting} testID="verify" />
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

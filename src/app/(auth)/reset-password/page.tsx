import { AuthCard } from "@/features/auth/auth-card.tsx";
import { ResetPasswordForm } from "@/features/auth/reset-password-form.tsx";

export const metadata = { title: "Reset password" };

export default function ResetPasswordPage() {
  return (
    <AuthCard title="Set a new password">
      <ResetPasswordForm />
    </AuthCard>
  );
}

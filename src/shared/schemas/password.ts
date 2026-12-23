import { z } from "zod";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/shared/auth/password-policy.ts";

const newPassword = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`);

export const passwordChangeSchema = z
  .strictObject({
    currentPassword: z.string().min(1, "Enter your current password.").max(PASSWORD_MAX_LENGTH),
    newPassword,
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    error: "Choose a password that differs from the current one.",
  });
export type PasswordChangeInput = z.infer<typeof passwordChangeSchema>;

/** Completes a reset with the token from `pnpm prod:reset-password`. */
export const passwordResetSchema = z.strictObject({
  token: z.string().trim().min(20, "Open the whole link from the command.").max(200),
  newPassword,
});
export type PasswordResetInput = z.infer<typeof passwordResetSchema>;

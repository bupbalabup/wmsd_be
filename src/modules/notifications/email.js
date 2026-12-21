import { randomUUID } from "node:crypto";
import { Notification, User } from "../../models/runtime.js";
import { hasPermission } from "../../shared/utils/access.js";
import { createMailTransport, isMailConfigured, publicAppUrl, sendMail } from "../../shared/utils/mailer.js";
import { canReadSource, notificationHref } from "./sources.js";

// Email copies of in-app notifications (user decision 23/11/2026).
// Enabled when mail is configured (SMTP_HOST + sender or MAIL_TRANSPORT=console) unless NOTIFICATION_EMAIL=off.
// Each notification is emailed at most once to its recipient's account email; up to 5 attempts, then FAILED.

export const MAX_EMAIL_ATTEMPTS = 5;

export function notificationEmailEnabled(env = process.env) {
  if (String(env.NOTIFICATION_EMAIL ?? "").toLowerCase() === "off") return false;
  return isMailConfigured(env);
}

/** emailDelivery for a new notification: PENDING only when email is enabled and the user has an address. */
export const initialEmailDelivery = (user) => ({
  status: notificationEmailEnabled() && user?.email ? "PENDING" : "SKIPPED",
  attempts: 0,
});

const linkFor = (notification) => {
  const base = publicAppUrl();
  const path = notificationHref(notification);
  return base && path ? `${base}${path}` : null;
};

export const notificationMail = (notification, user) => ({
  subject: `[Tân Thương] ${notification.title}`,
  text: [
    `Xin chào ${user.fullName},`, "",
    notification.title,
    notification.message !== notification.title ? notification.message : "",
    linkFor(notification) ? `Xem chi tiết: ${linkFor(notification)}` : "Đăng nhập hệ thống Tân Thương để xem chi tiết.", "",
    "Thư này được gửi tự động từ thông báo trong hệ thống; vui lòng không trả lời.",
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n"),
});

/** Sends up to `limit` pending notification emails. Returns how many were attempted. */
export async function processNotificationEmails(limit = 20) {
  if (!notificationEmailEnabled()) return 0;
  const releaseFields = {
    "emailDelivery.leaseToken": 1,
    "emailDelivery.leaseUntil": 1,
    "emailDelivery.nextAttemptAt": 1,
  };
  let transport = null;
  let attempted = 0;
  try {
    for (; attempted < limit; attempted += 1) {
      const now = new Date();
      const leaseToken = randomUUID();
      const leaseUntil = new Date(now.getTime() + 120_000);
      // Claim one row with a lease; a concurrent worker cannot claim the same notification.
      const notification = await Notification.findOneAndUpdate(
        {
          archivedAt: null,
          "emailDelivery.attempts": { $lt: MAX_EMAIL_ATTEMPTS },
          $or: [
            { "emailDelivery.status": "PENDING", "emailDelivery.nextAttemptAt": { $exists: false } },
            { "emailDelivery.status": "PENDING", "emailDelivery.nextAttemptAt": null },
            { "emailDelivery.status": "PENDING", "emailDelivery.nextAttemptAt": { $lte: now } },
            { "emailDelivery.status": "PROCESSING", "emailDelivery.leaseUntil": { $lte: now } },
          ],
        },
        {
          $set: {
            "emailDelivery.status": "PROCESSING",
            "emailDelivery.leaseToken": leaseToken,
            "emailDelivery.leaseUntil": leaseUntil,
          },
          $inc: { "emailDelivery.attempts": 1 },
        },
        { sort: { occurredAt: 1 }, returnDocument: "after", timestamps: false },
      ).lean();
      if (!notification) break;
      const claimed = { _id: notification._id, "emailDelivery.leaseToken": leaseToken };
      if (notification.readAt != null) {
        await Notification.updateOne(
          claimed,
          { $set: { "emailDelivery.status": "SKIPPED" }, $unset: releaseFields },
          { timestamps: false },
        );
        continue;
      }
      const user = await User.findById(notification.recipientId)
        .select("fullName email isActive roleId warehouseIds")
        .populate("roleId")
        .lean();
      if (
        !user?.isActive ||
        !user.email ||
        !hasPermission(user, "notification:read") ||
        !(await canReadSource(user, notification))
      ) {
        await Notification.updateOne(
          claimed,
          { $set: { "emailDelivery.status": "SKIPPED" }, $unset: releaseFields },
          { timestamps: false },
        );
        continue;
      }
      try {
        if (!transport && process.env.MAIL_TRANSPORT !== "console") {
          transport = await createMailTransport({ pool: true });
        }
        await sendMail({ to: user.email, ...notificationMail(notification, user), transport });
        await Notification.updateOne(
          claimed,
          {
            $set: { "emailDelivery.status": "SENT", "emailDelivery.sentAt": new Date() },
            $unset: { ...releaseFields, "emailDelivery.lastError": 1 },
          },
          { timestamps: false },
        );
      } catch (error) {
        const smtpCode = Number(error?.details?.smtpCode ?? 0);
        const isRecipientError = [550, 551, 552, 553, 554].includes(smtpCode);
        const lastError = String(error?.message ?? error).slice(0, 500);
        if (isRecipientError || notification.emailDelivery.attempts >= MAX_EMAIL_ATTEMPTS) {
          await Notification.updateOne(
            claimed,
            { $set: { "emailDelivery.status": "FAILED", "emailDelivery.lastError": lastError }, $unset: releaseFields },
            { timestamps: false },
          );
          if (isRecipientError) continue;
          break;
        }
        const nextAttemptAt = new Date(Date.now() + 30_000 * 2 ** (notification.emailDelivery.attempts - 1));
        await Notification.updateOne(
          claimed,
          {
            $set: {
              "emailDelivery.status": "PENDING",
              "emailDelivery.nextAttemptAt": nextAttemptAt,
              "emailDelivery.lastError": lastError,
            },
            $unset: { "emailDelivery.leaseToken": 1, "emailDelivery.leaseUntil": 1 },
          },
          { timestamps: false },
        );
        // Mail server trouble affects every message; stop this round and retry on the next run.
        break;
      }
    }
  } finally {
    transport?.close?.();
  }
  return attempted;
}

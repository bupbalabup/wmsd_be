import { Schema, options, text, ref, refs, date } from "./model-utils.js";
import { optional, origin } from "./schema-helpers.js";

import { createNotificationEmailDeliverySchema } from "./notification-email-delivery.schema.js";

// Collection: notifications
export function createNotificationSchema() {
  const notifications = new Schema(
    {
      recipientId: ref("User"),
      type: text(80),
      eventKey: text(160),
      dedupKey: text(400, { unique: true }),
      ...origin(),
      warehouseIds: refs("Warehouse"),
      targetAction: { type: String, enum: ['inspect', 'supplier'] },
      title: text(200),
      message: text(2000),
      occurredAt: date(),
      readAt: date(false),
      archivedAt: date(false),
      conditionKey: optional(160),
      conditionState: optional(40),
      evaluatedAt: date(false),
      emailDelivery: createNotificationEmailDeliverySchema(),
    },
    options("notifications"),
  );
  notifications.index({ recipientId: 1, readAt: 1, createdAt: -1 });
  notifications.index({ recipientId: 1, archivedAt: 1, occurredAt: -1, _id: -1 });
  notifications.index({
    "emailDelivery.status": 1,
    archivedAt: 1,
    "emailDelivery.nextAttemptAt": 1,
    occurredAt: 1,
  });
  notifications.index({ conditionKey: 1, conditionState: 1, recipientId: 1 });
  return notifications;
}

import { Router } from "express";
import { sendError } from "../error-response.js";
import {
  getNotifications,
  getArchivedNotifications,
  getUnreadNotificationCount,
  getUnreadCountByType,
  markNotificationRead,
  markNotificationUnread,
  markAllNotificationsRead,
  archiveNotification,
  unarchiveNotification,
  deleteNotification,
  searchNotifications,
  getNotificationsByType,
  getNotificationPreference,
  upsertNotificationPreference,
  createSystemNotification,
  shouldSendNotification,
  NOTIFICATION_TYPES,
  getNotificationsWithFilters,
  countNotificationsWithFilters,
  getNotificationsForExport,
  deleteNotificationsOlderThan,
} from "../database/notifications.js";
import { sendNotification } from "../websocket.js";
import { sendEventSms } from "../services/sms-notifications.js";

export const notificationsRouter = Router();

// Event types this generic /send endpoint also fans out to SMS for (#927),
// mapped to the params each SMS template builder expects.
const SMS_EVENT_PARAM_KEYS = {
  large_payout: ["amount", "contractId"],
  dispute_opened: ["ticketId"],
  payment_failed: ["contractId", "reason"],
};

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 100;
const EXPORT_FORMATS = ["csv", "json"];
const DEFAULT_RETENTION_DAYS = 30;

function parsePagination(query) {
  const rawLimit = query.limit;
  const rawOffset = query.offset;

  let limit = DEFAULT_PAGE_LIMIT;
  if (rawLimit !== undefined && rawLimit !== "") {
    if (!/^\d+$/.test(String(rawLimit))) {
      return { error: "limit must be a positive integer" };
    }
    limit = parseInt(String(rawLimit), 10);
    if (limit < 1 || limit > MAX_PAGE_LIMIT) {
      return { error: `limit must be between 1 and ${MAX_PAGE_LIMIT}` };
    }
  }

  let offset = 0;
  if (rawOffset !== undefined && rawOffset !== "") {
    if (!/^\d+$/.test(String(rawOffset))) {
      return { error: "offset must be a non-negative integer" };
    }
    offset = parseInt(String(rawOffset), 10);
  }

  return { limit, offset };
}

function parseDateParam(value, name) {
  if (value === undefined || value === "") return { value: null };
  const str = String(value);
  const date = new Date(str);
  if (Number.isNaN(date.getTime())) {
    return { error: `${name} must be a valid ISO date` };
  }
  return { value: date.toISOString() };
}

function parseDateRange(query) {
  const since = parseDateParam(query.since, "since");
  if (since.error) return { error: since.error };
  const until = parseDateParam(query.until, "until");
  if (until.error) return { error: until.error };
  if (since.value && until.value && new Date(since.value) > new Date(until.value)) {
    return { error: "since must be before or equal to until" };
  }
  return { since: since.value, until: until.value };
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const str = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function notificationsToCsv(notifications) {
  const columns = [
    "id",
    "wallet_address",
    "type",
    "title",
    "message",
    "data",
    "channel",
    "read",
    "archived",
    "created_at",
  ];
  const lines = [columns.join(",")];
  for (const n of notifications) {
    lines.push(
      columns
        .map((col) => {
          if (col === "read") return csvEscape(n.is_read ?? n.read);
          if (col === "archived") return csvEscape(n.is_archived ?? n.archived);
          return csvEscape(n[col]);
        })
        .join(",")
    );
  }
  return lines.join("\n");
}

notificationsRouter.get("/:walletAddress", (req, res) => {
  try {
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      return sendError(res, 400, "invalid_pagination", pagination.error);
    }
    const range = parseDateRange(req.query);
    if (range.error) {
      return sendError(res, 400, "invalid_date_range", range.error);
    }

    const { limit, offset } = pagination;
    const { since, until } = range;
    const walletAddress = req.params.walletAddress;

    const notifications = getNotificationsWithFilters(walletAddress, {
      limit,
      offset,
      since,
      until,
    });
    const total = countNotificationsWithFilters(walletAddress, { since, until });
    const unreadCount = getUnreadNotificationCount(walletAddress);

    res.json({
      success: true,
      data: notifications,
      unreadCount,
      pagination: { total, limit, offset },
    });
  } catch (err) {
    sendError(res, 500, "notifications_fetch_error", err.message);
  }
});

notificationsRouter.get("/:walletAddress/export", (req, res) => {
  try {
    const format = String(req.query.format ?? "json").toLowerCase();
    if (!EXPORT_FORMATS.includes(format)) {
      return sendError(
        res,
        400,
        "invalid_format",
        `Invalid export format. Valid formats: ${EXPORT_FORMATS.join(", ")}`
      );
    }
    const range = parseDateRange(req.query);
    if (range.error) {
      return sendError(res, 400, "invalid_date_range", range.error);
    }

    const walletAddress = req.params.walletAddress;
    const notifications = getNotificationsForExport(walletAddress, {
      since: range.since,
      until: range.until,
    });

    const filename = `notifications-${walletAddress}-${new Date()
      .toISOString()
      .slice(0, 10)}.${format}`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      return res.send(notificationsToCsv(notifications));
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.send(JSON.stringify({ success: true, data: notifications }, null, 2));
  } catch (err) {
    sendError(res, 500, "notifications_export_error", err.message);
  }
});

notificationsRouter.get("/:walletAddress/unread-count", (req, res) => {
  try {
    const count = getUnreadNotificationCount(req.params.walletAddress);
    res.json({ success: true, count });
  } catch (err) {
    sendError(res, 500, "unread_count_error", err.message);
  }
});

notificationsRouter.get("/:walletAddress/by-type/:type", (req, res) => {
  try {
    const { walletAddress, type } = req.params;
    const limit = parseInt(req.query.limit ?? "50");
    const offset = parseInt(req.query.offset ?? "0");

    if (!NOTIFICATION_TYPES.includes(type)) {
      return sendError(
        res,
        400,
        "invalid_type",
        `Invalid notification type. Valid types: ${NOTIFICATION_TYPES.join(", ")}`
      );
    }

    const notifications = getNotificationsByType(walletAddress, type, limit, offset);
    res.json({ success: true, data: notifications });
  } catch (err) {
    sendError(res, 500, "notifications_by_type_error", err.message);
  }
});

notificationsRouter.get("/:walletAddress/search", (req, res) => {
  try {
    const { walletAddress } = req.params;
    const query = req.query.q;
    const limit = parseInt(req.query.limit ?? "50");
    const offset = parseInt(req.query.offset ?? "0");

    if (!query || typeof query !== "string") {
      return sendError(res, 400, "missing_query", "Search query parameter 'q' is required");
    }

    const results = searchNotifications(walletAddress, query, limit, offset);
    res.json({ success: true, data: results, count: results.length });
  } catch (err) {
    sendError(res, 500, "search_error", err.message);
  }
});

notificationsRouter.get("/:walletAddress/unread-by-type", (req, res) => {
  try {
    // #1180: was one getNotificationsByType(..., limit: 1, ...) call per
    // NOTIFICATION_TYPES entry, which could never report more than "0 or
    // 1" unread for any type regardless of the real count. A single
    // GROUP BY query returns the actual per-type count in one call, and
    // (like the loop it replaces) a type with zero unread rows is simply
    // absent from the result rather than present with a 0 value.
    const counts = getUnreadCountByType(req.params.walletAddress);
    res.json({ success: true, data: counts });
  } catch (err) {
    sendError(res, 500, "unread_by_type_error", err.message);
  }
});

notificationsRouter.post("/:id/read", (req, res) => {
  try {
    markNotificationRead(parseInt(req.params.id));
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, "mark_read_error", err.message);
  }
});

notificationsRouter.post("/:id/unread", (req, res) => {
  try {
    markNotificationUnread(parseInt(req.params.id));
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, "mark_unread_error", err.message);
  }
});

notificationsRouter.post("/read-all/:walletAddress", (req, res) => {
  try {
    markAllNotificationsRead(req.params.walletAddress);
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, "mark_all_read_error", err.message);
  }
});

notificationsRouter.post("/:id/archive", (req, res) => {
  try {
    archiveNotification(parseInt(req.params.id));
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, "archive_error", err.message);
  }
});

notificationsRouter.post("/:id/unarchive", (req, res) => {
  try {
    unarchiveNotification(parseInt(req.params.id));
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, "unarchive_error", err.message);
  }
});

notificationsRouter.get("/:walletAddress/archived", (req, res) => {
  try {
    const limit = parseInt(req.query.limit ?? "50");
    const offset = parseInt(req.query.offset ?? "0");
    const notifications = getArchivedNotifications(req.params.walletAddress, limit, offset);
    res.json({ success: true, data: notifications });
  } catch (err) {
    sendError(res, 500, "archived_fetch_error", err.message);
  }
});

notificationsRouter.delete("/:id", (req, res) => {
  try {
    deleteNotification(parseInt(req.params.id));
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, "delete_error", err.message);
  }
});

notificationsRouter.post("/send", async (req, res) => {
  try {
    const { walletAddress, type, title, message, data, channel } = req.body;
    if (!walletAddress || !type || !title) {
      return sendError(
        res,
        400,
        "validation_error",
        "walletAddress, type, and title are required"
      );
    }

    if (!shouldSendNotification(walletAddress, type)) {
      return res.json({
        success: true,
        data: null,
        suppressed: true,
        reason: "User preference or quiet hours",
      });
    }

    const notification = createSystemNotification(walletAddress, type, title, message, data, channel);
    sendNotification(walletAddress, notification);

    const paramKeys = SMS_EVENT_PARAM_KEYS[type];
    if (paramKeys) {
      const templateParams = Object.fromEntries(
        paramKeys.map((key) => [key, data?.[key]])
      );
      await sendEventSms(walletAddress, type, templateParams);
    }

    res.json({ success: true, data: notification });
  } catch (err) {
    sendError(res, 500, "send_error", err.message);
  }
});

notificationsRouter.get("/preferences/:walletAddress", (req, res) => {
  try {
    const prefs = getNotificationPreference(req.params.walletAddress);
    res.json({ success: true, data: prefs });
  } catch (err) {
    sendError(res, 500, "prefs_fetch_error", err.message);
  }
});

export function runNotificationRetention(days = DEFAULT_RETENTION_DAYS) {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  return deleteNotificationsOlderThan(cutoff);
}

export function startNotificationRetentionScheduler() {
  const rawDays = process.env.NOTIFICATION_RETENTION_DAYS;
  const parsed = rawDays !== undefined ? parseInt(rawDays, 10) : DEFAULT_RETENTION_DAYS;
  const days = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_DAYS;
  const intervalMs = 24 * 60 * 60 * 1000;

  const run = () => {
    try {
      runNotificationRetention(days);
    } catch (err) {
      console.error("Notification retention job failed:", err.message);
    }
  };

  run();
  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

notificationsRouter.post("/preferences", (req, res) => {
  try {
    const { walletAddress } = req.body;
    if (!walletAddress) {
      return sendError(res, 400, "validation_error", "walletAddress is required");
    }
    const prefs = upsertNotificationPreference({
      walletAddress,
      email_enabled: req.body.email_enabled ?? true,
      in_app_enabled: req.body.in_app_enabled ?? true,
      sms_enabled: req.body.sms_enabled ?? false,
      push_enabled: req.body.push_enabled ?? false,
      notify_distribution: req.body.notify_distribution ?? true,
      notify_payment: req.body.notify_payment ?? true,
      notify_failure: req.body.notify_failure ?? true,
      notify_hold: req.body.notify_hold ?? true,
      notify_dispute_created: req.body.notify_dispute_created ?? true,
      notify_dispute_resolved: req.body.notify_dispute_resolved ?? true,
      notify_reputation_changed: req.body.notify_reputation_changed ?? false,
      notify_governance: req.body.notify_governance ?? true,
      notify_security_alert: req.body.notify_security_alert ?? true,
      frequency: req.body.frequency ?? "immediate",
      quiet_hours_enabled: req.body.quiet_hours_enabled ?? false,
      quiet_hours_start: req.body.quiet_hours_start ?? 21,
      quiet_hours_end: req.body.quiet_hours_end ?? 9,
      channel_preferences: req.body.channel_preferences
        ? JSON.stringify(req.body.channel_preferences)
        : undefined,
    });
    res.json({ success: true, data: prefs });
  } catch (err) {
    sendError(res, 500, "prefs_save_error", err.message);
  }
});

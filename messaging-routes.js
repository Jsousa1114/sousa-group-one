"use strict";
const { appName } = require("./platform");
const express = require("express");
const { randomUUID } = require("node:crypto");
const { auth, profile } = require("./auth-middleware");
const { wrap } = require("./auth-routes");
const D = require("./domain");
const { loadState, persistedState } = require("./db");
const storage = require("./storage");

let webPush = null;
try {
  webPush = require("web-push");
} catch {}

function routes(db) {
  const r = express.Router();
  r.use(auth(db));

  async function stateRow() {
    return loadState(db);
  }
  async function context(user) {
    const row = await stateRow();
    return {
      row,
      data: D.normalize(row.data),
      view: D.viewState(row.data, user),
      user: D.effectiveUser(row.data, user),
    };
  }
  function visibleMessage(ctx, id) {
    const message = ctx.view.messages.find((m) => D.same(m.id, id));
    if (!message) D.fail("Message introuvable.", 404);
    return message;
  }
  async function conversation(ctx, key) {
    if (typeof key !== "string" || key.length > 180)
      D.fail("Conversation invalide.");
    if (key.startsWith("thread:")) {
      const id = key.slice(7),
        thread = ctx.view.messageThreads.find((t) => D.same(t.id, id));
      if (!thread) D.fail("Conversation non autorisée.", 403);
      return { key, type: "thread", thread, participantIds: thread.participants || [] };
    }
    if (key.startsWith("direct:")) {
      const id = Number(key.slice(7));
      if (!Number.isSafeInteger(id)) D.fail("Contact invalide.");
      const contact = (
        await db.query(
          "SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL AND disabled=false",
          [id],
        )
      ).rows[0];
      if (!contact || !D.canContact(ctx.user, contact, ctx.data))
        D.fail("Contact non autorisé.", 403);
      return {
        key,
        type: "direct",
        contact,
        participantIds: [String(ctx.user.id), String(contact.id)],
      };
    }
    D.fail("Conversation invalide.");
  }
  async function hydrateMessages(messages) {
    if (!messages.length) return messages;
    const ids = messages.map((m) => String(m.id));
    const [readsResult, overridesResult] = await Promise.all([
      db.query(
        "SELECT message_id,user_id FROM message_reads WHERE message_id=ANY($1::text[])",
        [ids],
      ),
      db.query(
        "SELECT message_id,edited_text,edited_encryption,edited_at,deleted_for_all,deleted_at FROM message_overrides WHERE message_id=ANY($1::text[])",
        [ids],
      ),
    ]);
    const reads = new Map();
    for (const row of readsResult.rows) {
      const key = String(row.message_id);
      if (!reads.has(key)) reads.set(key, []);
      reads.get(key).push(String(row.user_id));
    }
    const overrides = new Map(
      overridesResult.rows.map((row) => [String(row.message_id), row]),
    );
    return messages.map((source) => {
      const message = { ...source };
      message.readBy = [
        ...new Set([
          ...(message.readBy || []).map(String),
          ...(reads.get(String(message.id)) || []),
        ]),
      ];
      const override = overrides.get(String(message.id));
      if (override?.edited_at && !override.deleted_for_all) {
        message.text = override.edited_encryption ? "" : override.edited_text || "";
        if (override.edited_encryption)
          message.encryption = override.edited_encryption;
        message.editedAt = override.edited_at;
      }
      if (override?.deleted_for_all) {
        message.text = "";
        message.attachment = null;
        message.sharedRef = null;
        message.encryption = null;
        message.deletedForAll = true;
        message.deletedAt = override.deleted_at;
      }
      return message;
    });
  }

  function configurePush() {
    if (
      !webPush ||
      !process.env.VAPID_PUBLIC_KEY ||
      !process.env.VAPID_PRIVATE_KEY
    )
      return false;
    webPush.setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:notifications@sousa-group.local",
      process.env.VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY,
    );
    return true;
  }

  r.get("/push/key", (req, res) =>
    res.json({
      publicKey: process.env.VAPID_PUBLIC_KEY || "",
      available: !!(
        webPush &&
        process.env.VAPID_PUBLIC_KEY &&
        process.env.VAPID_PRIVATE_KEY
      ),
    }),
  );

  r.get(
    "/history",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        key = String(req.query.key || ""),
        conv = await conversation(ctx, key),
        limit = Math.min(100, Math.max(20, Number(req.query.limit) || 100));
      let messages = ctx.view.messages.filter((message) =>
        conv.type === "thread"
          ? D.same(message.threadId, conv.thread.id)
          : !message.threadId &&
            ((D.same(message.senderId, ctx.user.id) &&
              D.same(message.recipientId, conv.contact.id)) ||
              (D.same(message.senderId, conv.contact.id) &&
                D.same(message.recipientId, ctx.user.id))),
      );
      messages.sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
          String(a.id).localeCompare(String(b.id)),
      );
      const beforeId = String(req.query.beforeId || "");
      let end = messages.length;
      if (beforeId) {
        const index = messages.findIndex((message) => D.same(message.id, beforeId));
        if (index >= 0) end = index;
      }
      const start = Math.max(0, end - limit),
        page = await hydrateMessages(messages.slice(start, end));
      res.set("Cache-Control", "private, no-store").json({
        messages: page,
        total: messages.length,
        hasMore: start > 0,
        nextBeforeId: page[0]?.id || null,
      });
    }),
  );
  r.post(
    "/push/subscription",
    wrap(async (req, res) => {
      const sub = req.body?.subscription;
      if (
        !sub?.endpoint ||
        !sub?.keys?.p256dh ||
        !sub?.keys?.auth ||
        String(sub.endpoint).length > 3000
      )
        D.fail("Abonnement push invalide.");
      await db.query(
        `INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(user_id,endpoint)
         DO UPDATE SET p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,updated_at=NOW()`,
        [req.user.id, sub.endpoint, sub.keys.p256dh, sub.keys.auth],
      );
      res.json({ ok: true });
    }),
  );
  r.delete(
    "/push/subscription",
    wrap(async (req, res) => {
      const endpoint = String(req.body?.endpoint || "");
      if (endpoint)
        await db.query(
          "DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2",
          [req.user.id, endpoint],
        );
      res.json({ ok: true });
    }),
  );

  r.post(
    "/presence",
    wrap(async (req, res) => {
      const typingKey = req.body?.typingKey
        ? String(req.body.typingKey).slice(0, 180)
        : null;
      if (typingKey) {
        const ctx = await context(req.user);
        await conversation(ctx, typingKey);
      }
      await db.query(
        `INSERT INTO user_presence(user_id,last_seen,typing_key,typing_until)
         VALUES($1,NOW(),$2::text,CASE WHEN $2::text IS NULL THEN NULL ELSE NOW()+INTERVAL '6 seconds' END)
         ON CONFLICT(user_id) DO UPDATE SET
           last_seen=NOW(),
           typing_key=EXCLUDED.typing_key,
           typing_until=EXCLUDED.typing_until`,
        [req.user.id, typingKey],
      );
      res.json({ ok: true, at: new Date().toISOString() });
    }),
  );
  r.get(
    "/presence",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        users = (
          await db.query(
            "SELECT id,name,role,company,employee_id,client_id,disabled,deleted_at FROM users WHERE deleted_at IS NULL AND disabled=false",
          )
        ).rows.filter(
          (u) =>
            D.same(u.id, req.user.id) ||
            D.canContact(ctx.user, u, ctx.data),
        ),
        ids = users.map((u) => Number(u.id)),
        rows = ids.length
          ? (
              await db.query(
                "SELECT user_id,last_seen,typing_key,typing_until FROM user_presence WHERE user_id=ANY($1::int[])",
                [ids],
              )
            ).rows
          : [],
        prefRows = ids.length
          ? (
              await db.query(
                "SELECT user_id,data FROM account_preferences WHERE user_id=ANY($1::int[])",
                [ids],
              )
            ).rows
          : [],
        prefs = new Map(prefRows.map((x) => [String(x.user_id), x.data || {}]));
      res.json({
        presence: rows.map((x) => {
          const privacy = prefs.get(String(x.user_id))?.privacy || {},
            own = D.same(x.user_id, req.user.id),
            showLast = own || privacy.lastSeen !== false,
            showOnline = own || privacy.online !== false;
          return {
            userId: x.user_id,
            lastSeen: showLast ? x.last_seen : null,
            typingKey:
              showOnline &&
              x.typing_until &&
              new Date(x.typing_until) > new Date()
                ? x.typing_key
                : null,
            online:
              !!(
                showOnline &&
                x.last_seen &&
                Date.now() - new Date(x.last_seen).getTime() < 45000
              ),
          };
        }),
      });
    }),
  );

  r.get(
    "/preferences",
    wrap(async (req, res) => {
      const rows = (
        await db.query(
          "SELECT conversation_key,pinned,archived,muted_until FROM conversation_prefs WHERE user_id=$1",
          [req.user.id],
        )
      ).rows;
      res.json({
        preferences: rows.map((x) => ({
          key: x.conversation_key,
          pinned: x.pinned,
          archived: x.archived,
          mutedUntil: x.muted_until,
        })),
      });
    }),
  );
  r.post(
    "/preferences",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        key = String(req.body?.key || "");
      await conversation(ctx, key);
      const pinned = !!req.body?.pinned,
        archived = !!req.body?.archived,
        mutedUntil = req.body?.mutedUntil
          ? new Date(req.body.mutedUntil)
          : null;
      if (mutedUntil && Number.isNaN(mutedUntil.getTime()))
        D.fail("Date de mise en sourdine invalide.");
      await db.query(
        `INSERT INTO conversation_prefs(user_id,conversation_key,pinned,archived,muted_until)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(user_id,conversation_key) DO UPDATE SET
           pinned=EXCLUDED.pinned,
           archived=EXCLUDED.archived,
           muted_until=EXCLUDED.muted_until,
           updated_at=NOW()`,
        [req.user.id, key, pinned, archived, mutedUntil],
      );
      res.json({ ok: true });
    }),
  );

  r.post(
    "/messages/:id/edit",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        message = visibleMessage(ctx, req.params.id);
      if (!D.same(message.senderId, req.user.id))
        D.fail("Vous pouvez uniquement modifier vos propres messages.", 403);
      if (Date.now() - new Date(message.createdAt).getTime() > 15 * 60 * 1000)
        D.fail("La modification est disponible pendant 15 minutes.", 409);
      if (message.system) D.fail("Un message système ne peut pas être modifié.");
      const text = D.text(req.body?.text, "Message", 5000, true),
        encryption = req.body?.encryption || null;
      if (encryption) {
        if (message.attachment?.encrypted)
          D.fail(
            "Un message chiffré contenant une pièce jointe ne peut pas être modifié sans renvoyer le fichier.",
            409,
          );
        if (
          encryption.algorithm !== "SGO-E2EE-P256-AESGCM-v1" ||
          typeof encryption.iv !== "string" ||
          typeof encryption.ciphertext !== "string" ||
          !encryption.envelopes ||
          typeof encryption.envelopes !== "object"
        )
          D.fail("Édition chiffrée invalide.");
        encryption.senderId = String(req.user.id);
      }
      if (!text && !encryption && !message.attachment && !message.sharedRef)
        D.fail("Le message ne peut pas être vide.");
      await db.query(
        `INSERT INTO message_overrides(message_id,edited_text,edited_encryption,edited_at,deleted_for_all)
         VALUES($1,$2,$3,NOW(),false)
         ON CONFLICT(message_id) DO UPDATE SET
           edited_text=EXCLUDED.edited_text,
           edited_encryption=EXCLUDED.edited_encryption,
           edited_at=NOW(),
           deleted_for_all=false,
           deleted_at=NULL`,
        [String(message.id), encryption ? "" : text, encryption],
      );
      res.json({ ok: true });
    }),
  );
  r.post(
    "/messages/:id/delete-for-all",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        message = visibleMessage(ctx, req.params.id);
      if (!D.same(message.senderId, req.user.id) && req.user.role !== "admin")
        D.fail("Vous pouvez uniquement supprimer vos propres messages.", 403);
      if (
        req.user.role !== "admin" &&
        Date.now() - new Date(message.createdAt).getTime() > 60 * 60 * 1000
      )
        D.fail("La suppression pour tous est disponible pendant 1 heure.", 409);
      if (message.system && req.user.role !== "admin")
        D.fail("Un message système ne peut pas être supprimé.", 403);
      await db.query(
        `INSERT INTO message_overrides(message_id,deleted_for_all,deleted_at)
         VALUES($1,true,NOW())
         ON CONFLICT(message_id) DO UPDATE SET
           deleted_for_all=true,
           deleted_at=NOW()`,
        [String(message.id)],
      );
      if (message.attachment?.fileId)
        await storage.removeFile(db, String(message.attachment.fileId));
      res.json({ ok: true });
    }),
  );

  r.get(
    "/message-meta",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        ids = ctx.view.messages.map((m) => String(m.id));
      if (!ids.length)
        return res.json({ reactions: [], favorites: [] });
      const [reactions, favorites] = await Promise.all([
        db.query(
          "SELECT message_id,user_id,emoji FROM message_reactions WHERE message_id=ANY($1::text[])",
          [ids],
        ),
        db.query(
          "SELECT message_id FROM message_favorites WHERE user_id=$1 AND message_id=ANY($2::text[])",
          [req.user.id, ids],
        ),
      ]);
      res.json({
        reactions: reactions.rows.map((x) => ({
          messageId: x.message_id,
          userId: x.user_id,
          emoji: x.emoji,
        })),
        favorites: favorites.rows.map((x) => x.message_id),
      });
    }),
  );
  r.post(
    "/messages/:id/reaction",
    wrap(async (req, res) => {
      const ctx = await context(req.user);
      visibleMessage(ctx, req.params.id);
      const emoji = String(req.body?.emoji || "").trim();
      if (!["👍", "❤️", "😂", "😮", "😢", "🙏", "✅"].includes(emoji))
        D.fail("Réaction invalide.");
      const existing = (
        await db.query(
          "SELECT 1 FROM message_reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3",
          [req.params.id, req.user.id, emoji],
        )
      ).rows.length;
      if (existing)
        await db.query(
          "DELETE FROM message_reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3",
          [req.params.id, req.user.id, emoji],
        );
      else
        await db.query(
          "INSERT INTO message_reactions(message_id,user_id,emoji) VALUES($1,$2,$3)",
          [req.params.id, req.user.id, emoji],
        );
      res.json({ active: !existing });
    }),
  );
  r.post(
    "/messages/:id/favorite",
    wrap(async (req, res) => {
      const ctx = await context(req.user);
      visibleMessage(ctx, req.params.id);
      const existing = (
        await db.query(
          "SELECT 1 FROM message_favorites WHERE message_id=$1 AND user_id=$2",
          [req.params.id, req.user.id],
        )
      ).rows.length;
      if (existing)
        await db.query(
          "DELETE FROM message_favorites WHERE message_id=$1 AND user_id=$2",
          [req.params.id, req.user.id],
        );
      else
        await db.query(
          "INSERT INTO message_favorites(message_id,user_id) VALUES($1,$2)",
          [req.params.id, req.user.id],
        );
      res.json({ active: !existing });
    }),
  );

  r.get(
    "/crypto/keys",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        requested = String(req.query.ids || "")
          .split(",")
          .filter(Boolean)
          .map(Number)
          .filter(Number.isSafeInteger),
        permitted = [];
      for (const id of requested.slice(0, 50)) {
        if (D.same(id, req.user.id)) {
          permitted.push(id);
          continue;
        }
        const u = (
          await db.query(
            "SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL AND disabled=false",
            [id],
          )
        ).rows[0];
        const inVisibleThread = ctx.view.messageThreads.some((t) =>
          (t.participants || []).some((participantId) => D.same(participantId, id)),
        );
        if (u && (D.canContact(ctx.user, u, ctx.data) || inVisibleThread))
          permitted.push(id);
      }
      if (!permitted.length) return res.json({ keys: [] });
      const rows = (
        await db.query(
          "SELECT user_id,public_jwk,updated_at FROM user_crypto_keys WHERE user_id=ANY($1::int[])",
          [permitted],
        )
      ).rows;
      res.json({
        keys: rows.map((x) => ({
          userId: x.user_id,
          publicJwk: x.public_jwk,
          updatedAt: x.updated_at,
        })),
      });
    }),
  );
  r.post(
    "/crypto/key",
    wrap(async (req, res) => {
      const jwk = req.body?.publicJwk;
      if (
        !jwk ||
        jwk.kty !== "EC" ||
        jwk.crv !== "P-256" ||
        typeof jwk.x !== "string" ||
        typeof jwk.y !== "string"
      )
        D.fail("Clé publique invalide.");
      await db.query(
        `INSERT INTO user_crypto_keys(user_id,public_jwk)
         VALUES($1,$2)
         ON CONFLICT(user_id) DO UPDATE SET public_jwk=EXCLUDED.public_jwk,updated_at=NOW()`,
        [req.user.id, jwk],
      );
      res.json({ ok: true });
    }),
  );

  r.get(
    "/calls/history",
    wrap(async (req, res) => {
      const direct = (
          await db.query(
            `SELECT id,caller_id,callee_id,caller_name,callee_name,status,call_type,created_at,ended_at
             FROM rtc_calls
             WHERE caller_id=$1 OR callee_id=$1
             ORDER BY created_at DESC LIMIT 150`,
            [req.user.id],
          )
        ).rows,
        groups = (
          await db.query(
            `SELECT r.id,r.thread_id,r.created_by,r.call_type,r.status,r.created_at,r.ended_at
             FROM rtc_group_rooms r
             JOIN rtc_group_members m ON m.room_id=r.id
             WHERE m.user_id=$1
             ORDER BY r.created_at DESC LIMIT 100`,
            [req.user.id],
          )
        ).rows;
      res.json({
        direct: direct.map((x) => ({
          id: x.id,
          callerId: x.caller_id,
          calleeId: x.callee_id,
          callerName: x.caller_name,
          calleeName: x.callee_name,
          status: x.status,
          callType: x.call_type || "audio",
          createdAt: x.created_at,
          endedAt: x.ended_at,
        })),
        groups: groups.map((x) => ({
          id: x.id,
          threadId: x.thread_id,
          createdBy: x.created_by,
          callType: x.call_type,
          status: x.status,
          createdAt: x.created_at,
          endedAt: x.ended_at,
        })),
      });
    }),
  );

  r.get(
    "/group-calls/pending",
    wrap(async (req, res) => {
      const rows = (
        await db.query(
          `SELECT r.*
           FROM rtc_group_rooms r
           JOIN rtc_group_members m ON m.room_id=r.id
           WHERE m.user_id=$1 AND m.left_at IS NULL AND r.status IN ('ringing','active')
           ORDER BY r.created_at DESC LIMIT 5`,
          [req.user.id],
        )
      ).rows;
      res.json({
        rooms: rows.map((x) => ({
          id: x.id,
          threadId: x.thread_id,
          createdBy: x.created_by,
          callType: x.call_type,
          status: x.status,
          createdAt: x.created_at,
        })),
      });
    }),
  );
  r.post(
    "/group-calls",
    wrap(async (req, res) => {
      const ctx = await context(req.user),
        threadId = String(req.body?.threadId || ""),
        thread = ctx.view.messageThreads.find((t) => D.same(t.id, threadId));
      if (!thread) D.fail("Conversation de groupe introuvable.", 404);
      const participants = (thread.participants || []).map(Number).filter(Number.isSafeInteger);
      if (participants.length < 2) D.fail("Deux participants minimum.");
      if (participants.length > 8) D.fail("Les appels de groupe sont limités à 8 participants.");
      const type = req.body?.callType === "video" ? "video" : "audio",
        id = randomUUID();
      await db.query(
        "INSERT INTO rtc_group_rooms(id,thread_id,created_by,call_type,status) VALUES($1,$2,$3,$4,'ringing')",
        [id, threadId, req.user.id, type],
      );
      for (const userId of participants)
        await db.query(
          "INSERT INTO rtc_group_members(room_id,user_id,joined_at) VALUES($1,$2::int,CASE WHEN $2::int=$3::int THEN NOW() ELSE NULL END)",
          [id, userId, req.user.id],
        );
      await notifyUsers(
        db,
        participants.filter((id) => !D.same(id, req.user.id)),
        {
          title: type === "video" ? "Appel vidéo de groupe" : "Appel de groupe",
          body: req.user.name + " vous appelle dans " + thread.name,
          url: "/?open=messages&thread=" + encodeURIComponent(threadId),
          tag: "group-call-" + id,
          callRoomId: id,
        },
      );
      res.json({ id, status: "ringing", callType: type });
    }),
  );
  r.post(
    "/group-calls/:id/join",
    wrap(async (req, res) => {
      const member = (
        await db.query(
          "SELECT r.*,m.user_id FROM rtc_group_rooms r JOIN rtc_group_members m ON m.room_id=r.id WHERE r.id=$1 AND m.user_id=$2",
          [req.params.id, req.user.id],
        )
      ).rows[0];
      if (!member || !["ringing", "active"].includes(member.status))
        D.fail("Appel de groupe indisponible.", 404);
      await db.query(
        "UPDATE rtc_group_members SET joined_at=COALESCE(joined_at,NOW()),left_at=NULL WHERE room_id=$1 AND user_id=$2",
        [req.params.id, req.user.id],
      );
      await db.query(
        "UPDATE rtc_group_rooms SET status='active' WHERE id=$1 AND status='ringing'",
        [req.params.id],
      );
      res.json({ ok: true, callType: member.call_type, threadId: member.thread_id });
    }),
  );
  r.post(
    "/group-calls/:id/leave",
    wrap(async (req, res) => {
      const member = (
        await db.query(
          "SELECT 1 FROM rtc_group_members WHERE room_id=$1 AND user_id=$2",
          [req.params.id, req.user.id],
        )
      ).rows[0];
      if (!member) D.fail("Appel introuvable.", 404);
      await db.query(
        "UPDATE rtc_group_members SET left_at=NOW() WHERE room_id=$1 AND user_id=$2",
        [req.params.id, req.user.id],
      );
      const active = (
        await db.query(
          "SELECT COUNT(*)::int n FROM rtc_group_members WHERE room_id=$1 AND joined_at IS NOT NULL AND left_at IS NULL",
          [req.params.id],
        )
      ).rows[0].n;
      if (!active)
        await db.query(
          "UPDATE rtc_group_rooms SET status='ended',ended_at=NOW() WHERE id=$1",
          [req.params.id],
        );
      res.json({ ok: true });
    }),
  );
  r.post(
    "/group-calls/:id/end",
    wrap(async (req, res) => {
      const room = (
        await db.query(
          "SELECT * FROM rtc_group_rooms WHERE id=$1",
          [req.params.id],
        )
      ).rows[0];
      if (!room || (!D.same(room.created_by, req.user.id) && req.user.role !== "admin"))
        D.fail("Vous ne pouvez pas terminer cet appel.", 403);
      await db.query(
        "UPDATE rtc_group_rooms SET status='ended',ended_at=NOW() WHERE id=$1",
        [req.params.id],
      );
      await db.query(
        "UPDATE rtc_group_members SET left_at=COALESCE(left_at,NOW()) WHERE room_id=$1",
        [req.params.id],
      );
      res.json({ ok: true });
    }),
  );
  r.get(
    "/group-calls/:id/members",
    wrap(async (req, res) => {
      const allowed = (
        await db.query(
          "SELECT 1 FROM rtc_group_members WHERE room_id=$1 AND user_id=$2",
          [req.params.id, req.user.id],
        )
      ).rows[0];
      if (!allowed) D.fail("Appel non autorisé.", 403);
      const rows = (
        await db.query(
          "SELECT user_id,joined_at,left_at FROM rtc_group_members WHERE room_id=$1 ORDER BY user_id",
          [req.params.id],
        )
      ).rows;
      res.json({
        members: rows.map((x) => ({
          userId: x.user_id,
          joinedAt: x.joined_at,
          leftAt: x.left_at,
        })),
      });
    }),
  );
  r.post(
    "/group-calls/:id/signal",
    wrap(async (req, res) => {
      const toUser = Number(req.body?.toUser),
        kind = String(req.body?.kind || ""),
        payload = req.body?.payload;
      if (!Number.isSafeInteger(toUser) || !["offer", "answer", "ice"].includes(kind))
        D.fail("Signal invalide.");
      const members = (
        await db.query(
          "SELECT user_id FROM rtc_group_members WHERE room_id=$1 AND user_id=ANY($2::int[])",
          [req.params.id, [Number(req.user.id), toUser]],
        )
      ).rows;
      if (members.length !== 2) D.fail("Participants non autorisés.", 403);
      await db.query(
        "INSERT INTO rtc_group_signals(room_id,from_user,to_user,kind,payload) VALUES($1,$2,$3,$4,$5)",
        [req.params.id, req.user.id, toUser, kind, payload || {}],
      );
      res.json({ ok: true });
    }),
  );
  r.get(
    "/group-calls/:id/signals",
    wrap(async (req, res) => {
      const after = Math.max(0, Number(req.query.after) || 0),
        allowed = (
          await db.query(
            "SELECT 1 FROM rtc_group_members WHERE room_id=$1 AND user_id=$2",
            [req.params.id, req.user.id],
          )
        ).rows[0];
      if (!allowed) D.fail("Appel non autorisé.", 403);
      const rows = (
        await db.query(
          `SELECT id,from_user,kind,payload FROM rtc_group_signals
           WHERE room_id=$1 AND to_user=$2 AND id>$3
           ORDER BY id ASC LIMIT 300`,
          [req.params.id, req.user.id, after],
        )
      ).rows;
      res.json({
        signals: rows.map((x) => ({
          id: Number(x.id),
          fromUser: x.from_user,
          kind: x.kind,
          payload: x.payload,
        })),
      });
    }),
  );

  r.get(
    "/retention",
    wrap(async (req, res) => {
      if (req.user.role !== "admin") D.fail("Accès administrateur requis.", 403);
      const rows = (
        await db.query("SELECT scope,days,updated_at FROM retention_policies ORDER BY scope")
      ).rows;
      res.json({ policies: rows });
    }),
  );
  r.post(
    "/retention",
    wrap(async (req, res) => {
      if (req.user.role !== "admin") D.fail("Accès administrateur requis.", 403);
      const scope = String(req.body?.scope || ""),
        days = Number(req.body?.days);
      if (!["messages", "call_history", "call_signals"].includes(scope))
        D.fail("Politique invalide.");
      if (!Number.isInteger(days) || days < 1 || days > 3650)
        D.fail("Durée de conservation invalide.");
      await db.query(
        `INSERT INTO retention_policies(scope,days,updated_by)
         VALUES($1,$2,$3)
         ON CONFLICT(scope) DO UPDATE SET days=EXCLUDED.days,updated_by=EXCLUDED.updated_by,updated_at=NOW()`,
        [scope, days, req.user.id],
      );
      res.json({ ok: true });
    }),
  );

  return r;
}

async function notifyUsers(db, userIds, payload) {
  if (!userIds?.length) return { sent: 0, stored: 0 };
  let allowedUserIds = [...new Set(userIds.map(Number).filter(Number.isFinite))];
  if (payload?.conversationKey) {
    const muted = (
      await db.query(
        `SELECT user_id FROM conversation_prefs
         WHERE user_id=ANY($1::int[])
           AND conversation_key=$2
           AND muted_until IS NOT NULL
           AND muted_until > NOW()`,
        [allowedUserIds, payload.conversationKey],
      )
    ).rows.map((x) => Number(x.user_id));
    const mutedSet = new Set(muted);
    allowedUserIds = allowedUserIds.filter((id) => !mutedSet.has(id));
  }
  if (!allowedUserIds.length) return { sent: 0, stored: 0 };

  const category =
      payload?.category ||
      (/call/i.test(String(payload?.tag || ""))
        ? "calls"
        : payload?.conversationKey?.startsWith("thread:")
          ? "groups"
          : "messages"),
    normalizeCategory = (value) => {
      const key = String(value || "").toLowerCase();
      if (["messages", "groups", "calls", "call"].includes(key)) return "messages";
      if (["project", "projects", "chantier", "chantiers"].includes(key)) return "projects";
      if (["finance", "quotes", "quote", "invoices", "invoice", "payments", "payment"].includes(key)) return "finance";
      if (["planning", "schedule"].includes(key)) return "planning";
      if (["crm", "sales", "commercial"].includes(key)) return "crm";
      if (["stock", "inventory", "purchase", "purchases"].includes(key)) return "stock";
      if (["maintenance", "vehicle", "vehicles", "tools"].includes(key)) return "maintenance";
      if (["hr", "time", "times", "absence", "absences"].includes(key)) return "hr";
      if (["system", "security"].includes(key)) return "system";
      return key || "system";
    },
    targetedCategory = normalizeCategory(category),
    prefRows = (
      await db.query(
        "SELECT user_id,data FROM account_preferences WHERE user_id=ANY($1::int[])",
        [allowedUserIds],
      )
    ).rows,
    prefMap = new Map(prefRows.map((x) => [Number(x.user_id), x.data || {}]));

  let proPrefMap = new Map();
  try {
    const rows = (
      await db.query(
        "SELECT user_id,categories,quiet_hours FROM pro_notification_preferences WHERE user_id=ANY($1::int[])",
        [allowedUserIds],
      )
    ).rows;
    proPrefMap = new Map(rows.map((x) => [Number(x.user_id), x]));
  } catch {
    // The professional-center schema may not have been initialized yet.
  }

  allowedUserIds = allowedUserIds.filter((id) => {
    const legacy = prefMap.get(Number(id))?.notifications || {},
      targeted = proPrefMap.get(Number(id))?.categories || {};
    return legacy[category] !== false && legacy[targetedCategory] !== false && targeted[targetedCategory] !== false;
  });
  if (!allowedUserIds.length) return { sent: 0, stored: 0 };

  let stored = 0;
  for (const userId of allowedUserIds) {
    await db.query(
      `INSERT INTO user_notifications
       (id,user_id,category,title,body,url,entity_type,entity_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        randomUUID(),
        userId,
        String(targetedCategory).slice(0, 60),
        String(payload?.title || appName()).slice(0, 200),
        String(payload?.body || "Nouvelle activité").slice(0, 1000),
        String(payload?.url || "/").slice(0, 1000),
        payload?.entityType ? String(payload.entityType).slice(0, 80) : null,
        payload?.entityId ? String(payload.entityId).slice(0, 200) : null,
      ],
    );
    stored++;
  }

  if (
    !webPush ||
    !process.env.VAPID_PUBLIC_KEY ||
    !process.env.VAPID_PRIVATE_KEY
  )
    return { sent: 0, stored };

  webPush.setVapidDetails(
    process.env.VAPID_SUBJECT || "mailto:notifications@sousa-group.local",
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
  const zurichTime = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Zurich",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date()),
    inQuietHours = (quiet) => {
      if (!quiet?.enabled) return false;
      const start = /^\d{2}:\d{2}$/.test(String(quiet.start || "")) ? String(quiet.start) : "21:00",
        end = /^\d{2}:\d{2}$/.test(String(quiet.end || "")) ? String(quiet.end) : "07:00";
      if (start === end) return true;
      return start < end
        ? zurichTime >= start && zurichTime < end
        : zurichTime >= start || zurichTime < end;
    };
  const pushUserIds = allowedUserIds.filter((id) => {
    const legacy = prefMap.get(Number(id))?.notifications || {},
      quiet = proPrefMap.get(Number(id))?.quiet_hours || {};
    if (legacy.push === false) return false;
    if (targetedCategory !== "system" && inQuietHours(quiet)) return false;
    return true;
  });
  if (!pushUserIds.length) return { sent: 0, stored };
  const rows = (
    await db.query(
      "SELECT id,user_id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_id=ANY($1::int[])",
      [pushUserIds],
    )
  ).rows;
  let sent = 0;
  for (const row of rows) {
    try {
      const n = prefMap.get(Number(row.user_id))?.notifications || {},
        notificationPayload = {
          ...payload,
          category: targetedCategory,
          silent: n.sound === false,
          vibrate: n.vibration === false ? [] : [180, 90, 180],
        };
      await webPush.sendNotification(
        {
          endpoint: row.endpoint,
          keys: { p256dh: row.p256dh, auth: row.auth },
        },
        JSON.stringify(notificationPayload),
        { TTL: 90 },
      );
      sent++;
    } catch (e) {
      // 404/410: the device unsubscribed. "Do not correspond" (Google) / VapidPkHashMismatch (Apple):
      // the subscription was made with older server keys and can never be used again.
      // Other 403s (e.g. a bad VAPID subject) are configuration problems: keep the subscriptions.
      const staleKeys = e.statusCode === 403 && /do not correspond|VapidPkHashMismatch/i.test(String(e.body || ""));
      if (e.statusCode === 404 || e.statusCode === 410 || staleKeys)
        await db.query("DELETE FROM push_subscriptions WHERE id=$1", [row.id]);
      else
        // Keep a trace instead of failing silently. status 0 keeps push failures out of the
        // HTTP error-rate used by /readyz; the push service status is kept in metadata.
        await db
          .query(
            `INSERT INTO application_errors(method,path,status,message,metadata)
             VALUES('PUSH',$1,0,$2,$3)`,
            [
              (() => { try { return new URL(row.endpoint).host; } catch { return "push"; } })(),
              String(e.body || e.message || "Échec d'envoi de la notification").slice(0, 1000),
              JSON.stringify({ pushStatus: e.statusCode || null, userId: row.user_id }),
            ],
          )
          .catch(() => {});
    }
  }
  return { sent, stored };
}

async function cleanupRetention(db) {
  const policies = Object.fromEntries(
    (
      await db.query("SELECT scope,days FROM retention_policies")
    ).rows.map((x) => [x.scope, Number(x.days)]),
  );
  const signalDays = Math.max(1, policies.call_signals || 7),
    callDays = Math.max(1, policies.call_history || 730);
  await db.query(
    "DELETE FROM rtc_group_signals WHERE created_at < NOW() - ($1::text || ' days')::interval",
    [String(signalDays)],
  );
  await db.query(
    "DELETE FROM rtc_ice_candidates WHERE created_at < NOW() - ($1::text || ' days')::interval",
    [String(signalDays)],
  );
  await db.query(
    "DELETE FROM rtc_calls WHERE ended_at IS NOT NULL AND ended_at < NOW() - ($1::text || ' days')::interval",
    [String(callDays)],
  );
  await db.query(
    "DELETE FROM rtc_group_rooms WHERE ended_at IS NOT NULL AND ended_at < NOW() - ($1::text || ' days')::interval",
    [String(callDays)],
  );
  const messageDays = Math.max(1, policies.messages || 3650),
    row = await loadState(db),
    data = row.data,
    cutoff = Date.now() - messageDays * 86400000,
    expired = data.messages.filter(
      (m) => m.createdAt && new Date(m.createdAt).getTime() < cutoff,
    );
  if (expired.length) {
    const fileIds = expired
      .map((m) => m.attachment?.fileId)
      .filter(Boolean);
    data.messages = data.messages.filter((m) => !expired.includes(m));
    await db.query(
      "UPDATE app_state SET data=$1,revision=revision+1,updated_at=NOW(),updated_by='retention-policy' WHERE id=1",
      [JSON.stringify(persistedState(data))],
    );
    for (const fileId of fileIds)
      await storage.removeFile(db, String(fileId));
    const ids = expired.map((m) => String(m.id));
    await db.query("DELETE FROM message_reads WHERE message_id=ANY($1::text[])", [ids]);
    await db.query("DELETE FROM message_reactions WHERE message_id=ANY($1::text[])", [ids]);
    await db.query("DELETE FROM message_favorites WHERE message_id=ANY($1::text[])", [ids]);
    await db.query("DELETE FROM message_overrides WHERE message_id=ANY($1::text[])", [ids]);
  }
}

module.exports = { routes, notifyUsers, cleanupRetention };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    try {

    // 1. GET /api/v1/maps.json — returns mod.io-compatible catalog from R2
    if (request.method === "GET" && url.pathname === "/api/v1/maps.json") {
      const obj = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (!obj) {
        return new Response(JSON.stringify({ workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] }, null, 2), {
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
        });
      }
      return new Response(obj.body, {
        headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
      });
    }

    // 2. GET /maps/<filename> or /downloads/<filename> — direct download from R2
    if (request.method === "GET" && (url.pathname.startsWith("/maps/") || url.pathname.startsWith("/downloads/"))) {
      const isDownload = url.pathname.startsWith("/downloads/");
      const prefix = isDownload ? "downloads/" : "maps/";
      const raw = isDownload ? url.pathname.slice("/downloads/".length) : url.pathname.slice("/maps/".length);
      const key = prefix + decodeURIComponent(raw);
      const obj = await env.MAPS_BUCKET.get(key);
      if (!obj) return new Response("File not found", { status: 404, headers: cors });
      const headers = new Headers(cors);
      obj.writeHttpMetadata(headers);
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", `attachment; filename="${key.split("/").pop()}"`);
      return new Response(obj.body, { headers });
    }

    // 3. POST /api/v1/upload — creator upload from SkerMapStudio or web UI
    if (request.method === "POST" && url.pathname === "/api/v1/upload") {
      if (env.UPLOAD_TOKEN) {
        const auth = request.headers.get("Authorization") || "";
        if (auth !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized: invalid Creator Upload Key" }), { status: 401, headers: cors });
        }
      }

      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return new Response(JSON.stringify({ error: "Missing .skermap file field" }), { status: 400, headers: cors });
      }

      const rawName = (file.name || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
      const mapName = (form.get("name") || rawName.replace(/\.skermap$/i, "")).toString().trim();
      const author = (form.get("author") || "Community Creator").toString().trim();
      const version = (form.get("version") || "1.0.0").toString().trim();
      const summary = (form.get("summary") || "Community custom map for Sker Ritual.").toString().trim();
      const game = (form.get("game") || "Sker Ritual").toString().trim();

      const bytes = await file.arrayBuffer();
      await env.MAPS_BUCKET.put(`maps/${rawName}`, bytes);

      let catalog = { workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] };
      const existing = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (existing) {
        try { catalog = await existing.json(); } catch {}
      }
      if (!Array.isArray(catalog.data)) catalog.data = [];

      const downloadUrl = `${url.origin}/maps/${encodeURIComponent(rawName)}`;
      const now = Math.floor(Date.now() / 1000);
      const idx = catalog.data.findIndex(m => m.modfile && m.modfile.filename === rawName);
      const entry = {
        id: idx >= 0 ? catalog.data[idx].id : (catalog.data.reduce((a, b) => Math.max(a, b.id || 0), 0) + 1),
        name: mapName,
        summary,
        game,
        tags: ["Community"],
        submitted_by: { username: author },
        modfile: {
          filename: rawName,
          filesize: bytes.byteLength,
          version,
          date_added: now,
          download: { binary_url: downloadUrl }
        }
      };
      if (idx >= 0) catalog.data[idx] = entry;
      else catalog.data.unshift(entry);

      await env.MAPS_BUCKET.put("catalog/maps.json", JSON.stringify(catalog, null, 2));
      return new Response(JSON.stringify({ ok: true, downloadUrl, entry }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    // 4. Chunked Multipart Upload (supports files >100 MB / >300 MiB up to 5 TB!)
    if (request.method === "POST" && url.pathname === "/api/v1/multipart/start") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const body = await request.json();
      const rawName = (body.filename || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
      const prefix = body.kind === "download" ? "downloads/" : "maps/";
      const mpu = await env.MAPS_BUCKET.createMultipartUpload(`${prefix}${rawName}`);
      return new Response(JSON.stringify({ uploadId: mpu.uploadId, key: mpu.key, filename: rawName }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "PUT" && url.pathname === "/api/v1/multipart/part") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const key = url.searchParams.get("key");
      const uploadId = url.searchParams.get("uploadId");
      const partNumber = parseInt(url.searchParams.get("partNumber") || "1", 10);
      const mpu = env.MAPS_BUCKET.resumeMultipartUpload(key, uploadId);
      const part = await mpu.uploadPart(partNumber, request.body);
      return new Response(JSON.stringify({ partNumber: part.partNumber, etag: part.etag }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/multipart/complete") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const body = await request.json();
      const mpu = env.MAPS_BUCKET.resumeMultipartUpload(body.key, body.uploadId);
      await mpu.complete(body.parts);

      const rawName = body.filename || body.key.split("/").pop();
      if (body.key && body.key.startsWith("downloads/")) {
        const downloadUrl = `${url.origin}/downloads/${encodeURIComponent(rawName)}`;
        return new Response(JSON.stringify({ ok: true, downloadUrl, key: body.key }), {
          headers: { ...cors, "Content-Type": "application/json" }
        });
      }
      let catalog = { workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] };
      const existing = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (existing) { try { catalog = await existing.json(); } catch {} }
      if (!Array.isArray(catalog.data)) catalog.data = [];

      const downloadUrl = `${url.origin}/maps/${encodeURIComponent(rawName)}`;
      const idx = catalog.data.findIndex(m => m.modfile && m.modfile.filename === rawName);
      const entry = {
        id: idx >= 0 ? catalog.data[idx].id : (catalog.data.reduce((a, b) => Math.max(a, b.id || 0), 0) + 1),
        name: body.name || rawName.replace(/\.skermap$/i, ""),
        summary: body.summary || "Community custom map for Sker Ritual.",
        game: body.game || "Sker Ritual",
        tags: Array.isArray(body.tags) ? body.tags : ["Community"],
        submitted_by: { username: body.author || "Community Creator" },
        modfile: {
          filename: rawName,
          filesize: body.filesize || 0,
          version: body.version || "1.0.0",
          date_added: Math.floor(Date.now() / 1000),
          download: { binary_url: downloadUrl }
        }
      };
      if (idx >= 0) catalog.data[idx] = entry;
      else catalog.data.unshift(entry);
      await env.MAPS_BUCKET.put("catalog/maps.json", JSON.stringify(catalog, null, 2));

      return new Response(JSON.stringify({ ok: true, downloadUrl, entry }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    // 5. Public Creator Submission Queue (no UPLOAD_TOKEN needed; saved to pending/ until admin approves)
    if (request.method === "POST" && url.pathname === "/api/v1/submit") {
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return new Response(JSON.stringify({ error: "Missing .skermap file" }), { status: 400, headers: cors });
      }
      const rawName = (file.name || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
      const subId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const pendingKey = `pending/${subId}_${rawName}`;
      const bytes = await file.arrayBuffer();
      await env.MAPS_BUCKET.put(pendingKey, bytes);

      let pending = [];
      const existing = await env.MAPS_BUCKET.get("catalog/pending.json");
      if (existing) { try { pending = await existing.json(); } catch {} }
      if (!Array.isArray(pending)) pending = [];

      const item = {
        submissionId: subId,
        pendingKey,
        filename: rawName,
        filesize: bytes.byteLength,
        name: (form.get("name") || rawName.replace(/\.skermap$/i, "")).toString().trim(),
        author: (form.get("author") || "Community Creator").toString().trim(),
        version: (form.get("version") || "1.0.0").toString().trim(),
        summary: (form.get("summary") || "").toString().trim(),
        contact: (form.get("contact") || "").toString().trim(),
        game: (form.get("game") || "Sker Ritual").toString().trim(),
        submittedAtUtc: new Date().toISOString()
      };
      pending.unshift(item);
      await env.MAPS_BUCKET.put("catalog/pending.json", JSON.stringify(pending, null, 2));
      return new Response(JSON.stringify({ ok: true, submissionId: subId, message: "Submitted for review!" }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/submit/multipart/start") {
      const body = await request.json();
      const rawName = (body.filename || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
      const subId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const mpu = await env.MAPS_BUCKET.createMultipartUpload(`pending/${subId}_${rawName}`);
      return new Response(JSON.stringify({ uploadId: mpu.uploadId, key: mpu.key, filename: rawName, submissionId: subId }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "PUT" && url.pathname === "/api/v1/submit/multipart/part") {
      const key = url.searchParams.get("key");
      const uploadId = url.searchParams.get("uploadId");
      if (!key || !key.startsWith("pending/")) return new Response("Invalid key", { status: 400, headers: cors });
      const partNumber = parseInt(url.searchParams.get("partNumber") || "1", 10);
      const mpu = env.MAPS_BUCKET.resumeMultipartUpload(key, uploadId);
      const part = await mpu.uploadPart(partNumber, request.body);
      return new Response(JSON.stringify({ partNumber: part.partNumber, etag: part.etag }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/submit/multipart/complete") {
      const body = await request.json();
      if (!body.key || !body.key.startsWith("pending/")) return new Response("Invalid key", { status: 400, headers: cors });
      const mpu = env.MAPS_BUCKET.resumeMultipartUpload(body.key, body.uploadId);
      await mpu.complete(body.parts);

      let pending = [];
      const existing = await env.MAPS_BUCKET.get("catalog/pending.json");
      if (existing) { try { pending = await existing.json(); } catch {} }
      if (!Array.isArray(pending)) pending = [];

      const rawName = body.filename || body.key.split("/").pop();
      const item = {
        submissionId: body.submissionId || Date.now().toString(),
        pendingKey: body.key,
        filename: rawName,
        filesize: body.filesize || 0,
        name: body.name || rawName.replace(/\.skermap$/i, ""),
        author: body.author || "Community Creator",
        version: body.version || "1.0.0",
        summary: body.summary || "",
        contact: body.contact || "",
        game: body.game || "Sker Ritual",
        submittedAtUtc: new Date().toISOString()
      };
      pending.unshift(item);
      await env.MAPS_BUCKET.put("catalog/pending.json", JSON.stringify(pending, null, 2));
      return new Response(JSON.stringify({ ok: true, submissionId: item.submissionId, message: "Submitted for review!" }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    // 6. Admin Review Endpoints (UPLOAD_TOKEN required)
    if (request.method === "GET" && url.pathname === "/api/v1/pending.json") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const obj = await env.MAPS_BUCKET.get("catalog/pending.json");
      return new Response(obj ? obj.body : "[]", { headers: { ...cors, "Content-Type": "application/json" } });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/approve") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const { submissionId } = await request.json();
      const pObj = await env.MAPS_BUCKET.get("catalog/pending.json");
      let pending = pObj ? await pObj.json() : [];
      const item = pending.find(x => x.submissionId === submissionId);
      if (!item) return new Response(JSON.stringify({ error: "Submission not found" }), { status: 404, headers: cors });

      const src = await env.MAPS_BUCKET.get(item.pendingKey);
      if (!src) return new Response(JSON.stringify({ error: "Pending file missing" }), { status: 404, headers: cors });
      await env.MAPS_BUCKET.put(`maps/${item.filename}`, src.body);
      await env.MAPS_BUCKET.delete(item.pendingKey);

      let catalog = { workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] };
      const cObj = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (cObj) { try { catalog = await cObj.json(); } catch {} }
      if (!Array.isArray(catalog.data)) catalog.data = [];

      const downloadUrl = `${url.origin}/maps/${encodeURIComponent(item.filename)}`;
      const idx = catalog.data.findIndex(m => m.modfile && m.modfile.filename === item.filename);
      const entry = {
        id: idx >= 0 ? catalog.data[idx].id : (catalog.data.reduce((a, b) => Math.max(a, b.id || 0), 0) + 1),
        name: item.name,
        summary: item.summary,
        game: item.game || "Sker Ritual",
        tags: ["Community"],
        submitted_by: { username: item.author },
        modfile: {
          filename: item.filename,
          filesize: item.filesize,
          version: item.version,
          date_added: Math.floor(Date.now() / 1000),
          download: { binary_url: downloadUrl }
        }
      };
      if (idx >= 0) catalog.data[idx] = entry;
      else catalog.data.unshift(entry);
      await env.MAPS_BUCKET.put("catalog/maps.json", JSON.stringify(catalog, null, 2));

      pending = pending.filter(x => x.submissionId !== submissionId);
      await env.MAPS_BUCKET.put("catalog/pending.json", JSON.stringify(pending, null, 2));
      return new Response(JSON.stringify({ ok: true, downloadUrl, entry }), { headers: { ...cors, "Content-Type": "application/json" } });
    }

    if (request.method === "GET" && url.pathname === "/api/v1/pending/download") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const submissionId = url.searchParams.get("submissionId");
      const pObj = await env.MAPS_BUCKET.get("catalog/pending.json");
      const pending = pObj ? await pObj.json() : [];
      const item = Array.isArray(pending) ? pending.find(x => x.submissionId === submissionId) : null;
      if (!item) return new Response(JSON.stringify({ error: "Submission not found" }), { status: 404, headers: cors });
      const obj = await env.MAPS_BUCKET.get(item.pendingKey);
      if (!obj) return new Response(JSON.stringify({ error: "Pending file missing" }), { status: 404, headers: cors });
      const headers = new Headers(cors);
      obj.writeHttpMetadata(headers);
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", `attachment; filename="${item.filename}"`);
      return new Response(obj.body, { headers });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/reject") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const { submissionId } = await request.json();
      const pObj = await env.MAPS_BUCKET.get("catalog/pending.json");
      let pending = pObj ? await pObj.json() : [];
      if (!Array.isArray(pending)) pending = [];
      const item = pending.find(x => x.submissionId === submissionId);
      if (!item) return new Response(JSON.stringify({ error: "Submission not found" }), { status: 404, headers: cors });
      await env.MAPS_BUCKET.delete(item.pendingKey);
      pending = pending.filter(x => x.submissionId !== submissionId);
      await env.MAPS_BUCKET.put("catalog/pending.json", JSON.stringify(pending, null, 2));
      return new Response(JSON.stringify({ ok: true, rejected: submissionId }), { headers: { ...cors, "Content-Type": "application/json" } });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/bug") {
      const body = await request.json();
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const entry = {
        id,
        area: body.area || "General",
        contact: body.contact || "Anonymous",
        details: body.details || "",
        page: body.page || "",
        submittedAtUtc: new Date().toISOString()
      };
      await env.MAPS_BUCKET.put(`bugs/${id}.json`, JSON.stringify(entry, null, 2));
      return new Response(JSON.stringify({ ok: true, id }), { headers: { ...cors, "Content-Type": "application/json" } });
    }

    return new Response("Sker Workshop API v1", { headers: cors });
    } catch (err) {
      return new Response(JSON.stringify({ error: err?.message || String(err), stack: err?.stack || "" }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }
  }
};

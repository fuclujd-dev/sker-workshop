function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.toLowerCase().startsWith("bytes=")) return null;
  const spec = rangeHeader.slice(6).trim();
  if (!spec || spec.includes(",")) return { invalid: true };
  const dash = spec.indexOf("-");
  if (dash < 0) return { invalid: true };
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (totalSize <= 0) return { invalid: true };

  let start, end;
  if (startStr === "") {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0) return { invalid: true };
    if (endStr === "") {
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return { invalid: true };
      end = Math.min(end, totalSize - 1);
    }
  }

  if (start >= totalSize || start > end) return { invalid: true };
  return { invalid: false, start, end, length: end - start + 1 };
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function recordDownload(env, key, fileSize) {
  try {
    const statsKey = "analytics/downloads.json";
    let stats = { updatedAt: null, totalDownloads: 0, byFile: {} };
    const existing = await env.MAPS_BUCKET.get(statsKey);
    if (existing) {
      try {
        const parsed = await existing.json();
        if (parsed && typeof parsed === "object") {
          stats.totalDownloads = Number(parsed.totalDownloads) || 0;
          stats.byFile = parsed.byFile && typeof parsed.byFile === "object" ? parsed.byFile : {};
        }
      } catch {}
    }
    const now = new Date();
    const iso = now.toISOString();
    const day = iso.slice(0, 10);
    const entry = stats.byFile[key] || { count: 0, bytes: fileSize || 0, lastDownloadedAt: null, daily: {} };
    entry.count = (Number(entry.count) || 0) + 1;
    entry.bytes = fileSize || entry.bytes || 0;
    entry.lastDownloadedAt = iso;
    entry.daily = entry.daily && typeof entry.daily === "object" ? entry.daily : {};
    entry.daily[day] = (Number(entry.daily[day]) || 0) + 1;
    stats.byFile[key] = entry;
    stats.totalDownloads += 1;
    stats.updatedAt = iso;
    await env.MAPS_BUCKET.put(statsKey, JSON.stringify(stats, null, 2), {
      httpMetadata: { contentType: "application/json; charset=utf-8" }
    });
  } catch {}
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, Range",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, ETag",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    try {
      // 1. GET /api/v1/maps.json — authoritative catalog from R2
      if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/api/v1/maps.json") {
        const obj = await env.MAPS_BUCKET.get("catalog/maps.json");
        if (!obj) {
          const emptyBody = JSON.stringify({ workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] }, null, 2);
          return new Response(request.method === "HEAD" ? null : emptyBody, {
            headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
          });
        }
        return new Response(request.method === "HEAD" ? null : obj.body, {
          headers: {
            ...cors,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-cache",
            ...(obj.httpEtag ? { "ETag": obj.httpEtag } : {})
          }
        });
      }

      // 1b. GET /api/v1/loader.json — signed loader manifest from R2 (or head fallback)
      if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/api/v1/loader.json") {
        const manifestObj = await env.MAPS_BUCKET.get("catalog/loader.json");
        if (manifestObj) {
          return new Response(request.method === "HEAD" ? null : manifestObj.body, {
            headers: {
              ...cors,
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-cache",
              ...(manifestObj.httpEtag ? { "ETag": manifestObj.httpEtag } : {})
            }
          });
        }
        const key = "downloads/SkerCustomMaps_Portable_0.1.zip";
        const head = await env.MAPS_BUCKET.head(key);
        if (!head) {
          return new Response(request.method === "HEAD" ? null : JSON.stringify({ available: false }, null, 2), {
            headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
          });
        }
        const sha256 = head.customMetadata?.sha256 || (head.checksums?.sha256 ? toHex(head.checksums.sha256) : "");
        const payload = JSON.stringify({
          available: true,
          version: head.customMetadata?.version || "1.6.1",
          filename: "SkerCustomMaps_Portable_0.1.zip",
          size: head.size,
          etag: head.httpEtag || head.etag || "",
          sha256,
          updated_at: head.uploaded ? head.uploaded.toISOString() : "",
          download_url: `${url.origin}/downloads/SkerCustomMaps_Portable_0.1.zip`
        }, null, 2);
        return new Response(request.method === "HEAD" ? null : payload, {
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
        });
      }

      // 1c. GET /api/v1/kit.json
      if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/api/v1/kit.json") {
        const head = await env.MAPS_BUCKET.head("downloads/SkerMapStudio_CreatorKit.zip");
        const body = head
          ? JSON.stringify({ available: true, filename: "SkerMapStudio_CreatorKit.zip", size: head.size, etag: head.httpEtag || "", download_url: `${url.origin}/downloads/SkerMapStudio_CreatorKit.zip` }, null, 2)
          : JSON.stringify({ available: false }, null, 2);
        return new Response(request.method === "HEAD" ? null : body, {
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
        });
      }

      // 2. GET / HEAD /maps/<filename> or /downloads/<filename> — Range-capable R2 streaming
      if ((request.method === "GET" || request.method === "HEAD") &&
          (url.pathname.startsWith("/maps/") || url.pathname.startsWith("/downloads/"))) {
        const isDownload = url.pathname.startsWith("/downloads/");
        const prefix = isDownload ? "downloads/" : "maps/";
        const raw = isDownload ? url.pathname.slice("/downloads/".length) : url.pathname.slice("/maps/".length);
        const cleanName = decodeURIComponent(raw).replace(/^\/+/, "");
        if (!cleanName || cleanName.includes("..")) {
          return new Response("Invalid path", { status: 400, headers: cors });
        }
        const key = prefix + cleanName;
        const head = await env.MAPS_BUCKET.head(key);
        if (!head) return new Response("File not found", { status: 404, headers: cors });

        const headers = new Headers(cors);
        if (typeof head.writeHttpMetadata === "function") head.writeHttpMetadata(headers);
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Disposition", `attachment; filename="${cleanName.split("/").pop()}"`);
        headers.set("Accept-Ranges", "bytes");
        headers.set("Cache-Control", "public, max-age=300");
        if (head.httpEtag) headers.set("ETag", head.httpEtag);

        const rangeHeader = request.headers.get("Range");
        if (rangeHeader) {
          const parsed = parseByteRange(rangeHeader, head.size);
          if (!parsed || parsed.invalid) {
            headers.set("Content-Range", `bytes */${head.size}`);
            return new Response("Range Not Satisfiable", { status: 416, headers });
          }
          headers.set("Content-Range", `bytes ${parsed.start}-${parsed.end}/${head.size}`);
          headers.set("Content-Length", String(parsed.length));
          if (request.method === "HEAD") {
            return new Response(null, { status: 206, headers });
          }
          const obj = await env.MAPS_BUCKET.get(key, {
            range: { offset: parsed.start, length: parsed.length }
          });
          if (!obj) return new Response("File not found", { status: 404, headers: cors });
          if (parsed.start === 0 && ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(recordDownload(env, key, head.size));
          }
          return new Response(obj.body, { status: 206, headers });
        }

        headers.set("Content-Length", String(head.size));
        if (request.method === "HEAD") {
          return new Response(null, { status: 200, headers });
        }
        const obj = await env.MAPS_BUCKET.get(key);
        if (!obj) return new Response("File not found", { status: 404, headers: cors });
        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(recordDownload(env, key, head.size));
        }
        return new Response(obj.body, { status: 200, headers });
      }

      // 3. POST /api/v1/upload — creator upload
      if (request.method === "POST" && url.pathname === "/api/v1/upload") {
        if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized: invalid Creator Upload Key" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }

        const form = await request.formData();
        const file = form.get("file");
        if (!file || typeof file === "string") {
          return new Response(JSON.stringify({ error: "Missing .skermap file field" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
        }

        const rawName = (file.name || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
        const mapName = (form.get("name") || rawName.replace(/\.skermap$/i, "")).toString().trim();
        const author = (form.get("author") || "Community Creator").toString().trim();
        const version = (form.get("version") || "1.0.0").toString().trim();
        const summary = (form.get("summary") || "Community custom map for Sker Ritual.").toString().trim();
        const game = (form.get("game") || "Sker Ritual").toString().trim();

        const bytes = await file.arrayBuffer();
        const sha256 = toHex(await crypto.subtle.digest("SHA-256", bytes));
        await env.MAPS_BUCKET.put(`maps/${rawName}`, bytes, { customMetadata: { sha256, version } });

        let catalog = { workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] };
        const existing = await env.MAPS_BUCKET.get("catalog/maps.json");
        if (existing) { try { catalog = await existing.json(); } catch {} }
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
            sha256,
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

      // 4. Chunked Multipart Upload
      if (request.method === "POST" && url.pathname === "/api/v1/multipart/start") {
        if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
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
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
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
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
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
            sha256: body.sha256 || "",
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
          return new Response(JSON.stringify({ error: "Missing .skermap file" }), { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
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
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }
        const obj = await env.MAPS_BUCKET.get("catalog/pending.json");
        return new Response(obj ? obj.body : "[]", { headers: { ...cors, "Content-Type": "application/json" } });
      }

      if (request.method === "POST" && url.pathname === "/api/v1/approve") {
        if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }
        const { submissionId } = await request.json();
        const pObj = await env.MAPS_BUCKET.get("catalog/pending.json");
        let pending = pObj ? await pObj.json() : [];
        const item = pending.find(x => x.submissionId === submissionId);
        if (!item) return new Response(JSON.stringify({ error: "Submission not found" }), { status: 404, headers: { ...cors, "Content-Type": "application/json" } });

        const src = await env.MAPS_BUCKET.get(item.pendingKey);
        if (!src) return new Response(JSON.stringify({ error: "Pending file missing" }), { status: 404, headers: { ...cors, "Content-Type": "application/json" } });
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
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }
        const submissionId = url.searchParams.get("submissionId");
        const pObj = await env.MAPS_BUCKET.get("catalog/pending.json");
        const pending = pObj ? await pObj.json() : [];
        const item = Array.isArray(pending) ? pending.find(x => x.submissionId === submissionId) : null;
        if (!item) return new Response(JSON.stringify({ error: "Submission not found" }), { status: 404, headers: { ...cors, "Content-Type": "application/json" } });
        const obj = await env.MAPS_BUCKET.get(item.pendingKey);
        if (!obj) return new Response(JSON.stringify({ error: "Pending file missing" }), { status: 404, headers: { ...cors, "Content-Type": "application/json" } });
        const headers = new Headers(cors);
        if (typeof obj.writeHttpMetadata === "function") obj.writeHttpMetadata(headers);
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Disposition", `attachment; filename="${item.filename}"`);
        return new Response(obj.body, { headers });
      }

      if (request.method === "POST" && url.pathname === "/api/v1/reject") {
        if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "Content-Type": "application/json" } });
        }
        const { submissionId } = await request.json();
        const pObj = await env.MAPS_BUCKET.get("catalog/pending.json");
        let pending = pObj ? await pObj.json() : [];
        if (!Array.isArray(pending)) pending = [];
        const item = pending.find(x => x.submissionId === submissionId);
        if (!item) return new Response(JSON.stringify({ error: "Submission not found" }), { status: 404, headers: { ...cors, "Content-Type": "application/json" } });
        await env.MAPS_BUCKET.delete(item.pendingKey);
        pending = pending.filter(x => x.submissionId !== submissionId);
        await env.MAPS_BUCKET.put("catalog/pending.json", JSON.stringify(pending, null, 2));
        return new Response(JSON.stringify({ ok: true, rejected: submissionId }), { headers: { ...cors, "Content-Type": "application/json" } });
      }

      // 7. Secure Bug Reports & Community Multiplayer Test Reports
      if (request.method === "POST" && (url.pathname === "/api/v1/bug" || url.pathname === "/api/v1/report")) {
        const contentLen = parseInt(request.headers.get("content-length") || "0", 10);
        if (contentLen > 8 * 1024 * 1024) {
          return new Response(JSON.stringify({ error: "Payload exceeds 8 MB limit" }), {
            status: 413,
            headers: { ...cors, "Content-Type": "application/json" }
          });
        }

        // Per-IP rate limiting via Cloudflare Cache API (max 5 submissions / 60s)
        try {
          const ip = request.headers.get("CF-Connecting-IP") || "unknown";
          const cacheKey = new Request(`https://rate.local/bug/${encodeURIComponent(ip)}`);
          const cache = caches.default;
          const hit = await cache.match(cacheKey);
          let count = 0;
          if (hit) count = parseInt(await hit.text(), 10) || 0;
          if (count >= 5) {
            return new Response(JSON.stringify({ error: "Rate limit exceeded. Please wait a minute before submitting again." }), {
              status: 429,
              headers: { ...cors, "Content-Type": "application/json" }
            });
          }
          await cache.put(cacheKey, new Response(String(count + 1), { headers: { "Cache-Control": "max-age=60" } }));
        } catch {}

        const allowedCategories = new Set([
          "Launcher issue", "Installation issue", "Workshop download issue",
          "Custom map issue", "Multiplayer issue", "Multiplayer successful test",
          "Performance issue", "Compatibility issue", "Feature request", "Other"
        ]);
        const allowedStatuses = new Set(["Working", "Partially working", "Not working", "Not tested", ""]);
        const allowedExts = new Set([".txt", ".log", ".json", ".png", ".jpg", ".jpeg", ".webp"]);
        const sanitizeText = (v, maxLen = 2000) => String(v ?? "").slice(0, maxLen).replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();

        const ct = (request.headers.get("content-type") || "").toLowerCase();
        let fields = {};
        const attachments = [];

        if (ct.includes("multipart/form-data")) {
          const form = await request.formData();
          for (const [k, v] of form.entries()) {
            if (typeof v === "string") {
              fields[k] = v;
            } else if (v && typeof v.arrayBuffer === "function") {
              if (attachments.length >= 3) {
                return new Response(JSON.stringify({ error: "Maximum 3 attachments allowed" }), {
                  status: 400, headers: { ...cors, "Content-Type": "application/json" }
                });
              }
              const rawName = (v.name || "attachment.txt").replace(/[^a-zA-Z0-9._-]/g, "_");
              const dot = rawName.lastIndexOf(".");
              const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : "";
              if (!allowedExts.has(ext)) {
                return new Response(JSON.stringify({ error: `Disallowed attachment file type '${ext}'` }), {
                  status: 400, headers: { ...cors, "Content-Type": "application/json" }
                });
              }
              const buf = await v.arrayBuffer();
              if (buf.byteLength > 2 * 1024 * 1024) {
                return new Response(JSON.stringify({ error: `Attachment '${rawName}' exceeds 2 MB limit` }), {
                  status: 413, headers: { ...cors, "Content-Type": "application/json" }
                });
              }
              attachments.push({ filename: rawName, size: buf.byteLength, bytes: buf });
            }
          }
        } else {
          fields = await request.json();
          if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
            return new Response(JSON.stringify({ error: "Invalid JSON object" }), {
              status: 400, headers: { ...cors, "Content-Type": "application/json" }
            });
          }
        }

        const category = sanitizeText(fields.area || fields.category || "Other", 64);
        if (!allowedCategories.has(category)) {
          return new Response(JSON.stringify({ error: "Invalid report category" }), {
            status: 400, headers: { ...cors, "Content-Type": "application/json" }
          });
        }

        const id = `rep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const storedAttachments = [];
        for (let i = 0; i < attachments.length; i++) {
          const att = attachments[i];
          const key = `reports/attachments/${id}_${i}_${att.filename}`;
          await env.MAPS_BUCKET.put(key, att.bytes);
          storedAttachments.push({ filename: att.filename, size: att.size, key });
        }

        const checkStatus = (v) => {
          const s = sanitizeText(v, 32);
          return allowedStatuses.has(s) ? s : "Not tested";
        };

        const entry = {
          id,
          reportId: id,
          category,
          area: category,
          contact: sanitizeText(fields.contact || "Anonymous", 120),
          details: sanitizeText(fields.details || "", 4000),
          page: sanitizeText(fields.page || "", 200),
          multiplayer: fields.multiplayer ? {
            loaderVersion: sanitizeText(fields.multiplayer.loaderVersion, 32),
            gameVersion: sanitizeText(fields.multiplayer.gameVersion, 32),
            runtimeVersion: sanitizeText(fields.multiplayer.runtimeVersion, 32),
            mapName: sanitizeText(fields.multiplayer.mapName, 120),
            mapIdVersion: sanitizeText(fields.multiplayer.mapIdVersion, 120),
            playerCount: sanitizeText(fields.multiplayer.playerCount, 16),
            role: sanitizeText(fields.multiplayer.role, 32),
            windowsVersion: sanitizeText(fields.multiplayer.windowsVersion, 64),
            lobbyCreation: checkStatus(fields.multiplayer.lobbyCreation),
            lobbyJoining: checkStatus(fields.multiplayer.lobbyJoining),
            mapLoading: checkStatus(fields.multiplayer.mapLoading),
            playerSpawning: checkStatus(fields.multiplayer.playerSpawning),
            playerVisibility: checkStatus(fields.multiplayer.playerVisibility),
            movementSync: checkStatus(fields.multiplayer.movementSync),
            enemySync: checkStatus(fields.multiplayer.enemySync),
            roundSync: checkStatus(fields.multiplayer.roundSync),
            doorSync: checkStatus(fields.multiplayer.doorSync),
            weaponPurchase: checkStatus(fields.multiplayer.weaponPurchase),
            perkPurchase: checkStatus(fields.multiplayer.perkPurchase),
            disconnectOrCrash: sanitizeText(fields.multiplayer.disconnectOrCrash, 500),
            stepsToReproduce: sanitizeText(fields.multiplayer.stepsToReproduce, 1500),
            expectedBehavior: sanitizeText(fields.multiplayer.expectedBehavior, 1000),
            actualBehavior: sanitizeText(fields.multiplayer.actualBehavior, 1000),
            comments: sanitizeText(fields.multiplayer.comments, 1000)
          } : null,
          attachments: storedAttachments,
          submittedAtUtc: new Date().toISOString()
        };

        await env.MAPS_BUCKET.put(`reports/${id}.json`, JSON.stringify(entry, null, 2));
        return new Response(JSON.stringify({ ok: true, id, reportId: id }), {
          headers: { ...cors, "Content-Type": "application/json" }
        });
      }

      // Admin-only report retrieval (UPLOAD_TOKEN required; private storage never exposed publicly)
      if (request.method === "GET" && url.pathname === "/api/v1/reports.json") {
        if (!env.UPLOAD_TOKEN || request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401, headers: { ...cors, "Content-Type": "application/json" }
          });
        }
        const listed = await env.MAPS_BUCKET.list({ prefix: "reports/", limit: 100 });
        return new Response(JSON.stringify({ keys: listed.objects.map(o => ({ key: o.key, size: o.size, uploaded: o.uploaded })) }, null, 2), {
          headers: { ...cors, "Content-Type": "application/json" }
        });
      }

      // Download analytics stats (aggregate counts only, no PII)
      if (request.method === "GET" && url.pathname === "/api/v1/stats.json") {
        const statsObj = await env.MAPS_BUCKET.get("analytics/downloads.json");
        const body = statsObj
          ? await statsObj.text()
          : JSON.stringify({ updatedAt: null, totalDownloads: 0, byFile: {} }, null, 2);
        return new Response(body, {
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
        });
      }

      return new Response(JSON.stringify({ service: "Sker Workshop API", version: "v1" }), {
        headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
      });
    } catch {
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500,
        headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
      });
    }
  }
};
